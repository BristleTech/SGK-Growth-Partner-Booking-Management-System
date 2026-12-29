import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { SessionService } from '../auth/session.service';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { FILE_STORAGE, FileStorage } from '../files/file-storage';
import { FileLinkService } from '../files/file-links';
import { UPLOAD_SCANNER, UploadScanner } from '../files/upload-scanner';
import { IrmNotice } from '../notifications/notification.service';
import { checkUpload } from '../partners/uploads';
import { inTx } from '../prm/prm-gpl.service';
import { Upload } from './irm-files.service';
import { IRM_PERMISSION } from './irm-permissions';

export type RequestKind = 'QUESTION' | 'EXIT' | 'TRANSFER' | 'NOMINEE_CLAIM';
export type RequestStatus = 'OPEN' | 'IN_REVIEW' | 'ANSWERED' | 'APPROVED' | 'DECLINED' | 'CLOSED';
export const KIND_LABEL: Record<RequestKind, string> = { QUESTION: 'Question', EXIT: 'Exit', TRANSFER: 'Transfer', NOMINEE_CLAIM: 'Nominee claim' };
export const REQUEST_LABEL: Record<RequestStatus, string> = { OPEN: 'Open', IN_REVIEW: 'In review', ANSWERED: 'Answered', APPROVED: 'Approved', DECLINED: 'Declined', CLOSED: 'Closed' };
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const FILE_MAX = 10 * 1024 * 1024;
const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max + 1) : '');
const mask = (pan: string) => `${pan.slice(0, 2)}XXXXX${pan.slice(-3)}`;

/**
 * IRM Phase 5 — investor requests (PRD FR-REQ-01..03; screens I09, A09, A07).
 *  - QUESTION: the investor asks about a project (or in general); SGK answers in the thread; both see it.
 *  - EXIT / TRANSFER: the investor asks; SGK records the outcome with a reason. Nothing changes in the money rows by
 *    itself: an approved exit or transfer is then carried out by Admin with the PRM and IRM screens.
 *  - NOMINEE_CLAIM: opened by Admin after an investor's death with the death certificate and the nominee's KYC. On
 *    approval each named holding moves to the nominee (an investor account is made for them, matched by PAN) and the
 *    money history stays on the holding.
 * Investors see only their own requests (404 for anything else). Staff need irm.view to read and
 * irm.investor.manage to answer, decide or open a claim.
 */
@Injectable()
export class IrmRequestsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(UPLOAD_SCANNER) private readonly scanner: UploadScanner,
    private readonly links: FileLinkService,
    private readonly audit: AuditService,
    private readonly sessions: SessionService,
  ) {}

  private view(r: Record<string, any>, staff: boolean) {
    return {
      id: r.id, kind: r.kind as RequestKind, kindLabel: KIND_LABEL[r.kind as RequestKind], status: r.status as RequestStatus, statusLabel: REQUEST_LABEL[r.status as RequestStatus],
      subject: r.subject, body: r.body, outcome: r.outcome, dealId: r.deal_id ?? null, projectName: r.project_name ?? null, dealCode: r.deal_code ?? null,
      createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)!, closedAt: iso(r.closed_at), messages: Number(r.messages ?? 0), lastFrom: r.last_from ?? null,
      ...(staff ? {
        investorId: r.investor_id, investorName: r.investor_name, holdingId: r.holding_id,
        openedBy: r.opened_by_type === 'STAFF' ? 'SGK' : 'Investor', closedBy: r.closed_by_name ?? null,
        nominee: r.kind === 'NOMINEE_CLAIM' ? { name: r.nominee_name, panMasked: r.nominee_pan ? mask(r.nominee_pan) : null, mobile: r.nominee_mobile_e164, email: r.nominee_email } : null,
      } : {}),
    };
  }

  private baseSql(where: string) {
    return `SELECT r.*, i.full_name AS investor_name, h.deal_id, d.deal_code, pr.name AS project_name, cl.full_name AS closed_by_name,
                   (SELECT count(*) FROM irm.request_messages m WHERE m.request_id = r.id) AS messages,
                   (SELECT m.author_type FROM irm.request_messages m WHERE m.request_id = r.id ORDER BY m.created_at DESC LIMIT 1) AS last_from
              FROM irm.requests r JOIN irm.investors i ON i.id = r.investor_id
              LEFT JOIN irm.holdings h ON h.id = r.holding_id LEFT JOIN prm.deals d ON d.id = h.deal_id
              LEFT JOIN prm.gpi_details g ON g.deal_id = h.deal_id LEFT JOIN prm.projects pr ON pr.id = g.project_id
              LEFT JOIN identity.staff_users cl ON cl.id = r.closed_by
             WHERE ${where}`;
  }

  private async thread(requestId: string) {
    const rows = (await this.pool.query(
      `SELECT m.id, m.author_type, m.body, m.created_at, s.full_name AS staff_name, i.full_name AS investor_name FROM irm.request_messages m
         LEFT JOIN identity.staff_users s ON m.author_type = 'STAFF' AND s.id = m.author_id LEFT JOIN irm.investors i ON m.author_type = 'INVESTOR' AND i.id = m.author_id
        WHERE m.request_id = $1 ORDER BY m.created_at`, [requestId])).rows;
    return rows.map((m) => ({ id: m.id, from: m.author_type as 'INVESTOR' | 'STAFF', name: m.author_type === 'STAFF' ? 'SGK' : m.investor_name, staffName: m.staff_name ?? null, body: m.body, at: iso(m.created_at)! }));
  }

  // ---------------------------------------------------------------- investor (I09)
  async mine(investorId: string) {
    const rows = (await this.pool.query(`${this.baseSql('r.investor_id = $1')} ORDER BY r.created_at DESC LIMIT 100`, [investorId])).rows;
    return { items: rows.map((r) => this.view(r, false)) };
  }

  async mineOne(investorId: string, id: string) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const r = (await this.pool.query(this.baseSql('r.id = $1 AND r.investor_id = $2'), [id, investorId])).rows[0];
    if (!r) throw new ApiError('NOT_FOUND');
    // The investor's own view: staff names inside SGK are not shown.
    return { ...this.view(r, false), thread: (await this.thread(id)).map(({ staffName: _s, ...m }) => m) };
  }

  async raise(investorId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const kind = body.kind === 'QUESTION' || body.kind === 'EXIT' || body.kind === 'TRANSFER' ? body.kind : null;
    const fields: Record<string, string> = {};
    if (!kind) fields.kind = 'Choose question, exit or transfer';
    const subject = text(body.subject, 150);
    const msg = text(body.body, 2000);
    if (subject.length < 3) fields.subject = 'Write a short subject';
    else if (subject.length > 150) fields.subject = 'Use at most 150 characters';
    if (msg.length < 5) fields.body = 'Write a few words';
    else if (msg.length > 2000) fields.body = 'Use at most 2000 characters';
    let holdingId: string | null = null;
    if (typeof body.dealId === 'string' && body.dealId) {
      if (!UUID_RE.test(body.dealId)) throw new ApiError('NOT_FOUND');
      const h = (await this.pool.query('SELECT id FROM irm.holdings WHERE investor_id = $1 AND deal_id = $2', [investorId, body.dealId])).rows[0];
      if (!h) throw new ApiError('NOT_FOUND');
      holdingId = h.id;
    } else if (kind && kind !== 'QUESTION') fields.dealId = 'Choose the investment';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return inTx(this.pool, async (c) => {
      if (kind !== 'QUESTION' && (await c.query(`SELECT 1 FROM irm.requests WHERE holding_id = $1 AND kind = $2 AND closed_at IS NULL`, [holdingId, kind])).rowCount) {
        throw new ApiError('INVALID_STATE_TRANSITION', {}, `You already have an open ${kind === 'EXIT' ? 'exit' : 'transfer'} request for this investment.`);
      }
      const id = (await c.query(
        `INSERT INTO irm.requests (investor_id, holding_id, kind, subject, body, opened_by_type, opened_by_id) VALUES ($1, $2, $3, $4, $5, 'INVESTOR', $1) RETURNING id`,
        [investorId, holdingId, kind, subject, msg])).rows[0].id;
      const inv = (await c.query('SELECT full_name FROM irm.investors WHERE id = $1', [investorId])).rows[0];
      await this.audit.record({
        category: 'BUSINESS', actorType: 'INVESTOR', actorId: investorId, action: 'IRM_REQUEST_RAISED', entityType: 'irm_request', entityId: id,
        after: { kind, holdingId, subject }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
        metadata: { irmNotice: { headline: `${KIND_LABEL[kind!]} from ${inv.full_name}`, message: subject, staffPerm: IRM_PERMISSION.investorManage, staffHref: `/admin/irm/requests/${id}`, staffEmail: kind !== 'QUESTION' } satisfies IrmNotice },
      }, c);
      return { id };
    });
  }

  async investorMessage(investorId: string, id: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const msg = text(body.body, 2000);
    if (msg.length < 2 || msg.length > 2000) throw new ApiError('VALIDATION_FAILED', { fields: { body: 'Write a message (at most 2000 characters)' } });
    return inTx(this.pool, async (c) => {
      const r = (await c.query('SELECT id, status, kind, subject FROM irm.requests WHERE id = $1 AND investor_id = $2 FOR UPDATE', [id, investorId])).rows[0];
      if (!r) throw new ApiError('NOT_FOUND');
      if (['APPROVED', 'DECLINED', 'CLOSED'].includes(r.status)) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'This request is closed. Start a new one if you need to.');
      await c.query(`INSERT INTO irm.request_messages (request_id, author_type, author_id, body) VALUES ($1, 'INVESTOR', $2, $3)`, [id, investorId, msg]);
      // A reply to an answered question opens it again.
      await c.query(`UPDATE irm.requests SET status = CASE WHEN status = 'ANSWERED' THEN 'OPEN' ELSE status END, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({
        category: 'BUSINESS', actorType: 'INVESTOR', actorId: investorId, action: 'IRM_REQUEST_MESSAGE', entityType: 'irm_request', entityId: id,
        after: { from: 'INVESTOR' }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
        metadata: { irmNotice: { headline: `Reply: ${r.subject}`, message: msg.slice(0, 300), staffPerm: IRM_PERMISSION.investorManage, staffHref: `/admin/irm/requests/${id}` } satisfies IrmNotice },
      }, c);
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- staff (A09, A07)
  async list(q: Record<string, unknown>) {
    const status = typeof q.status === 'string' ? q.status : 'OPEN_ALL';
    const kind = typeof q.kind === 'string' && KIND_LABEL[q.kind as RequestKind] ? q.kind : null;
    const investorId = typeof q.investorId === 'string' && UUID_RE.test(q.investorId) ? q.investorId : null;
    const where = ['true'];
    const args: unknown[] = [];
    if (status === 'OPEN_ALL') where.push('r.closed_at IS NULL');
    else if (REQUEST_LABEL[status as RequestStatus]) { args.push(status); where.push(`r.status = $${args.length}`); }
    if (kind) { args.push(kind); where.push(`r.kind = $${args.length}`); }
    if (investorId) { args.push(investorId); where.push(`r.investor_id = $${args.length}`); }
    const rows = (await this.pool.query(`${this.baseSql(where.join(' AND '))} ORDER BY r.created_at DESC LIMIT 300`, args)).rows;
    const counts = (await this.pool.query(`SELECT kind, count(*) AS n FROM irm.requests WHERE closed_at IS NULL GROUP BY kind`)).rows;
    return { items: rows.map((r) => this.view(r, true)), open: Object.fromEntries(counts.map((c) => [c.kind, Number(c.n)])) };
  }

  async staffOne(id: string) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const r = (await this.pool.query(this.baseSql('r.id = $1'), [id])).rows[0];
    if (!r) throw new ApiError('NOT_FOUND');
    const holdings = (await this.pool.query(
      `SELECT h.id, h.share_percent, h.status, d.deal_code, pr.name AS project_name FROM irm.holdings h JOIN prm.deals d ON d.id = h.deal_id
         JOIN prm.gpi_details g ON g.deal_id = h.deal_id JOIN prm.projects pr ON pr.id = g.project_id WHERE h.investor_id = $1 ORDER BY h.started_at`, [r.investor_id])).rows;
    return {
      ...this.view(r, true), thread: await this.thread(id),
      files: { certificate: !!r.certificate_file_id, kyc: !!r.kyc_file_id },
      holdings: holdings.map((h) => ({ id: h.id, dealCode: h.deal_code, projectName: h.project_name, sharePercent: Number(h.share_percent), status: h.status })),
    };
  }

  private staffAudit(c: PoolClient, actor: StaffContext, meta: RequestMeta, action: string, id: string, extra: Record<string, unknown>) {
    return this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType: 'irm_request', entityId: id,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }

  /** SGK answers in the thread; a question becomes Answered, an exit / transfer stays In review. */
  async answer(actor: StaffContext, id: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const msg = text(body.body, 2000);
    if (msg.length < 2 || msg.length > 2000) throw new ApiError('VALIDATION_FAILED', { fields: { body: 'Write the answer (at most 2000 characters)' } });
    return inTx(this.pool, async (c) => {
      const r = (await c.query('SELECT r.*, h.deal_id FROM irm.requests r LEFT JOIN irm.holdings h ON h.id = r.holding_id WHERE r.id = $1 FOR UPDATE OF r', [id])).rows[0];
      if (!r) throw new ApiError('NOT_FOUND');
      if (r.closed_at) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'This request is closed.');
      await c.query(`INSERT INTO irm.request_messages (request_id, author_type, author_id, body) VALUES ($1, 'STAFF', $2, $3)`, [id, actor.staffId, msg]);
      const status = r.kind === 'QUESTION' ? 'ANSWERED' : 'IN_REVIEW';
      await c.query('UPDATE irm.requests SET status = $2, updated_at = now() WHERE id = $1', [id, status]);
      await this.staffAudit(c, actor, meta, 'IRM_REQUEST_ANSWERED', id, {
        before: { status: r.status }, after: { status },
        metadata: r.kind === 'NOMINEE_CLAIM' ? {} : { irmNotice: { headline: `SGK replied: ${r.subject}`, message: msg, investors: [{ id: r.investor_id, dealId: r.deal_id ?? undefined }], investorPath: `/investor/requests/${id}` } satisfies IrmNotice },
      });
      return { ok: true, status };
    });
  }

  /**
   * Records the outcome with a reason: APPROVE / DECLINE (exit, transfer, nominee claim) or CLOSE (a question).
   * An approved nominee claim moves the holding to the nominee.
   */
  async decide(actor: StaffContext, id: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const decision = body.decision === 'APPROVE' || body.decision === 'DECLINE' || body.decision === 'CLOSE' ? body.decision : null;
    const outcome = text(body.outcome, 500);
    const fields: Record<string, string> = {};
    if (!decision) fields.decision = 'Choose approve, decline or close';
    if (outcome.length < 3) fields.outcome = 'Write the outcome and the reason';
    else if (outcome.length > 500) fields.outcome = 'Use at most 500 characters';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return inTx(this.pool, async (c) => {
      const r = (await c.query('SELECT r.*, h.deal_id FROM irm.requests r LEFT JOIN irm.holdings h ON h.id = r.holding_id WHERE r.id = $1 FOR UPDATE OF r', [id])).rows[0];
      if (!r) throw new ApiError('NOT_FOUND');
      if (r.closed_at) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'This request is already closed.');
      if (r.kind === 'QUESTION' && decision !== 'CLOSE') throw new ApiError('VALIDATION_FAILED', { fields: { decision: 'A question is closed, not approved or declined' } });
      if (r.kind !== 'QUESTION' && decision === 'CLOSE') throw new ApiError('VALIDATION_FAILED', { fields: { decision: 'Approve or decline this request' } });
      const status: RequestStatus = decision === 'APPROVE' ? 'APPROVED' : decision === 'DECLINE' ? 'DECLINED' : 'CLOSED';
      let moved: { toInvestorId: string; created: boolean } | null = null;
      if (r.kind === 'NOMINEE_CLAIM' && status === 'APPROVED') moved = await this.moveToNominee(c, actor, meta, r, outcome);
      await c.query('UPDATE irm.requests SET status = $2, outcome = $3, closed_by = $4, closed_at = now(), updated_at = now() WHERE id = $1', [id, status, outcome, actor.staffId]);
      const what = r.kind === 'EXIT' ? 'exit request' : r.kind === 'TRANSFER' ? 'transfer request' : r.kind === 'QUESTION' ? 'question' : 'claim';
      await this.staffAudit(c, actor, meta, `IRM_REQUEST_${status}`, id, {
        before: { status: r.status }, after: { status, outcome, ...(moved ? { nomineeInvestorId: moved.toInvestorId } : {}) },
        metadata: r.kind === 'NOMINEE_CLAIM' ? {} : { irmNotice: { headline: `Your ${what}: ${REQUEST_LABEL[status].toLowerCase()}`, message: outcome, investors: [{ id: r.investor_id, dealId: r.deal_id ?? undefined }], investorPath: `/investor/requests/${id}` } satisfies IrmNotice },
      });
      return { ok: true, status, ...(moved ? { nomineeInvestorId: moved.toInvestorId, accountCreated: moved.created } : {}) };
    });
  }

  /** The holding moves to the nominee's investor account (made now if new, welcome sent); the late investor's login closes. */
  private async moveToNominee(c: PoolClient, actor: StaffContext, meta: RequestMeta, r: Record<string, any>, reason: string) {
    let nominee = (await c.query('SELECT id, mobile_e164 FROM irm.investors WHERE pan_number = $1', [r.nominee_pan])).rows[0];
    let created = false;
    if (!nominee) {
      if ((await c.query('SELECT 1 FROM irm.investors WHERE mobile_e164 = $1', [r.nominee_mobile_e164])).rowCount) {
        throw new ApiError('VALIDATION_FAILED', { fields: { nomineeMobile: 'This mobile number belongs to another investor. Correct the claim first.' } });
      }
      nominee = (await c.query(`INSERT INTO irm.investors (pan_number, full_name, mobile_e164, email, welcome_sent_at) VALUES ($1, $2, $3, $4, now()) RETURNING id`,
        [r.nominee_pan, r.nominee_name, r.nominee_mobile_e164, String(r.nominee_email).toLowerCase()])).rows[0];
      created = true;
    }
    if (nominee.id === r.investor_id) throw new ApiError('VALIDATION_FAILED', { fields: { nomineePan: 'The nominee cannot be the same person' } });
    await c.query('UPDATE irm.holdings SET investor_id = $2 WHERE id = $1', [r.holding_id, nominee.id]);
    await c.query(
      `INSERT INTO irm.holding_transfers (holding_id, from_investor_id, to_investor_id, request_id, reason, transferred_by) VALUES ($1, $2, $3, $4, $5, $6)`,
      [r.holding_id, r.investor_id, nominee.id, r.id, reason, actor.staffId]);
    const left = Number((await c.query(`SELECT count(*) AS n FROM irm.holdings WHERE investor_id = $1`, [r.investor_id])).rows[0].n);
    if (!left) {
      await c.query(`UPDATE irm.investors SET status = 'DEACTIVATED', updated_at = now() WHERE id = $1`, [r.investor_id]);
      await this.sessions.revokeAllForSubject('INVESTOR', r.investor_id, 'ACCOUNT_INACTIVE', c);
    }
    const base = { category: 'BUSINESS' as const, actorType: 'STAFF' as const, actorId: actor.staffId, actorRole: actor.role, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
    await this.audit.record({ ...base, action: 'IRM_HOLDING_TO_NOMINEE', entityType: 'irm_holding', entityId: r.holding_id, after: { from: r.investor_id, to: nominee.id, requestId: r.id, reason } }, c);
    if (created) await this.audit.record({ ...base, action: 'IRM_WELCOME_SENT', entityType: 'irm_investor', entityId: nominee.id, metadata: { dealId: r.deal_id } }, c);
    else await this.audit.record({ ...base, action: 'IRM_HOLDING_ADDED', entityType: 'irm_investor', entityId: nominee.id, metadata: { dealId: r.deal_id, investorNotice: { headline: 'An investment was added to your account', message: 'SGK moved an investment to you as the nominee. Open Projects to see it.' } } }, c);
    return { toInvestorId: nominee.id as string, created };
  }

  private async storeFile(c: PoolClient, actor: StaffContext, investorId: string, kind: 'DEATH_CERTIFICATE' | 'NOMINEE_KYC', file: Upload, field: string): Promise<string> {
    const checked = await checkUpload(file, ['PDF', 'JPEG', 'PNG'], FILE_MAX, this.scanner, 'PROFILE').catch((e) => {
      if (e instanceof ApiError && (e.code === 'FILE_INVALID' || e.code === 'FILE_TOO_LARGE')) throw new ApiError('VALIDATION_FAILED', { fields: { [field]: 'Use a PDF, JPEG or PNG up to 10 MB' } });
      throw e;
    });
    const id = randomUUID();
    const key = `irm/${investorId}/${id}`;
    await this.storage.put(key, checked.content);
    await c.query(
      `INSERT INTO irm.files (id, investor_id, kind, storage_key, mime_type, original_filename, size_bytes, sha256, uploaded_by_type, uploaded_by_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'STAFF', $9)`,
      [id, investorId, kind, key, checked.mimeType, checked.originalFilename, checked.sizeBytes, checked.sha256, actor.staffId]);
    return id;
  }

  /** A07 "Open nominee claim": Admin attaches the death certificate and the nominee's KYC (one file each). */
  async openNomineeClaim(actor: StaffContext, investorId: string, body: Record<string, unknown>, files: { certificate?: Upload; kyc?: Upload }, meta: RequestMeta) {
    if (!UUID_RE.test(investorId)) throw new ApiError('NOT_FOUND');
    const fields: Record<string, string> = {};
    const holdingId = typeof body.holdingId === 'string' && UUID_RE.test(body.holdingId) ? body.holdingId : null;
    const name = text(body.nomineeName, 120);
    const pan = text(body.nomineePan, 10).toUpperCase();
    const mobileDigits = text(body.nomineeMobile, 16).replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
    const email = text(body.nomineeEmail, 254).toLowerCase();
    const note = text(body.note, 2000);
    if (!holdingId) fields.holdingId = 'Choose the investment';
    if (name.length < 2) fields.nomineeName = 'Enter the nominee’s name';
    if (!PAN_RE.test(pan)) fields.nomineePan = 'Enter a valid PAN';
    if (!/^[6-9]\d{9}$/.test(mobileDigits)) fields.nomineeMobile = 'Enter a valid Indian mobile number';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fields.nomineeEmail = 'Enter a valid email';
    if (!files.certificate) fields.certificate = 'Attach the death certificate';
    if (!files.kyc) fields.kyc = 'Attach the nominee’s KYC (PAN or Aadhaar)';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return inTx(this.pool, async (c) => {
      const h = (await c.query(
        `SELECT h.id, h.deal_id, d.deal_code, i.full_name FROM irm.holdings h JOIN irm.investors i ON i.id = h.investor_id JOIN prm.deals d ON d.id = h.deal_id
          WHERE h.id = $1 AND h.investor_id = $2`, [holdingId, investorId])).rows[0];
      if (!h) throw new ApiError('NOT_FOUND');
      if ((await c.query(`SELECT 1 FROM irm.requests WHERE holding_id = $1 AND kind = 'NOMINEE_CLAIM' AND closed_at IS NULL`, [holdingId])).rowCount) {
        throw new ApiError('INVALID_STATE_TRANSITION', {}, 'A nominee claim for this investment is already open.');
      }
      const cert = await this.storeFile(c, actor, investorId, 'DEATH_CERTIFICATE', files.certificate!, 'certificate');
      const kyc = await this.storeFile(c, actor, investorId, 'NOMINEE_KYC', files.kyc!, 'kyc');
      const id = (await c.query(
        `INSERT INTO irm.requests (investor_id, holding_id, kind, status, subject, body, nominee_name, nominee_pan, nominee_mobile_e164, nominee_email, certificate_file_id, kyc_file_id, opened_by_type, opened_by_id)
         VALUES ($1, $2, 'NOMINEE_CLAIM', 'IN_REVIEW', $3, $4, $5, $6, $7, $8, $9, $10, 'STAFF', $11) RETURNING id`,
        [investorId, holdingId, `Nominee claim: ${h.full_name} (${h.deal_code ?? 'investment'}) to ${name}`, note || 'Death certificate and nominee KYC attached.',
          name, pan, `+91${mobileDigits}`, email, cert, kyc, actor.staffId])).rows[0].id;
      await this.staffAudit(c, actor, meta, 'IRM_NOMINEE_CLAIM_OPENED', id, { after: { investorId, holdingId, nomineeName: name, nomineePan: mask(pan) } });
      return { id };
    });
  }

  /** Staff: a 5-minute link to the certificate or KYC of a claim. */
  async claimFile(id: string, which: string) {
    if (!UUID_RE.test(id) || (which !== 'certificate' && which !== 'kyc')) throw new ApiError('NOT_FOUND');
    const f = (await this.pool.query(
      `SELECT f.storage_key, f.mime_type FROM irm.requests r JOIN irm.files f ON f.id = ${which === 'certificate' ? 'r.certificate_file_id' : 'r.kyc_file_id'} WHERE r.id = $1`, [id])).rows[0];
    if (!f) throw new ApiError('NOT_FOUND');
    return this.links.create(f.storage_key, f.mime_type);
  }
}
