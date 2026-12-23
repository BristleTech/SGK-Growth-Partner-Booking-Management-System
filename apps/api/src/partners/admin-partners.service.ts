import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { FileLinkService } from '../files/file-links';
import { SettingsService } from '../settings/settings.service';
import { IDENTITY_DOC_SQL } from './partner-input';
import { profileImageUrl } from './partner-profile.service';

const STATUSES = ['PENDING_ACTIVATION', 'ACTIVE', 'REJECTED', 'DEACTIVATED'];
/** Cabin bookings that are still open (not finished or ended). */
const OPEN_BOOKING = `('UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED', 'AWAITING_CONFIRMATION', 'CONFIRMED', 'CHECKED_IN')`;
/** PRM deals that are finished or never started (a DRAFT was never sent). */
const PRM_DONE = `('DRAFT', 'COMMISSION_PAID', 'REJECTED', 'WITHDRAWN')`;

/** Admin review of Growth Partners (PRD §08, V0.5 whole-application decision — P3-2 = A). */
@Injectable()
export class AdminPartnersService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly links: FileLinkService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  async list(q: Record<string, unknown>) {
    const where: string[] = [];
    const args: unknown[] = [];
    if (typeof q.status === 'string' && STATUSES.includes(q.status)) {
      args.push(q.status);
      where.push(`p.status = $${args.length}`);
    }
    if (q.categoryId !== undefined && q.categoryId !== '') {
      args.push(Number(q.categoryId));
      where.push(`p.category_id = $${args.length}`);
    }
    if (typeof q.q === 'string' && q.q.trim()) {
      const term = q.q.trim();
      args.push(`%${term}%`);
      const nameArg = args.length;
      const digits = term.replace(/\D/g, '');
      let mobileClause = '';
      if (digits.length >= 3) {
        args.push(`%${digits}%`);
        mobileClause = ` OR p.mobile_e164 LIKE $${args.length}`;
      }
      where.push(`(p.full_name ILIKE $${nameArg} OR p.gp_id ILIKE $${nameArg}${mobileClause})`);
    }
    const pageSize = Math.min(100, Math.max(1, Number(q.pageSize) || 25));
    const page = Math.max(1, Number(q.page) || 1);
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = Number((await this.pool.query(`SELECT count(*) FROM partner.growth_partners p ${w}`, args)).rows[0].count);
    const { rows } = await this.pool.query(
      `SELECT p.id, p.gp_id, p.full_name, p.mobile_e164, p.category_id, c.label AS category_label, p.category_other, p.status, p.kyc_status, p.registered_at,
              (SELECT count(*) FROM partner.kyc_documents k WHERE k.growth_partner_id = p.id AND k.is_current AND k.document_type IN ${IDENTITY_DOC_SQL})::int AS kyc_count
         FROM partner.growth_partners p JOIN master.categories c ON c.id = p.category_id ${w}
        ORDER BY p.registered_at DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      args,
    );
    const counts = (await this.pool.query(`SELECT status, count(*)::int AS n FROM partner.growth_partners GROUP BY status`)).rows;
    return {
      items: rows.map((r) => ({
        id: r.id, gpId: r.gp_id, fullName: r.full_name, mobile: r.mobile_e164, categoryId: r.category_id, categoryLabel: r.category_label,
        categoryOther: r.category_other, status: r.status, kycStatus: r.kyc_status, registeredAt: r.registered_at.toISOString(), kycDocumentCount: r.kyc_count,
      })),
      page, pageSize, total,
      statusCounts: Object.fromEntries(STATUSES.map((s) => [s, counts.find((c) => c.status === s)?.n ?? 0])),
    };
  }

  private async load(id: string) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const { rows } = await this.pool.query(
      `SELECT p.*, c.label AS category_label FROM partner.growth_partners p JOIN master.categories c ON c.id = p.category_id WHERE p.id = $1`, [id]);
    if (!rows[0]) throw new ApiError('NOT_FOUND');
    return rows[0];
  }

  async detail(id: string) {
    const p = await this.load(id);
    const docs = (await this.pool.query(
      `SELECT id, document_type, original_filename, mime_type, file_size_bytes, verification_status, uploaded_at
         FROM partner.kyc_documents WHERE growth_partner_id = $1 AND is_current ORDER BY document_type`, [id],
    )).rows;
    const rd = (await this.pool.query('SELECT * FROM partner.registration_details WHERE growth_partner_id = $1', [id])).rows[0];
    const history = (await this.pool.query(
      `SELECT occurred_at, action, actor_type, actor_role, metadata FROM platform.audit_events
        WHERE category = 'BUSINESS' AND (entity_id = $1 OR metadata->>'partnerId' = $1::text) ORDER BY id`, [id],
    )).rows;
    return {
      id: p.id, gpId: p.gp_id, fullName: p.full_name, mobile: p.mobile_e164, email: p.email, age: p.age, gender: p.gender,
      categoryId: p.category_id, categoryLabel: p.category_label, categoryOther: p.category_other,
      company: p.company, designation: p.designation, location: p.location,
      status: p.status, kycStatus: p.kyc_status, registeredAt: p.registered_at.toISOString(),
      // Offered in the Activate box: the next number in line that nobody holds yet (the Admin may type another).
      nextGpNumber: p.status === 'PENDING_ACTIVATION' ? await this.nextFreeGpNumber() : null,
      activatedAt: p.activated_at ? p.activated_at.toISOString() : null,
      deactivatedAt: p.deactivated_at ? p.deactivated_at.toISOString() : null, deactivationReason: p.deactivation_reason,
      openWork: p.status === 'ACTIVE' ? await this.openWork(this.pool, id) : [],
      rejectionReason: p.rejection_reason, resubmissionCount: p.resubmission_count,
      consentGivenAt: p.consent_given_at ? p.consent_given_at.toISOString() : null,
      profileImageUrl: profileImageUrl(this.links, p.profile_image_key),
      // Registration form V2 details (null for partners registered before 2026-12). Admin-only, like the KYC files.
      registration: rd ? {
        fatherName: rd.father_name, dateOfBirth: isoDate(rd.date_of_birth), altMobile: rd.alt_mobile_e164,
        address: rd.address_line, city: rd.city, district: rd.district, state: rd.state, pinCode: rd.pin_code,
        linkedin: rd.linkedin, website: rd.website, qualification: rd.qualification, organisation: rd.organisation,
        designation: rd.designation, industry: rd.industry, experience: rd.experience, reference: rd.reference,
        panNumber: rd.pan_number, aadhaarLast4: rd.aadhaar_last4,
        nomineeName: rd.nominee_name, nomineeRelation: rd.nominee_relation, nomineeMobile: rd.nominee_mobile_e164,
        termsAcceptedAt: rd.terms_accepted_at.toISOString(), ndaAcceptedAt: rd.nda_accepted_at.toISOString(),
        bankDeclaredAt: rd.bank_declared_at.toISOString(), declaredAt: rd.declared_at.toISOString(), agreementVersion: rd.agreement_version,
      } : null,
      kycDocuments: docs.map((d) => ({
        id: d.id, documentType: d.document_type, originalFilename: d.original_filename, mimeType: d.mime_type,
        sizeBytes: d.file_size_bytes, status: d.verification_status, uploadedAt: d.uploaded_at.toISOString(),
      })),
      history: history.map((h) => ({ at: h.occurred_at.toISOString(), action: h.action, actorType: h.actor_type, actorRole: h.actor_role, metadata: h.metadata })),
    };
  }

  /** KYC viewing (TS §07, AC-22): Admin only, a 5-minute view-only link, and every view is audited. */
  async kycLink(partnerId: string, docId: string, actor: StaffContext, meta: RequestMeta) {
    if (!UUID_RE.test(partnerId) || !UUID_RE.test(docId)) throw new ApiError('NOT_FOUND');
    const { rows } = await this.pool.query(
      `SELECT id, document_type, storage_key, mime_type FROM partner.kyc_documents WHERE id = $1 AND growth_partner_id = $2 AND is_current`,
      [docId, partnerId],
    );
    const d = rows[0];
    if (!d) throw new ApiError('NOT_FOUND');
    await this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'KYC_ACCESSED',
      entityType: 'kyc_document', entityId: d.id, metadata: { partnerId, documentType: d.document_type },
      ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    });
    return { ...this.links.create(d.storage_key, d.mime_type), mimeType: d.mime_type };
  }

  /** The number activation would use if the Admin leaves the box as it is. Reads the line without using it up. */
  private async nextFreeGpNumber(): Promise<number> {
    const { rows } = await this.pool.query(
      `SELECT n FROM generate_series(
                (SELECT coalesce(last_value + 1, start_value) FROM pg_sequences
                  WHERE schemaname = 'partner' AND sequencename = 'gp_number_seq'), 999999) n
        WHERE NOT EXISTS (SELECT 1 FROM partner.growth_partners g WHERE g.gp_number = n) ORDER BY n LIMIT 1`,
    );
    return Number(rows[0]?.n ?? 0);
  }

  async activate(id: string, body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    if (body.checked !== true) throw new ApiError('CHECK_NOT_CONFIRMED');
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const s = await this.settings.partner();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const p = (await client.query('SELECT id, status FROM partner.growth_partners WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!p) throw new ApiError('NOT_FOUND');
      if (p.status !== 'PENDING_ACTIVATION') throw new ApiError('INVALID_STATE_TRANSITION');
      const types = Number((await client.query(
        `SELECT count(DISTINCT document_type) FROM partner.kyc_documents WHERE growth_partner_id = $1 AND is_current AND document_type IN ${IDENTITY_DOC_SQL}`, [id],
      )).rows[0].count);
      if (types < s.kycMinDocumentTypes) throw new ApiError('KYC_MINIMUM_NOT_MET');
      // GP ID: the number the Admin typed (must be unused), or else the next free number in line. Numbers typed by hand
      // are skipped by the automatic line, so the two never clash.
      const chosen = parseGpNumber(body.gpNumber);
      let n: string;
      if (chosen !== null) {
        if ((await client.query('SELECT 1 FROM partner.growth_partners WHERE gp_number = $1', [chosen])).rowCount) {
          throw new ApiError('GP_NUMBER_TAKEN');
        }
        n = String(chosen);
      } else {
        do {
          n = (await client.query(`SELECT nextval('partner.gp_number_seq') AS n`)).rows[0].n as string;
        } while ((await client.query('SELECT 1 FROM partner.growth_partners WHERE gp_number = $1', [n])).rowCount);
      }
      const gpId = `SGP-GP-${n.padStart(6, '0')}`;
      try {
        await client.query(
          `UPDATE partner.growth_partners SET status = 'ACTIVE', kyc_status = 'VERIFIED', gp_number = $2, gp_id = $3,
                  activated_at = now(), activated_by = $4, updated_at = now() WHERE id = $1`,
          [id, n, gpId, actor.staffId],
        );
      } catch (e) {
        // Another Admin took the same number a moment earlier.
        if ((e as { code?: string }).code === '23505') throw new ApiError('GP_NUMBER_TAKEN');
        throw e;
      }
      await client.query(
        `UPDATE partner.kyc_documents SET verification_status = 'VERIFIED', verified_at = now(), verified_by = $2
          WHERE growth_partner_id = $1 AND is_current`,
        [id, actor.staffId],
      );
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'PARTNER_ACTIVATED',
        entityType: 'growth_partner', entityId: id, before: { status: 'PENDING_ACTIVATION' }, after: { status: 'ACTIVE', gpId, kycStatus: 'VERIFIED' },
        metadata: { checkedPictureAndDocuments: true, gpNumberChosenByAdmin: chosen !== null }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
      return { status: 'ACTIVE', gpId, kycStatus: 'VERIFIED' };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  /**
   * What still stops a partner from being deactivated: open cabin bookings, PRM deals still running, commission due,
   * investment returns not yet paid. Deactivation is allowed only when this list is empty.
   */
  async openWork(db: Pool | PoolClient, id: string): Promise<string[]> {
    const r = (await db.query(
      `SELECT (SELECT count(*) FROM booking.bookings b WHERE b.growth_partner_id = $1 AND b.status IN ${OPEN_BOOKING})::int AS bookings,
              (SELECT count(*) FROM prm.deals d WHERE d.growth_partner_id = $1 AND d.status NOT IN ${PRM_DONE})::int AS deals,
              (SELECT coalesce(sum(c.net), 0) FROM prm.commissions c JOIN prm.deals d ON d.id = c.deal_id
                WHERE d.growth_partner_id = $1 AND c.status = 'DUE')::numeric AS commission_due,
              (SELECT count(*) FROM prm.investment_returns r JOIN prm.deals d ON d.id = r.deal_id
                WHERE d.growth_partner_id = $1 AND d.status NOT IN ('DRAFT', 'REJECTED', 'WITHDRAWN')
                  AND NOT EXISTS (SELECT 1 FROM prm.money_events m WHERE m.return_id = r.id AND m.status = 'SUCCESS')
                  AND NOT coalesce((SELECT sum(ip.gross) FROM irm.payouts ip WHERE ip.return_id = r.id AND ip.kind = 'PAYOUT' AND NOT EXISTS (SELECT 1 FROM irm.payouts ir WHERE ir.reverses_id = ip.id)), 0) >= r.amount - 0.005)::int AS returns`,
      [id],
    )).rows[0];
    const out: string[] = [];
    const s = (n: number) => (n === 1 ? '' : 's');
    if (r.bookings) out.push(`${r.bookings} cabin booking${s(r.bookings)} still open`);
    if (r.deals) out.push(`${r.deals} PRM project${s(r.deals)} still running (not yet closed with commission paid)`);
    if (Number(r.commission_due) > 0) out.push(`Commission of ₹${Number(r.commission_due).toLocaleString('en-IN')} still to be paid`);
    if (r.returns) out.push(`${r.returns} investment return${s(r.returns)} still to be paid to the investors`);
    return out;
  }

  /** Deactivate (partner.activate): only an ACTIVE partner with nothing open; signs them out everywhere. */
  async deactivate(id: string, body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!reason) throw new ApiError('VALIDATION_FAILED', { fields: { reason: 'Write why the account is deactivated' } });
    if (reason.length > 1000) throw new ApiError('VALIDATION_FAILED', { fields: { reason: 'Use at most 1000 characters' } });
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const p = (await client.query('SELECT status FROM partner.growth_partners WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!p) throw new ApiError('NOT_FOUND');
      if (p.status !== 'ACTIVE') throw new ApiError('INVALID_STATE_TRANSITION');
      const open = await this.openWork(client, id);
      if (open.length) throw new ApiError('PARTNER_HAS_OPEN_WORK', { openWork: open }, `Not yet: ${open.join('; ')}.`);
      await client.query(
        `UPDATE partner.growth_partners SET status = 'DEACTIVATED', deactivated_at = now(), deactivated_by = $2, deactivation_reason = $3, updated_at = now()
          WHERE id = $1`, [id, actor.staffId, reason]);
      const signedOut = (await client.query(
        `UPDATE identity.sessions SET revoked_at = now(), revoke_reason = 'ACCOUNT_DEACTIVATED'
          WHERE subject_type = 'GROWTH_PARTNER' AND subject_id = $1 AND revoked_at IS NULL`, [id])).rowCount;
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'PARTNER_DEACTIVATED',
        entityType: 'growth_partner', entityId: id, before: { status: 'ACTIVE' }, after: { status: 'DEACTIVATED' },
        metadata: { reason, sessionsEnded: signedOut }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
      return { status: 'DEACTIVATED' };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  /** Reactivate a deactivated partner (partner.activate). Their GP ID stays the same. */
  async reactivate(id: string, body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 1000) : '';
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const p = (await client.query('SELECT status FROM partner.growth_partners WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!p) throw new ApiError('NOT_FOUND');
      if (p.status !== 'DEACTIVATED') throw new ApiError('INVALID_STATE_TRANSITION');
      await client.query(
        `UPDATE partner.growth_partners SET status = 'ACTIVE', deactivated_at = NULL, deactivated_by = NULL, deactivation_reason = NULL, updated_at = now()
          WHERE id = $1`, [id]);
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'PARTNER_REACTIVATED',
        entityType: 'growth_partner', entityId: id, before: { status: 'DEACTIVATED' }, after: { status: 'ACTIVE' },
        metadata: note ? { note } : {}, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
      return { status: 'ACTIVE' };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async reject(id: string, body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const reason = (await this.pool.query(
      `SELECT code, label FROM master.reference_options WHERE list_key = 'KYC_REJECTION_REASON' AND code = $1 AND is_active`,
      [typeof body.reasonCode === 'string' ? body.reasonCode : ''],
    )).rows[0];
    if (!reason) throw new ApiError('REASON_REQUIRED');
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length > 1000) throw new ApiError('VALIDATION_FAILED', { fields: { note: 'Use at most 1000 characters' } });
    const text = note ? `${reason.label} — ${note}` : reason.label;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const p = (await client.query('SELECT status FROM partner.growth_partners WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!p) throw new ApiError('NOT_FOUND');
      if (p.status !== 'PENDING_ACTIVATION') throw new ApiError('INVALID_STATE_TRANSITION');
      await client.query(
        `UPDATE partner.growth_partners SET status = 'REJECTED', kyc_status = 'REJECTED', rejected_at = now(), rejected_by = $2,
                rejection_reason = $3, updated_at = now() WHERE id = $1`,
        [id, actor.staffId, text],
      );
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'PARTNER_REJECTED',
        entityType: 'growth_partner', entityId: id, before: { status: 'PENDING_ACTIVATION' }, after: { status: 'REJECTED', kycStatus: 'REJECTED' },
        metadata: { reasonCode: reason.code, reason: text }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
      return { status: 'REJECTED', kycStatus: 'REJECTED', rejectionReason: text };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
}

/** A DATE column as YYYY-MM-DD (node-postgres returns it as a local-midnight Date). */
/** The GP ID number an Admin typed at activation: null when left empty; a whole number from 1 to 999999 otherwise. */
export function parseGpNumber(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > 999999) {
    throw new ApiError('VALIDATION_FAILED', { fields: { gpNumber: 'Use a whole number from 1 to 999999' } });
  }
  return n;
}

function isoDate(d: Date | string): string {
  if (typeof d === 'string') return d.slice(0, 10);
  const z = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}
