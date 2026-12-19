import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { FILE_STORAGE, FileStorage } from '../files/file-storage';
import { DealStatus } from './deal-status';
import {
  COLUMN, GplPatch, LAND_DOC_TYPES, PARTNER_UPLOAD_KINDS, REQUIRED_FIELDS, REQUIRED_FILES, SAME_LAND_RADIUS_M, SINGLE_KINDS, parseGplPatch,
} from './gpl-fields';
import { PrmFileKind, PrmFilesService } from './prm-files.service';
import { PrmSettingsService } from './prm-settings.service';

/** Statuses in which the partner can still change the form: a draft, or after SGK asked for changes (same ID). */
export const EDITABLE: DealStatus[] = ['DRAFT', 'CHANGES_REQUESTED'];
/** A sent deal that blocks the same land being sent again ("first submitter wins", decision 12). */
const BLOCKING_SQL = `d.status NOT IN ('DRAFT', 'REJECTED', 'WITHDRAWN')`;

export type Upload = { buffer: Buffer; originalname: string; size: number };

export interface DuplicateMatch { dealId: string; dealCode: string; matched: Array<'LAND_DOCUMENT' | 'SURVEY_AND_LOCATION'> }

/** Runs one action in a transaction. */
export async function inTx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Sent deals (other than this one, sent before it) that look like the same land: an identical land document, or the same
 * survey details with map pins within SAME_LAND_RADIUS_M. Used at submission (blocks) and on the staff deal screen (badge).
 */
export async function findDuplicates(db: Pool | PoolClient, dealId: string): Promise<DuplicateMatch[]> {
  const { rows } = await db.query(
    `WITH me AS (
       SELECT d.id, d.submitted_at, g.survey_details, g.latitude, g.longitude FROM prm.deals d JOIN prm.gpl_details g ON g.deal_id = d.id WHERE d.id = $1
     ),
     earlier AS (
       SELECT d.id, d.deal_code FROM prm.deals d, me
        WHERE d.id <> me.id AND d.deal_type = 'GPL' AND ${BLOCKING_SQL} AND d.submitted_at IS NOT NULL
          AND (me.submitted_at IS NULL OR d.submitted_at < me.submitted_at)
     )
     SELECT e.id, e.deal_code, 'LAND_DOCUMENT' AS matched FROM earlier e
      WHERE EXISTS (SELECT 1 FROM prm.files a JOIN prm.files b ON b.sha256 = a.sha256
                     WHERE a.deal_id = $1 AND a.kind = 'LAND_DOCUMENT' AND a.removed_at IS NULL
                       AND b.deal_id = e.id AND b.kind = 'LAND_DOCUMENT' AND b.removed_at IS NULL)
     UNION ALL
     SELECT e.id, e.deal_code, 'SURVEY_AND_LOCATION' FROM earlier e JOIN prm.gpl_details o ON o.deal_id = e.id, me
      WHERE me.survey_details IS NOT NULL AND o.survey_details IS NOT NULL AND me.latitude IS NOT NULL AND o.latitude IS NOT NULL
        AND regexp_replace(lower(o.survey_details), '[^a-z0-9]', '', 'g') = regexp_replace(lower(me.survey_details), '[^a-z0-9]', '', 'g')
        AND 6371000 * 2 * asin(sqrt(power(sin(radians(o.latitude - me.latitude) / 2), 2)
              + cos(radians(me.latitude)) * cos(radians(o.latitude)) * power(sin(radians(o.longitude - me.longitude) / 2), 2))) <= $2`,
    [dealId, SAME_LAND_RADIUS_M],
  );
  const byDeal = new Map<string, DuplicateMatch>();
  for (const r of rows) {
    const m: DuplicateMatch = byDeal.get(r.id) ?? { dealId: r.id, dealCode: r.deal_code, matched: [] };
    if (!m.matched.includes(r.matched)) m.matched.push(r.matched);
    byDeal.set(r.id, m);
  }
  return [...byDeal.values()];
}

/** Writes one line of the deal's history. */
export async function addEvent(
  c: PoolClient,
  e: { dealId: string; event: string; from?: DealStatus | null; to?: DealStatus | null; comment?: string | null; attachmentId?: string | null;
       partnerVisible: boolean; actorType: 'GROWTH_PARTNER' | 'STAFF'; actorId: string },
): Promise<void> {
  await c.query(
    `INSERT INTO prm.deal_events (deal_id, event, from_status, to_status, comment, attachment_id, partner_visible, actor_type, actor_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [e.dealId, e.event, e.from ?? null, e.to ?? null, e.comment ?? null, e.attachmentId ?? null, e.partnerVisible, e.actorType, e.actorId],
  );
}

/**
 * The Growth Partner's GPL form (PRM screen designs: Land · Documents · Owner · Site visit · Review): drafts, uploads, the
 * "This project already exists" check, submission and resubmission (same ID), withdrawal and deleting a draft.
 */
@Injectable()
export class PrmGplService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    private readonly files: PrmFilesService,
    private readonly settings: PrmSettingsService,
    private readonly audit: AuditService,
  ) {}

  /** Suggestion lists and limits for the form. */
  async formOptions() {
    const s = await this.settings.view();
    const active = (k: string) => s.suggestions.filter((x) => x.listKey === k && x.isActive).map((x) => x.label);
    return {
      projectStages: active('PROJECT_STAGE'), dealTypes: active('DEAL_TYPE'), slabs: s.slabs.filter((x) => x.dealType === 'GPL'),
      landDocMaxBytes: s.landDocMaxBytes, landDocMaxFiles: s.landDocMaxFiles, kycMaxBytes: s.kycMaxBytes,
    };
  }

  /** Locks the partner's own GPL deal; another partner's deal is reported as not found. */
  private async lockOwn(c: PoolClient, dealId: string, partnerId: string, editable = true) {
    if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
    const d = (await c.query(
      `SELECT id, deal_code, status, title, submitted_at FROM prm.deals WHERE id = $1 AND growth_partner_id = $2 AND deal_type = 'GPL' FOR UPDATE`,
      [dealId, partnerId],
    )).rows[0];
    if (!d) throw new ApiError('NOT_FOUND');
    if (editable && !EDITABLE.includes(d.status)) throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status }, 'This project can no longer be changed.');
    return d as { id: string; deal_code: string | null; status: DealStatus; title: string; submitted_at: Date | null };
  }

  private async applyPatch(c: PoolClient, dealId: string, patch: GplPatch): Promise<void> {
    if (patch.title !== undefined) await c.query('UPDATE prm.deals SET title = $2, updated_at = now() WHERE id = $1', [dealId, patch.title]);
    const cols = (Object.keys(patch) as Array<keyof GplPatch>).filter((k) => k !== 'title');
    if (!cols.length) return;
    const sets = cols.map((k, i) => `${COLUMN[k as Exclude<keyof GplPatch, 'title'>]} = $${i + 2}`);
    await c.query(`UPDATE prm.gpl_details SET ${sets.join(', ')}, updated_at = now() WHERE deal_id = $1`, [dealId, ...cols.map((k) => patch[k])]);
    await c.query('UPDATE prm.deals SET updated_at = now() WHERE id = $1', [dealId]);
  }

  /** Starts a draft. Only the land name is needed; everything else can follow. */
  async create(partnerId: string, body: Record<string, unknown>): Promise<{ id: string }> {
    const { patch, errors } = parseGplPatch(body);
    if (!patch.title && !errors.title) errors.title = 'Enter the land or project name';
    if (Object.keys(errors).length) throw new ApiError('VALIDATION_FAILED', { fields: errors });
    return inTx(this.pool, async (c) => {
      const { rows } = await c.query(
        `INSERT INTO prm.deals (deal_type, growth_partner_id, title) VALUES ('GPL', $1, $2) RETURNING id`, [partnerId, patch.title],
      );
      await c.query('INSERT INTO prm.gpl_details (deal_id) VALUES ($1)', [rows[0].id]);
      await this.applyPatch(c, rows[0].id, patch);
      return { id: rows[0].id };
    });
  }

  /** Saves any fields of a draft (or of a deal sent back for changes). */
  async save(partnerId: string, dealId: string, body: Record<string, unknown>): Promise<{ id: string; savedAt: string }> {
    const { patch, errors } = parseGplPatch(body);
    if (Object.keys(errors).length) throw new ApiError('VALIDATION_FAILED', { fields: errors });
    await inTx(this.pool, async (c) => {
      await this.lockOwn(c, dealId, partnerId);
      await this.applyPatch(c, dealId, patch);
    });
    return { id: dealId, savedAt: new Date().toISOString() };
  }

  /** Adds one file. Photo, Aadhaar, PAN, site photo and selfie replace the earlier one; land documents add up to the limit. */
  async upload(partnerId: string, dealId: string, body: Record<string, unknown>, file: Upload | undefined) {
    const kind = body.kind as PrmFileKind;
    if (!(PARTNER_UPLOAD_KINDS as readonly string[]).includes(kind)) throw new ApiError('VALIDATION_FAILED', { fields: { kind: 'Unknown file kind' } });
    if (!file) throw new ApiError('VALIDATION_FAILED', { fields: { file: 'Choose a file' } });
    const docType = kind === 'LAND_DOCUMENT' && typeof body.docType === 'string' && body.docType ? body.docType : null;
    if (docType && !(LAND_DOC_TYPES as readonly string[]).includes(docType)) throw new ApiError('VALIDATION_FAILED', { fields: { docType: 'Unknown document type' } });
    let capture: { capturedAt: Date | null; latitude: number | null; longitude: number | null; accuracyM: number | null; isLive: boolean } | undefined;
    if (kind === 'SITE_PHOTO' || kind === 'SELFIE') {
      const num = (v: unknown, lim: number) => {
        if (v === undefined || v === null || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) && Math.abs(n) <= lim ? n : NaN;
      };
      const lat = num(body.latitude, 90);
      const lng = num(body.longitude, 180);
      const acc = num(body.accuracyM, 100_000);
      const at = typeof body.capturedAt === 'string' && body.capturedAt ? new Date(body.capturedAt) : null;
      if ([lat, lng, acc].some((n) => Number.isNaN(n)) || (lat === null) !== (lng === null) || (at && Number.isNaN(at.getTime()))) {
        throw new ApiError('VALIDATION_FAILED', { fields: { capture: 'The location or time from the camera is not valid' } });
      }
      // The capture time must be a real moment: not in the future (2 minutes of clock drift allowed).
      if (at && at.getTime() > Date.now() + 120_000) throw new ApiError('VALIDATION_FAILED', { fields: { capture: 'The photo time is in the future' } });
      capture = { capturedAt: at, latitude: lat, longitude: lng, accuracyM: acc, isLive: body.isLive === 'true' || body.isLive === true };
    }
    return inTx(this.pool, async (c) => {
      await this.lockOwn(c, dealId, partnerId);
      if (kind === 'LAND_DOCUMENT') {
        const max = (await this.settings.view()).landDocMaxFiles;
        const n = Number((await c.query(`SELECT count(*) AS n FROM prm.files WHERE deal_id = $1 AND kind = 'LAND_DOCUMENT' AND removed_at IS NULL`, [dealId])).rows[0].n);
        if (n >= max) throw new ApiError('VALIDATION_FAILED', { fields: { file: `Up to ${max} land documents` } }, `You can add up to ${max} land documents.`);
      }
      const stored = await this.files.store(c, {
        kind, file, dealId, partnerId, uploadedBy: { type: 'GROWTH_PARTNER', id: partnerId },
        aadhaarLast4: typeof body.aadhaarLast4 === 'string' ? body.aadhaarLast4.trim() : null, capture, docType,
      });
      if (SINGLE_KINDS.includes(kind)) {
        await c.query(`UPDATE prm.files SET removed_at = now() WHERE deal_id = $1 AND kind = $2 AND id <> $3 AND removed_at IS NULL`, [dealId, kind, stored.id]);
      }
      await c.query('UPDATE prm.deals SET updated_at = now() WHERE id = $1', [dealId]);
      return { id: stored.id, kind, name: stored.originalFilename, sizeBytes: stored.sizeBytes, mimeType: stored.mimeType };
    });
  }

  async removeFile(partnerId: string, dealId: string, fileId: string): Promise<void> {
    if (!UUID_RE.test(fileId)) throw new ApiError('NOT_FOUND');
    await inTx(this.pool, async (c) => {
      await this.lockOwn(c, dealId, partnerId);
      const r = await c.query(
        `UPDATE prm.files SET removed_at = now() WHERE id = $1 AND deal_id = $2 AND removed_at IS NULL AND uploaded_by_type = 'GROWTH_PARTNER' RETURNING id`,
        [fileId, dealId],
      );
      if (!r.rowCount) throw new ApiError('NOT_FOUND');
    });
  }

  /** What is still missing before the deal can be sent (field / file → message). */
  private async missing(c: PoolClient, dealId: string): Promise<Record<string, string>> {
    const g = (await c.query(
      `SELECT d.title, g.* FROM prm.deals d JOIN prm.gpl_details g ON g.deal_id = d.id WHERE d.id = $1`, [dealId],
    )).rows[0];
    const out: Record<string, string> = {};
    for (const [k, msg] of REQUIRED_FIELDS) {
      const col = k === 'title' ? 'title' : COLUMN[k as Exclude<keyof GplPatch, 'title'>];
      if (g[col] === null || g[col] === undefined || g[col] === '') out[k] = msg;
    }
    if (!g.owner_consent) out.ownerConsent = "Confirm the owner agreed to share these details";
    const have = new Set((await c.query(`SELECT DISTINCT kind FROM prm.files WHERE deal_id = $1 AND removed_at IS NULL`, [dealId])).rows.map((r) => r.kind));
    for (const [kind, msg] of REQUIRED_FILES) if (!have.has(kind)) out[`files.${kind}`] = msg;
    return out;
  }

  /**
   * Sends the deal to SGK. First time: DRAFT → SUBMITTED with a new GPL-#### ID. After "Request changes":
   * CHANGES_REQUESTED → RESUBMITTED, same ID. Both declarations must be ticked. The same land sent earlier by anyone
   * blocks it ("This project already exists"); the partner is told what matched, never who sent it.
   */
  async submit(partnerId: string, dealId: string, body: Record<string, unknown>, meta: RequestMeta): Promise<{ id: string; dealCode: string; status: DealStatus }> {
    const decl: Record<string, string> = {};
    if (body.declareTrue !== true) decl.declareTrue = 'Tick to confirm the details are true';
    if (body.declareVisited !== true) decl.declareVisited = 'Tick to confirm you visited the land and met the owner';
    let duplicate: DuplicateMatch[] = [];
    let code = '';
    try {
      const out = await inTx(this.pool, async (c) => {
        const d = await this.lockOwn(c, dealId, partnerId);
        const missing = { ...(await this.missing(c, dealId)), ...decl };
        if (Object.keys(missing).length) throw new ApiError('VALIDATION_FAILED', { fields: missing }, 'Some details are still missing.');
        // One submission at a time across all partners, so two partners cannot both be "first" with the same land.
        await c.query(`SELECT pg_advisory_xact_lock(hashtext('prm-gpl-submit'))`);
        duplicate = await findDuplicates(c, dealId);
        if (duplicate.length) throw new ApiError('PRM_DUPLICATE_PROJECT');
        const resubmit = d.status === 'CHANGES_REQUESTED';
        // A replaced KYC file needs a fresh check; checks of files that did not change stay.
        await c.query(
          `DELETE FROM prm.kyc_checks k WHERE k.deal_id = $1 AND NOT EXISTS (SELECT 1 FROM prm.files f WHERE f.id = k.file_id AND f.removed_at IS NULL)`, [dealId],
        );
        // Changes asked by Legal go straight back to Legal ("continue from the same step"), as long as the owner KYC
        // is still verified (no KYC file was replaced). Otherwise the deal starts again at internal review.
        let to: DealStatus = resubmit ? 'RESUBMITTED' : 'SUBMITTED';
        if (resubmit) {
          const asked = (await c.query(
            `SELECT from_status FROM prm.deal_events WHERE deal_id = $1 AND event = 'CHANGES_REQUESTED' ORDER BY created_at DESC LIMIT 1`, [dealId],
          )).rows[0];
          const kycOk = Number((await c.query(
            `SELECT count(*) AS n FROM prm.kyc_checks WHERE deal_id = $1 AND subject = 'OWNER' AND status = 'VERIFIED'`, [dealId],
          )).rows[0].n) === 3;
          if (asked?.from_status === 'LEGAL_REVIEW' && kycOk) to = 'LEGAL_REVIEW';
        }
        code = d.deal_code ?? (await c.query(`SELECT prm.next_deal_code('GPL') AS c`)).rows[0].c;
        await c.query(
          `UPDATE prm.deals SET status = $2, deal_code = $3, submitted_at = COALESCE(submitted_at, now()), status_changed_at = now(), updated_at = now() WHERE id = $1`,
          [dealId, to, code],
        );
        await c.query('UPDATE prm.gpl_details SET declarations_at = now() WHERE deal_id = $1', [dealId]);
        await addEvent(c, { dealId, event: resubmit ? 'RESUBMITTED' : 'SUBMITTED', from: d.status, to, partnerVisible: true, actorType: 'GROWTH_PARTNER', actorId: partnerId });
        await this.audit.record({
          category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId,
          action: !resubmit ? 'PRM_GPL_SUBMITTED' : to === 'LEGAL_REVIEW' ? 'PRM_GPL_CHANGES_DONE_LEGAL' : 'PRM_GPL_RESUBMITTED',
          entityType: 'prm_deal', entityId: dealId, before: { status: d.status }, after: { status: to, dealCode: code },
          ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
        }, c);
        return { id: dealId, dealCode: code, status: to };
      });
      return out;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'PRM_DUPLICATE_PROJECT') {
        // Recorded for SGK (which earlier deal matched); the partner only learns what kind of detail matched.
        await this.audit.record({
          category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'PRM_DUPLICATE_BLOCKED', entityType: 'prm_deal', entityId: dealId,
          metadata: { matches: duplicate }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
        });
        const matched = [...new Set(duplicate.flatMap((m) => m.matched))];
        throw new ApiError('PRM_DUPLICATE_PROJECT', { matched });
      }
      throw e;
    }
  }

  /** Deletes a draft that was never sent, with its files. */
  async deleteDraft(partnerId: string, dealId: string, meta: RequestMeta): Promise<void> {
    const keys = await inTx(this.pool, async (c) => {
      const d = await this.lockOwn(c, dealId, partnerId, false);
      if (d.status !== 'DRAFT' || d.deal_code) throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status }, 'Only a draft can be deleted.');
      const files = (await c.query('DELETE FROM prm.files WHERE deal_id = $1 RETURNING storage_key', [dealId])).rows.map((r) => r.storage_key as string);
      await c.query('DELETE FROM prm.gpl_details WHERE deal_id = $1', [dealId]);
      await c.query('DELETE FROM prm.deals WHERE id = $1', [dealId]);
      await this.audit.record({
        category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'PRM_DRAFT_DELETED', entityType: 'prm_deal', entityId: dealId,
        before: { title: d.title, files: files.length }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, c);
      return files;
    });
    await Promise.all(keys.map((k) => this.storage.delete(k).catch(() => undefined)));
  }

  /** The partner withdraws a sent deal before the go-ahead. */
  async withdraw(partnerId: string, dealId: string, body: Record<string, unknown>, meta: RequestMeta): Promise<{ status: DealStatus }> {
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
    return inTx(this.pool, async (c) => {
      if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
      const d = (await c.query('SELECT status FROM prm.deals WHERE id = $1 AND growth_partner_id = $2 FOR UPDATE', [dealId, partnerId])).rows[0];
      if (!d) throw new ApiError('NOT_FOUND');
      const open: DealStatus[] = ['SUBMITTED', 'RESUBMITTED', 'INTERNAL_REVIEW', 'CHANGES_REQUESTED', 'LEGAL_REVIEW', 'AWAITING_FINAL_APPROVAL', 'GO_AHEAD_SENT'];
      if (!open.includes(d.status)) throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status }, 'This project can no longer be withdrawn here.');
      await c.query(`UPDATE prm.deals SET status = 'WITHDRAWN', status_changed_at = now(), updated_at = now() WHERE id = $1`, [dealId]);
      await addEvent(c, { dealId, event: 'WITHDRAWN', from: d.status, to: 'WITHDRAWN', comment: reason || null, partnerVisible: true, actorType: 'GROWTH_PARTNER', actorId: partnerId });
      await this.audit.record({
        category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'PRM_DEAL_WITHDRAWN', entityType: 'prm_deal', entityId: dealId,
        before: { status: d.status }, after: { status: 'WITHDRAWN', reason: reason || null }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, c);
      return { status: 'WITHDRAWN' as DealStatus };
    });
  }

  /** Per-deal WhatsApp updates on/off (used only if the partner opted in to WhatsApp). */
  async setDealWhatsapp(partnerId: string, dealId: string, body: Record<string, unknown>, meta: RequestMeta): Promise<{ whatsappUpdates: boolean }> {
    if (typeof body.on !== 'boolean') throw new ApiError('VALIDATION_FAILED', { fields: { on: 'Must be true or false' } });
    if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
    return inTx(this.pool, async (c) => {
      const r = await c.query('UPDATE prm.deals SET whatsapp_updates = $3 WHERE id = $1 AND growth_partner_id = $2 RETURNING id', [dealId, partnerId, body.on]);
      if (!r.rowCount) throw new ApiError('NOT_FOUND');
      await this.audit.record({
        category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'PRM_DEAL_WHATSAPP_CHANGED', entityType: 'prm_deal', entityId: dealId,
        after: { whatsappUpdates: body.on }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, c);
      return { whatsappUpdates: body.on as boolean };
    });
  }
}

