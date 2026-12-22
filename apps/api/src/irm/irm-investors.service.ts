import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { asFieldError } from '../auth/investor-auth.service';
import { OtpChallengeService } from '../auth/otp-challenge.service';
import { SessionService } from '../auth/session.service';
import { UUID_RE } from '../common/crypto';
import { normaliseIndianMobile } from '../common/mobile';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { cleanEmail } from '../prm/prm-consent.service';
import { inTx } from '../prm/prm-gpl.service';
import { IrmBankService } from './irm-bank.service';
import { loadBooks } from './irm-book';
import { RETURN_LABEL, STAGE_LABEL, round2, todayIst } from './irm-status';

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const maskPan = (p: string) => `${p.slice(0, 2)}XXXXX${p.slice(-3)}`;

/** A07 History: the amount, phase and UTR / reference an audit row carries, when it has them (payments and payouts). */
export function historyDetail(after: unknown, before: unknown): { amount: number | null; reference: string | null; stageNo: number | null } {
  const a = (after && typeof after === 'object' ? after : {}) as Record<string, unknown>;
  const b = (before && typeof before === 'object' ? before : {}) as Record<string, unknown>;
  const num = (v: unknown) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const amount = num(a.net) ?? num(a.amount) ?? num(b.net) ?? num(b.amount);
  const ref = a.utr ?? a.reference ?? b.utr ?? b.reference;
  return { amount, reference: typeof ref === 'string' && ref ? ref.slice(0, 40) : null, stageNo: num(a.stageNo) ?? num(b.stageNo) };
}

/** IRM staff: the investor list and Investor 360 (A07), and account actions (irm.investor.manage). */
@Injectable()
export class IrmInvestorsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly audit: AuditService,
    private readonly bank: IrmBankService,
    private readonly otp: OtpChallengeService,
    private readonly sessions: SessionService,
  ) {}

  private staffAudit(actor: StaffContext, meta: RequestMeta, action: string, investorId: string, extra: Record<string, unknown>, c?: Parameters<AuditService['record']>[1]) {
    return this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType: 'irm_investor', entityId: investorId,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }

  async list(q: Record<string, unknown>) {
    const today = todayIst();
    const search = typeof q.q === 'string' ? q.q.trim().toLowerCase() : '';
    const status = typeof q.status === 'string' ? q.status : '';
    const investors = (await this.pool.query(
      `SELECT i.id, i.full_name, i.mobile_e164, i.email, i.pan_number, i.status, i.welcome_sent_at, i.created_at, b.status AS bank_status,
              (SELECT max(s.last_used_at) FROM identity.sessions s WHERE s.subject_type = 'INVESTOR' AND s.subject_id = i.id) AS last_seen
         FROM irm.investors i LEFT JOIN irm.investor_bank b ON b.investor_id = i.id ORDER BY lower(i.full_name)`)).rows;
    const books = await loadBooks(this.pool, {}, today);
    const items = investors.map((i) => {
      const mine = books.filter((b) => b.investorId === i.id);
      const overdue = mine.some((b) => b.stages.some((s) => s.status === 'OVERDUE' || s.status === 'DEFAULTED') || b.returns.some((r) => r.status === 'OVERDUE'));
      return {
        id: i.id, fullName: i.full_name, mobile: i.mobile_e164, email: i.email, panMasked: maskPan(i.pan_number), status: i.status,
        bankStatus: i.bank_status ?? 'NONE', welcomeSentAt: iso(i.welcome_sent_at), lastSeenAt: iso(i.last_seen), createdAt: iso(i.created_at),
        holdings: mine.length, committed: round2(mine.reduce((a, b) => a + b.totals.committed, 0)), paid: round2(mine.reduce((a, b) => a + b.totals.paid, 0)),
        returnsSettled: round2(mine.reduce((a, b) => a + b.totals.returnsSettled, 0)), attention: overdue,
        projects: [...new Set(mine.map((b) => b.projectName))],
      };
    }).filter((x) => (!search || x.fullName.toLowerCase().includes(search) || x.mobile.includes(search) || x.projects.some((p) => p.toLowerCase().includes(search)))
      && (!status || (status === 'ATTENTION' ? x.attention : status === 'BANK_PENDING' ? x.bankStatus === 'PENDING' || x.bankStatus === 'NONE' : x.status === status)));
    return { items, total: items.length };
  }

  /** Investor 360: profile, bank, each holding's phases and returns, payments and payouts, sign-ins, notes. */
  async detail(actor: StaffContext, investorId: string) {
    if (!UUID_RE.test(investorId)) throw new ApiError('NOT_FOUND');
    const i = (await this.pool.query('SELECT * FROM irm.investors WHERE id = $1', [investorId])).rows[0];
    if (!i) throw new ApiError('NOT_FOUND');
    const today = todayIst();
    const [books, bank, verifier, sessions, pendingChange, history, nominees] = await Promise.all([
      loadBooks(this.pool, { investorId }, today),
      this.bank.mine(investorId),
      this.pool.query(`SELECT s.full_name FROM irm.investor_bank b JOIN identity.staff_users s ON s.id = b.verified_by WHERE b.investor_id = $1`, [investorId]),
      this.pool.query(`SELECT created_at, last_used_at, revoked_at, user_agent FROM identity.sessions WHERE subject_type = 'INVESTOR' AND subject_id = $1 ORDER BY created_at DESC LIMIT 5`, [investorId]),
      this.pool.query('SELECT id, new_mobile, new_email, reason, requested_at FROM irm.contact_changes WHERE investor_id = $1 AND applied_at IS NULL ORDER BY requested_at DESC LIMIT 1', [investorId]),
      this.pool.query(`SELECT a.action, a.occurred_at, a.before_state, a.after_state, s.full_name FROM platform.audit_events a LEFT JOIN identity.staff_users s ON s.id = a.actor_id
                        WHERE a.entity_type = 'irm_investor' AND a.entity_id = $1 AND a.category = 'BUSINESS' ORDER BY a.occurred_at DESC LIMIT 30`, [investorId]),
      // Phase 5: the nominee named on each GPI (from the co-investor row in PRM), for the A07 nominee section.
      this.pool.query(`SELECT h.id AS holding_id, d.deal_code, pr.name AS project_name, c.nominee_name, c.nominee_relation, c.nominee_mobile_e164
                         FROM irm.holdings h JOIN prm.deals d ON d.id = h.deal_id JOIN prm.gpi_details g ON g.deal_id = h.deal_id JOIN prm.projects pr ON pr.id = g.project_id
                         LEFT JOIN prm.co_investors c ON c.id = h.co_investor_id
                        WHERE h.investor_id = $1 ORDER BY h.started_at`, [investorId]),
    ]);
    const perms = actor.permissions;
    return {
      investor: {
        id: i.id, fullName: i.full_name, mobile: i.mobile_e164, email: i.email, panMasked: maskPan(i.pan_number), status: i.status, whatsappOptIn: i.whatsapp_opt_in,
        welcomeSentAt: iso(i.welcome_sent_at), createdAt: iso(i.created_at),
      },
      // A07: who checked the account ("Verified by <name>, <date>").
      bank: bank ? { ...bank, verifiedByName: verifier.rows[0]?.full_name ?? null } : null,
      holdings: books.map((b) => ({
        ...b,
        stages: b.stages.map((s) => ({ ...s, statusLabel: STAGE_LABEL[s.status] })),
        returns: b.returns.map((r) => ({ ...r, statusLabel: RETURN_LABEL[r.status] })),
      })),
      totals: {
        committed: round2(books.reduce((a, b) => a + b.totals.committed, 0)), paid: round2(books.reduce((a, b) => a + b.totals.paid, 0)),
        balance: round2(books.reduce((a, b) => a + b.totals.balance, 0)), returnsSettled: round2(books.reduce((a, b) => a + b.totals.returnsSettled, 0)),
        stillToCome: round2(books.reduce((a, b) => a + b.totals.stillToCome, 0)),
      },
      signIns: sessions.rows.map((s) => ({ at: iso(s.created_at), lastUsedAt: iso(s.last_used_at), endedAt: iso(s.revoked_at), device: s.user_agent ? String(s.user_agent).slice(0, 300) : null })),
      pendingContactChange: pendingChange.rows[0] ? { id: pendingChange.rows[0].id, mobile: pendingChange.rows[0].new_mobile, email: pendingChange.rows[0].new_email, reason: pendingChange.rows[0].reason, requestedAt: iso(pendingChange.rows[0].requested_at) } : null,
      nominees: nominees.rows.map((n) => ({
        holdingId: n.holding_id, dealCode: n.deal_code, projectName: n.project_name,
        name: n.nominee_name ?? null, relation: n.nominee_relation ?? null, mobile: n.nominee_mobile_e164 ?? null,
      })),
      activity: history.rows.map((h) => ({ action: h.action, at: iso(h.occurred_at), by: h.full_name ?? null, ...historyDetail(h.after_state, h.before_state) })),
      can: {
        manage: perms.includes('irm.investor.manage'), recordPayment: perms.includes('irm.payment.record'), recordPayout: perms.includes('irm.payout.record'),
        changeDates: perms.includes('irm.dates.change'), verifyBank: perms.includes('irm.bank.verify'),
      },
    };
  }

  /** Sends (or re-sends) the welcome notice (irm.investor.manage). */
  async sendWelcome(actor: StaffContext, investorId: string, meta: RequestMeta) {
    if (!UUID_RE.test(investorId)) throw new ApiError('NOT_FOUND');
    return inTx(this.pool, async (c) => {
      const r = await c.query(`UPDATE irm.investors SET welcome_sent_at = now(), updated_at = now() WHERE id = $1 AND status = 'ACTIVE' RETURNING id`, [investorId]);
      if (!r.rowCount) throw new ApiError('NOT_FOUND');
      await this.staffAudit(actor, meta, 'IRM_WELCOME_SENT', investorId, {}, c);
      return { ok: true };
    });
  }

  /** Deactivate (signs the investor out everywhere) or reactivate, with a reason. Their money records stay. */
  async setStatus(actor: StaffContext, investorId: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(investorId)) throw new ApiError('NOT_FOUND');
    const active = body.active === true;
    const reason = text(body.reason, 300);
    if (!reason) throw new ApiError('VALIDATION_FAILED', { fields: { reason: 'Write the reason' } });
    return inTx(this.pool, async (c) => {
      const i = (await c.query('SELECT status FROM irm.investors WHERE id = $1 FOR UPDATE', [investorId])).rows[0];
      if (!i) throw new ApiError('NOT_FOUND');
      const next = active ? 'ACTIVE' : 'DEACTIVATED';
      if (i.status === next) return { status: next };
      await c.query('UPDATE irm.investors SET status = $2, updated_at = now() WHERE id = $1', [investorId, next]);
      if (!active) await this.sessions.revokeAllForSubject('INVESTOR', investorId, 'ACCOUNT_INACTIVE', c);
      await this.staffAudit(actor, meta, active ? 'IRM_ACCOUNT_REACTIVATED' : 'IRM_ACCOUNT_DEACTIVATED', investorId, { before: { status: i.status }, after: { status: next, reason } }, c);
      return { status: next };
    });
  }

  /**
   * Change an investor's mobile and/or email (FR-ACC-06), step 1: a code goes to the new email (or the current one if only
   * the mobile changes). The investor reads it to SGK, who types it in step 2. Nothing changes until then.
   */
  async requestContactChange(actor: StaffContext, investorId: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(investorId)) throw new ApiError('NOT_FOUND');
    const i = (await this.pool.query('SELECT mobile_e164, email, status FROM irm.investors WHERE id = $1', [investorId])).rows[0];
    if (!i) throw new ApiError('NOT_FOUND');
    const fields: Record<string, string> = {};
    const mobile = body.mobile ? normaliseIndianMobile(body.mobile) : i.mobile_e164;
    if (!mobile) fields.mobile = 'Enter a valid 10-digit mobile';
    const email = body.email ? cleanEmail(body.email) : i.email;
    if (!email) fields.email = 'Enter a valid email address';
    const reason = text(body.reason, 300);
    if (!reason) fields.reason = 'Write why the details change';
    if (mobile === i.mobile_e164 && email === i.email) fields.mobile = 'Nothing has changed';
    if (mobile && mobile !== i.mobile_e164 && (await this.pool.query('SELECT 1 FROM irm.investors WHERE mobile_e164 = $1 AND id <> $2', [mobile, investorId])).rowCount) {
      fields.mobile = 'Another investor already uses this mobile number';
    }
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    const ch = await this.otp.issue(mobile!, 'INVESTOR_STEP_UP', email!, meta, { targetHash: this.otp.targetHashFor(email!) });
    const row = (await this.pool.query(
      'INSERT INTO irm.contact_changes (investor_id, new_mobile, new_email, reason, challenge_id, requested_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [investorId, mobile, email, reason, ch.challengeId, actor.staffId])).rows[0];
    await this.staffAudit(actor, meta, 'IRM_CONTACT_CHANGE_REQUESTED', investorId, { after: { changeId: row.id, mobileChanges: mobile !== i.mobile_e164, emailChanges: email !== i.email, reason } });
    return { changeId: row.id, resendAfter: ch.resendAfter, expiresAt: ch.expiresAt };
  }

  /** Step 2: the code the investor received. The new details apply and the investor is signed out everywhere. */
  async confirmContactChange(actor: StaffContext, investorId: string, changeId: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(investorId) || !UUID_RE.test(changeId)) throw new ApiError('NOT_FOUND');
    const ch = (await this.pool.query('SELECT * FROM irm.contact_changes WHERE id = $1 AND investor_id = $2 AND applied_at IS NULL', [changeId, investorId])).rows[0];
    if (!ch) throw new ApiError('NOT_FOUND');
    await this.otp.check(ch.challenge_id, body.code, 'INVESTOR_STEP_UP', meta, { channel: 'IRM_CONTACT_CHANGE', failedAction: 'STEP_UP_FAILED' }, { targetHash: this.otp.targetHashFor(ch.new_email) }).catch(asFieldError);
    return inTx(this.pool, async (c) => {
      const i = (await c.query('SELECT mobile_e164, email FROM irm.investors WHERE id = $1 FOR UPDATE', [investorId])).rows[0];
      if ((await c.query('SELECT 1 FROM irm.investors WHERE mobile_e164 = $1 AND id <> $2', [ch.new_mobile, investorId])).rowCount) {
        throw new ApiError('VALIDATION_FAILED', { fields: { mobile: 'Another investor already uses this mobile number' } });
      }
      await c.query('UPDATE irm.investors SET mobile_e164 = $2, email = $3, updated_at = now() WHERE id = $1', [investorId, ch.new_mobile, ch.new_email]);
      await c.query('UPDATE irm.contact_changes SET applied_at = now() WHERE id = $1', [changeId]);
      await this.sessions.revokeAllForSubject('INVESTOR', investorId, 'CONTACT_CHANGED', c);
      await this.staffAudit(actor, meta, 'IRM_CONTACT_CHANGED', investorId, {
        before: { mobile: i.mobile_e164, email: i.email }, after: { mobile: ch.new_mobile, email: ch.new_email, reason: ch.reason },
        metadata: { investorNotice: { headline: 'Your contact details changed', message: 'SGK updated your sign-in mobile or email at your request. If you did not ask for this, call the SGK investor desk.' } },
      }, c);
      return { ok: true };
    });
  }
}

