import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { DealStatus, STAFF_STATUS_LABEL, partnerGroup } from './deal-status';
import { LEGAL_ITEMS, LegalItem, distanceM } from './gpl-fields';
import { PrmClosingService } from './prm-closing.service';
import { PrmGpiService } from './prm-gpi.service';
import { PrmFileKind, PrmFilesService, canOpen } from './prm-files.service';
import { EDITABLE, Upload, addEvent, findDuplicates, inTx } from './prm-gpl.service';
import { PRM_PERMISSION } from './prm-permissions';
import { PrmSettingsService, Slab } from './prm-settings.service';

export const KYC_ITEMS = { PHOTO: 'OWNER_PHOTO', AADHAAR: 'OWNER_AADHAAR', PAN: 'OWNER_PAN' } as const;
export type KycItem = keyof typeof KYC_ITEMS;
export { LEGAL_ITEMS, LegalItem };
const CO_KYC = { PHOTO: 'CO_INVESTOR_PHOTO', AADHAAR: 'CO_INVESTOR_AADHAAR', PAN: 'CO_INVESTOR_PAN' } as const;

const INTERNAL_STAGE: DealStatus[] = ['SUBMITTED', 'RESUBMITTED', 'INTERNAL_REVIEW'];

/** Commission on an amount from the slab table (a slab covers above min up to and including max). */
export function commissionFor(slabs: Slab[], dealType: 'GPL' | 'GPI', amount: number | null): { ratePercent: number; amount: number } | null {
  if (!amount) return null;
  const s = slabs.find((x) => x.dealType === dealType && (amount > x.minAmount || x.minAmount === 0) && (x.maxAmount === null || amount <= x.maxAmount));
  return s ? { ratePercent: s.ratePercent, amount: Math.round(amount * s.ratePercent) / 100 } : null;
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

interface FileRow {
  id: string; kind: PrmFileKind; original_filename: string; size_bytes: number; mime_type: string; aadhaar_last4: string | null;
  captured_at: Date | null; latitude: string | null; longitude: string | null; accuracy_m: string | null; is_live_capture: boolean | null; created_at: Date; doc_type: string | null;
}

/** Between the go-ahead and the Advance: SGK enters the accepted price and the landowner accepts it by code. */
const PRICE_STAGE: DealStatus[] = ['GO_AHEAD_SENT', 'PARTNER_CONFIRMED'];

/**
 * Deal screens for both sides and the staff review steps of a GPL (PRM screen designs):
 * internal review (with owner KYC Verify / Reject) → legal checklist (4 items) → awaiting final approval.
 * Request changes and Reject are possible at both review steps; the comment is shown to the partner.
 */
@Injectable()
export class PrmReviewService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly files: PrmFilesService,
    private readonly settings: PrmSettingsService,
    private readonly audit: AuditService,
    private readonly closing: PrmClosingService,
    private readonly gpi: PrmGpiService,
  ) {}

  private async load(db: Pool | PoolClient, dealId: string) {
    if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
    const d = (await db.query(
      `SELECT d.*, g.project_stage, g.size_value, g.size_unit, g.asking_price, g.govt_value, g.deal_kind, g.latitude, g.longitude, g.address,
              g.survey_details, g.owner_name, g.owner_mobile_e164, g.owner_email, g.owner_gender, g.accepted_price, g.accepted_price_note, g.accepted_price_at, g.price_accepted_at, g.price_accepted_email, g.owner_pan_number, g.owner_consent, g.declarations_at
         FROM prm.deals d LEFT JOIN prm.gpl_details g ON g.deal_id = d.id WHERE d.id = $1`,
      [dealId],
    )).rows[0];
    if (!d) throw new ApiError('NOT_FOUND');
    const [files, kyc, legal, events] = await Promise.all([
      db.query<FileRow>(
        `SELECT id, kind, original_filename, size_bytes, mime_type, aadhaar_last4, captured_at, latitude, longitude, accuracy_m, is_live_capture, created_at, doc_type
           FROM prm.files WHERE deal_id = $1 AND removed_at IS NULL ORDER BY created_at`, [dealId],
      ),
      db.query(
        `SELECT k.item, k.status, k.note, k.file_id, k.checked_at, s.full_name FROM prm.kyc_checks k JOIN identity.staff_users s ON s.id = k.checked_by
          WHERE k.deal_id = $1 AND k.subject = 'OWNER'`, [dealId],
      ),
      db.query(
        `SELECT l.item, l.verified, l.note, l.checked_at, s.full_name FROM prm.legal_checks l JOIN identity.staff_users s ON s.id = l.checked_by WHERE l.deal_id = $1`, [dealId],
      ),
      db.query(
        `SELECT e.id, e.event, e.from_status, e.to_status, e.comment, e.attachment_id, e.partner_visible, e.actor_type, e.created_at,
                CASE WHEN e.actor_type = 'STAFF' THEN s.full_name ELSE g.full_name END AS actor_name
           FROM prm.deal_events e
           LEFT JOIN identity.staff_users s ON e.actor_type = 'STAFF' AND s.id = e.actor_id
           LEFT JOIN partner.growth_partners g ON e.actor_type = 'GROWTH_PARTNER' AND g.id = e.actor_id
          WHERE e.deal_id = $1 ORDER BY e.id`, [dealId],
      ),
    ]);
    return { d, files: files.rows, kyc: kyc.rows, legal: legal.rows, events: events.rows };
  }

  private land(d: Record<string, unknown>) {
    return {
      projectStage: d.project_stage, sizeValue: num(d.size_value), sizeUnit: d.size_unit, askingPrice: num(d.asking_price), govtValue: num(d.govt_value),
      dealKind: d.deal_kind, latitude: num(d.latitude), longitude: num(d.longitude), address: d.address, surveyDetails: d.survey_details,
    };
  }

  private fileView(f: FileRow, d: Record<string, unknown>, openable: boolean) {
    const pin = d.latitude !== null && d.latitude !== undefined ? { lat: Number(d.latitude), lng: Number(d.longitude) } : null;
    const at = f.latitude !== null ? { lat: Number(f.latitude), lng: Number(f.longitude) } : null;
    return {
      id: f.id, kind: f.kind, name: f.original_filename, sizeBytes: f.size_bytes, mimeType: f.mime_type, aadhaarLast4: f.aadhaar_last4,
      capturedAt: f.captured_at?.toISOString() ?? null, latitude: at?.lat ?? null, longitude: at?.lng ?? null, accuracyM: num(f.accuracy_m),
      isLive: f.is_live_capture, distanceFromPinM: pin && at ? distanceM(pin, at) : null, uploadedAt: f.created_at.toISOString(), canOpen: openable, docType: f.doc_type,
    };
  }

  private kycView(kyc: Array<Record<string, any>>, files: FileRow[], staff: boolean) {
    const out: Record<string, unknown> = {};
    for (const [item, kind] of Object.entries(KYC_ITEMS)) {
      const file = files.find((f) => f.kind === kind);
      const c = kyc.find((k) => k.item === item && file && k.file_id === file.id);
      out[item] = {
        status: c ? c.status : file ? 'PENDING' : 'MISSING',
        note: c?.status === 'REJECTED' || staff ? c?.note ?? null : null,
        ...(staff ? { checkedBy: c?.full_name ?? null, checkedAt: c?.checked_at?.toISOString() ?? null } : {}),
      };
    }
    return out;
  }

  private legalView(legal: Array<Record<string, any>>, staff: boolean) {
    return LEGAL_ITEMS.map((item) => {
      const l = legal.find((x) => x.item === item);
      return { item, verified: !!l?.verified, ...(staff ? { note: l?.note ?? null, checkedBy: l?.full_name ?? null, checkedAt: l?.checked_at?.toISOString() ?? null } : {}) };
    });
  }

  // ---------- partner ----------
  async partnerDetail(partnerId: string, dealId: string) {
    const x = await this.load(this.pool, dealId);
    if (x.d.growth_partner_id !== partnerId) throw new ApiError('NOT_FOUND');
    const status = x.d.status as DealStatus;
    const draft = status === 'DRAFT';
    const slabs = await this.settings.slabs();
    const lastChange = [...x.events].reverse().find((e) => e.event === 'CHANGES_REQUESTED');
    const investment = x.d.deal_type === 'GPI' ? await this.gpi.extras(dealId, { kind: 'PARTNER' }) : null;
    return {
      id: x.d.id, dealCode: x.d.deal_code, dealType: x.d.deal_type, title: x.d.title, status, group: partnerGroup(status),
      editable: EDITABLE.includes(status), canWithdraw: ['SUBMITTED', 'RESUBMITTED', 'INTERNAL_REVIEW', 'CHANGES_REQUESTED', 'LEGAL_REVIEW', 'AWAITING_FINAL_APPROVAL', 'GO_AHEAD_SENT'].includes(status),
      canDelete: draft && !x.d.deal_code, whatsappUpdates: x.d.whatsapp_updates, submittedAt: x.d.submitted_at?.toISOString() ?? null,
      land: this.land(x.d),
      owner: { name: x.d.owner_name, mobile: x.d.owner_mobile_e164, email: x.d.owner_email, gender: x.d.owner_gender, panNumber: x.d.owner_pan_number, consent: x.d.owner_consent },
      files: x.files.map((f) => this.fileView(f, x.d, canOpen(f.kind, { kind: 'PARTNER', permissions: [], isOwner: true, isDraft: draft }))),
      kyc: this.kycView(x.kyc, x.files, false),
      legal: this.legalView(x.legal, false),
      changeRequest: status === 'CHANGES_REQUESTED' && lastChange ? { comment: lastChange.comment, at: lastChange.created_at.toISOString(), attachmentId: lastChange.attachment_id } : null,
      timeline: x.events.filter((e) => e.partner_visible).map((e) => ({
        event: e.event, toStatus: e.to_status, comment: e.comment, attachmentId: e.attachment_id, at: e.created_at.toISOString(),
        by: e.actor_type === 'STAFF' ? 'SGK' : 'You',
      })),
      commission: x.d.deal_type === 'GPI' ? investment?.commission ?? null : commissionFor(slabs, 'GPL', num(x.d.accepted_price) ?? num(x.d.asking_price)),
      investment,
      price: this.priceView(x.d),
      ...(await this.closing.extras(dealId, { kind: 'PARTNER' })),
    };
  }

  /** GPL: asking price (the partner's), the accepted price (SGK, after the in-person talks) and the landowner's acceptance. */
  private priceView(d: Record<string, any>) {
    if (d.deal_type !== 'GPL') return null;
    return {
      asking: num(d.asking_price), accepted: num(d.accepted_price), note: d.accepted_price_note ?? null, enteredAt: d.accepted_price_at?.toISOString() ?? null,
      landownerAcceptedAt: d.price_accepted_at?.toISOString() ?? null,
      open: PRICE_STAGE.includes(d.status as DealStatus),
    };
  }

  // ---------- staff ----------
  async staffDetail(actor: StaffContext, dealId: string) {
    const x = await this.load(this.pool, dealId);
    if (x.d.status === 'DRAFT') throw new ApiError('NOT_FOUND'); // drafts are the partner's own until sent
    const status = x.d.status as DealStatus;
    const [partner, slabs, dup] = await Promise.all([
      this.pool.query(
        `SELECT g.id, g.full_name, g.gp_id, g.mobile_e164, g.email, g.location,
                (SELECT count(*) FROM prm.deals o WHERE o.growth_partner_id = g.id AND o.status <> 'DRAFT') AS deals_sent
           FROM partner.growth_partners g WHERE g.id = $1`, [x.d.growth_partner_id],
      ),
      this.settings.slabs(),
      findDuplicates(this.pool, dealId),
    ]);
    const p = partner.rows[0];
    const has = (perm: string) => actor.permissions.includes(perm);
    const kyc = this.kycView(x.kyc, x.files, true) as Record<KycItem, { status: string }>;
    const legal = this.legalView(x.legal, true);
    const gpi = x.d.deal_type === 'GPI';
    const investment = gpi ? await this.gpi.extras(dealId, { kind: 'STAFF', actor }) : null;
    return {
      id: x.d.id, dealCode: x.d.deal_code, dealType: x.d.deal_type, title: x.d.title, status, statusLabel: STAFF_STATUS_LABEL[status],
      submittedAt: x.d.submitted_at?.toISOString() ?? null, statusChangedAt: x.d.status_changed_at.toISOString(),
      land: this.land(x.d),
      owner: { name: x.d.owner_name, mobile: x.d.owner_mobile_e164, email: x.d.owner_email, gender: x.d.owner_gender, panNumber: x.d.owner_pan_number, consent: x.d.owner_consent },
      partner: { id: p.id, name: p.full_name, gpId: p.gp_id, mobile: p.mobile_e164, email: p.email, location: p.location, dealsSent: Number(p.deals_sent) },
      files: x.files.map((f) => this.fileView(f, x.d, canOpen(f.kind, { kind: 'STAFF', permissions: actor.permissions, isOwner: false, isDraft: false }))),
      kyc, legal, legalNote: x.d.legal_note,
      duplicates: dup.map((m) => ({ dealId: m.dealId, dealCode: m.dealCode, matched: m.matched })),
      commission: gpi ? investment?.commission ?? null : commissionFor(slabs, 'GPL', num(x.d.accepted_price) ?? num(x.d.asking_price)),
      readiness: await this.closing.readiness(this.pool, dealId, x.d.deal_type),
      investment,
      price: this.priceView(x.d),
      history: x.events.map((e) => ({
        event: e.event, fromStatus: e.from_status, toStatus: e.to_status, comment: e.comment, attachmentId: e.attachment_id, partnerVisible: e.partner_visible,
        by: e.actor_name, byType: e.actor_type, at: e.created_at.toISOString(),
      })),
      can: {
        verifyKyc: has(PRM_PERMISSION.kycVerify) && INTERNAL_STAGE.includes(status),
        internalDecision: has(PRM_PERMISSION.reviewInternal) && INTERNAL_STAGE.includes(status),
        legal: !gpi && has(PRM_PERMISSION.legalChecklist) && status === 'LEGAL_REVIEW',
        setPrice: !gpi && (has(PRM_PERMISSION.recordPayments) || has(PRM_PERMISSION.finalApprove)) && PRICE_STAGE.includes(status),
        coordinate: has(PRM_PERMISSION.coordinate),
      },
      ...(await this.closing.extras(dealId, { kind: 'STAFF', actor })),
    };
  }

  /** Locks a deal for a staff action and checks its status. */
  private async lock(c: PoolClient, dealId: string, allowed: DealStatus[]) {
    if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
    const d = (await c.query(`SELECT id, status, deal_code, deal_type FROM prm.deals WHERE id = $1 AND status <> 'DRAFT' FOR UPDATE`, [dealId])).rows[0];
    if (!d) throw new ApiError('NOT_FOUND');
    if (!allowed.includes(d.status)) throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status });
    return d as { id: string; status: DealStatus; deal_code: string; deal_type: string };
  }

  private async move(c: PoolClient, dealId: string, to: DealStatus): Promise<void> {
    await c.query('UPDATE prm.deals SET status = $2, status_changed_at = now(), updated_at = now() WHERE id = $1', [dealId, to]);
  }

  /** The first staff action on a newly sent deal opens its internal review. */
  private async openReview(c: PoolClient, d: { id: string; status: DealStatus }, actor: StaffContext): Promise<DealStatus> {
    if (d.status !== 'SUBMITTED' && d.status !== 'RESUBMITTED') return d.status;
    await this.move(c, d.id, 'INTERNAL_REVIEW');
    await addEvent(c, { dealId: d.id, event: 'REVIEW_STARTED', from: d.status, to: 'INTERNAL_REVIEW', partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
    return 'INTERNAL_REVIEW';
  }

  private auditStaff(c: PoolClient, actor: StaffContext, meta: RequestMeta, action: string, dealId: string, extra: Record<string, unknown>) {
    return this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType: 'prm_deal', entityId: dealId,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }

  /** Verify or Reject one owner KYC item (prm.kyc.verify). A rejection needs a reason. */
  async checkKyc(actor: StaffContext, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const item = body.item as KycItem;
    const decision = body.decision;
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
    const fields: Record<string, string> = {};
    if (!(item in KYC_ITEMS)) fields.item = 'Must be PHOTO, AADHAAR or PAN';
    if (decision !== 'VERIFY' && decision !== 'REJECT') fields.decision = 'Must be VERIFY or REJECT';
    if (decision === 'REJECT' && !note) fields.note = 'Give the reason';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return inTx(this.pool, async (c) => {
      const d = await this.lock(c, dealId, INTERNAL_STAGE);
      // A GPI's KYC is per co-investor: subject = the co-investor's id.
      let subject = 'OWNER';
      let file: { id: string } | undefined;
      if (d.deal_type === 'GPI') {
        subject = typeof body.subject === 'string' ? body.subject : '';
        if (!UUID_RE.test(subject) || !(await c.query('SELECT 1 FROM prm.co_investors WHERE id = $1 AND deal_id = $2', [subject, dealId])).rowCount) {
          throw new ApiError('VALIDATION_FAILED', { fields: { subject: 'Choose the co-investor' } });
        }
        file = (await c.query(`SELECT id FROM prm.files WHERE deal_id = $1 AND co_investor_id = $2 AND kind = $3 AND removed_at IS NULL`, [dealId, subject, CO_KYC[item]])).rows[0];
      } else {
        file = (await c.query(`SELECT id FROM prm.files WHERE deal_id = $1 AND kind = $2 AND removed_at IS NULL`, [dealId, KYC_ITEMS[item]])).rows[0];
      }
      if (!file) throw new ApiError('VALIDATION_FAILED', { fields: { item: 'The partner has not added this document' } });
      const status = await this.openReview(c, d, actor);
      const result = decision === 'VERIFY' ? 'VERIFIED' : 'REJECTED';
      await c.query(
        `INSERT INTO prm.kyc_checks (deal_id, subject, item, file_id, status, note, checked_by) VALUES ($1, $7, $2, $3, $4, $5, $6)
         ON CONFLICT (deal_id, subject, item) DO UPDATE SET file_id = EXCLUDED.file_id, status = EXCLUDED.status, note = EXCLUDED.note,
                                                           checked_by = EXCLUDED.checked_by, checked_at = now()`,
        [dealId, item, file.id, result, note || null, actor.staffId, subject],
      );
      await addEvent(c, { dealId, event: `KYC_${result}`, comment: `${item}${note ? `: ${note}` : ''}`, partnerVisible: false, actorType: 'STAFF', actorId: actor.staffId });
      await this.auditStaff(c, actor, meta, d.deal_type === 'GPI' ? 'PRM_CO_INVESTOR_KYC_CHECKED' : 'PRM_OWNER_KYC_CHECKED', dealId, { after: { subject, item, result, note: note || null, fileId: file.id } });
      return { item, status: result, dealStatus: status };
    });
  }

  private parseDecision(body: Record<string, unknown>, allowed: string[], commentOptionalFor: string[] = []) {
    const decision = String(body.decision ?? '');
    const comment = typeof body.comment === 'string' ? body.comment.trim() : '';
    const fields: Record<string, string> = {};
    if (!allowed.includes(decision)) fields.decision = `Must be one of ${allowed.join(', ')}`;
    if (!comment && !commentOptionalFor.includes(decision)) fields.comment = 'Write a comment for the partner';
    if (comment.length > 2000) fields.comment = 'Up to 2000 characters';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return { decision, comment };
  }

  private async attach(c: PoolClient, actor: StaffContext, dealId: string, file: Upload | undefined): Promise<string | null> {
    if (!file) return null;
    const stored = await this.files.store(c, { kind: 'REVIEW_ATTACHMENT', file, dealId, partnerId: null, uploadedBy: { type: 'STAFF', id: actor.staffId } });
    return stored.id;
  }

  /**
   * Internal review decision (prm.review.internal): APPROVE → Legal review (all 3 owner KYC items verified first),
   * CHANGES → back to the partner, REJECT → closed. The comment is shown to the partner.
   */
  async internalDecision(actor: StaffContext, dealId: string, body: Record<string, unknown>, file: Upload | undefined, meta: RequestMeta) {
    const { decision, comment } = this.parseDecision(body, ['APPROVE', 'CHANGES', 'REJECT']);
    return inTx(this.pool, async (c) => {
      const d = await this.lock(c, dealId, INTERNAL_STAGE);
      const from = await this.openReview(c, d, actor);
      if (decision === 'APPROVE' && d.deal_type === 'GPI') {
        if (!(await this.closing.readiness(c, dealId, 'GPI')).kycVerified) {
          throw new ApiError('VALIDATION_FAILED', { fields: { decision: "Verify every co-investor's photo, Aadhaar and PAN first" } }, "Verify every co-investor's photo, Aadhaar and PAN first.");
        }
      } else if (decision === 'APPROVE') {
        const ok = (await c.query(
          `SELECT count(*) AS n FROM prm.kyc_checks k JOIN prm.files f ON f.id = k.file_id AND f.removed_at IS NULL
            WHERE k.deal_id = $1 AND k.subject = 'OWNER' AND k.status = 'VERIFIED'`, [dealId],
        )).rows[0].n;
        if (Number(ok) < 3) throw new ApiError('VALIDATION_FAILED', { fields: { decision: "Verify the owner's photo, Aadhaar and PAN first" } }, "Verify the owner's photo, Aadhaar and PAN first.");
      }
      // A GPI has no legal step of its own (the project's land was checked when it was published).
      const to: DealStatus = decision === 'APPROVE' ? (d.deal_type === 'GPI' ? 'AWAITING_FINAL_APPROVAL' : 'LEGAL_REVIEW') : decision === 'CHANGES' ? 'CHANGES_REQUESTED' : 'REJECTED';
      const attachmentId = await this.attach(c, actor, dealId, file);
      await this.move(c, dealId, to);
      const event = decision === 'APPROVE' ? 'INTERNAL_APPROVED' : decision === 'CHANGES' ? 'CHANGES_REQUESTED' : 'REJECTED';
      await addEvent(c, { dealId, event, from, to, comment, attachmentId, partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      const action = decision === 'APPROVE' ? 'PRM_INTERNAL_APPROVED' : decision === 'CHANGES' ? 'PRM_CHANGES_REQUESTED' : 'PRM_DEAL_REJECTED';
      await this.auditStaff(c, actor, meta, action, dealId, { before: { status: from }, after: { status: to, comment, attachmentId, step: 'INTERNAL' } });
      return { status: to };
    });
  }

  /** Saves the legal checklist (prm.legal.checklist). Items not sent keep their value. */
  async saveLegal(actor: StaffContext, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const items = (body.items ?? {}) as Record<string, unknown>;
    const fields: Record<string, string> = {};
    const updates: Array<{ item: LegalItem; verified: boolean; note: string | null }> = [];
    if (typeof items !== 'object' || Array.isArray(items)) fields.items = 'Must be an object';
    else {
      for (const [k, v] of Object.entries(items)) {
        if (!(LEGAL_ITEMS as readonly string[]).includes(k)) { fields[`items.${k}`] = 'Unknown checklist item'; continue; }
        const o = (v ?? {}) as Record<string, unknown>;
        if (typeof o.verified !== 'boolean') { fields[`items.${k}`] = 'verified must be true or false'; continue; }
        const note = typeof o.note === 'string' && o.note.trim() ? o.note.trim().slice(0, 500) : null;
        updates.push({ item: k as LegalItem, verified: o.verified, note });
      }
    }
    const legalNote = body.note === undefined ? undefined : typeof body.note === 'string' ? body.note.trim().slice(0, 1000) || null : null;
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return inTx(this.pool, async (c) => {
      await this.lock(c, dealId, ['LEGAL_REVIEW']);
      const before = (await c.query('SELECT item, verified FROM prm.legal_checks WHERE deal_id = $1', [dealId])).rows;
      for (const u of updates) {
        await c.query(
          `INSERT INTO prm.legal_checks (deal_id, item, verified, note, checked_by) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (deal_id, item) DO UPDATE SET verified = EXCLUDED.verified, note = EXCLUDED.note, checked_by = EXCLUDED.checked_by, checked_at = now()`,
          [dealId, u.item, u.verified, u.note, actor.staffId],
        );
      }
      if (legalNote !== undefined) await c.query('UPDATE prm.deals SET legal_note = $2, updated_at = now() WHERE id = $1', [dealId, legalNote]);
      const done = Number((await c.query('SELECT count(*) AS n FROM prm.legal_checks WHERE deal_id = $1 AND verified', [dealId])).rows[0].n);
      await this.auditStaff(c, actor, meta, 'PRM_LEGAL_CHECKLIST_SAVED', dealId, {
        before: { items: Object.fromEntries(before.map((r) => [r.item, r.verified])) }, after: { items: Object.fromEntries(updates.map((u) => [u.item, u.verified])), verifiedCount: done },
      });
      return { verifiedCount: done, total: LEGAL_ITEMS.length };
    });
  }

  /** Legal decision: FINAL_APPROVAL (all 4 items verified) → Awaiting final approval; CHANGES; REJECT. */
  async legalDecision(actor: StaffContext, dealId: string, body: Record<string, unknown>, file: Upload | undefined, meta: RequestMeta) {
    const { decision, comment } = this.parseDecision(body, ['FINAL_APPROVAL', 'CHANGES', 'REJECT'], ['FINAL_APPROVAL']);
    return inTx(this.pool, async (c) => {
      await this.lock(c, dealId, ['LEGAL_REVIEW']);
      if (decision === 'FINAL_APPROVAL') {
        const done = Number((await c.query('SELECT count(*) AS n FROM prm.legal_checks WHERE deal_id = $1 AND verified', [dealId])).rows[0].n);
        if (done < LEGAL_ITEMS.length) throw new ApiError('VALIDATION_FAILED', { fields: { decision: 'Verify all 4 checklist items first' } }, 'Verify all 4 checklist items first.');
      }
      const to: DealStatus = decision === 'FINAL_APPROVAL' ? 'AWAITING_FINAL_APPROVAL' : decision === 'CHANGES' ? 'CHANGES_REQUESTED' : 'REJECTED';
      const attachmentId = await this.attach(c, actor, dealId, file);
      await this.move(c, dealId, to);
      const event = decision === 'FINAL_APPROVAL' ? 'SENT_FOR_FINAL_APPROVAL' : decision === 'CHANGES' ? 'CHANGES_REQUESTED' : 'REJECTED';
      // Sending on for final approval is internal; a request for changes or a rejection is the partner's to read.
      await addEvent(c, { dealId, event, from: 'LEGAL_REVIEW', to, comment: comment || null, attachmentId, partnerVisible: decision !== 'FINAL_APPROVAL', actorType: 'STAFF', actorId: actor.staffId });
      const action = decision === 'FINAL_APPROVAL' ? 'PRM_SENT_FOR_FINAL_APPROVAL' : decision === 'CHANGES' ? 'PRM_CHANGES_REQUESTED' : 'PRM_DEAL_REJECTED';
      await this.auditStaff(c, actor, meta, action, dealId, { before: { status: 'LEGAL_REVIEW' }, after: { status: to, comment: comment || null, attachmentId, step: 'LEGAL' } });
      return { status: to };
    });
  }

  /** A comment from Legal in the deal's thread; the partner sees it. */
  async legalComment(actor: StaffContext, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const comment = typeof body.comment === 'string' ? body.comment.trim() : '';
    if (!comment || comment.length > 2000) throw new ApiError('VALIDATION_FAILED', { fields: { comment: 'Write a comment of up to 2000 characters' } });
    return inTx(this.pool, async (c) => {
      await this.lock(c, dealId, ['LEGAL_REVIEW']);
      await addEvent(c, { dealId, event: 'LEGAL_COMMENT', comment, partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      await this.auditStaff(c, actor, meta, 'PRM_LEGAL_COMMENT', dealId, { after: { comment } });
      return { ok: true };
    });
  }
}

