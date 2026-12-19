import { randomInt } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { OtpDeliveryService, isDeliverableEmail, maskEmail } from '../auth/otp-delivery';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { UUID_RE, hmac, safeEqual } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { SettingsService } from '../settings/settings.service';
import { DealStatus } from './deal-status';
import { addEvent, inTx } from './prm-gpl.service';
import { PRM_PERMISSION } from './prm-permissions';

/** The accepted price can be set, and the landowner can accept it, between the go-ahead and the Advance. */
const PRICE_OPEN: DealStatus[] = ['GO_AHEAD_SENT', 'PARTNER_CONFIRMED'];
/** The partner can still change an investment (and so collect the investors' acceptance). */
const GPI_OPEN: DealStatus[] = ['DRAFT', 'CHANGES_REQUESTED'];
/** Teams a BDM can send a deal to, and the permission that marks each team's members. */
export const TEAMS: Record<string, { label: string; action: string }> = {
  INTERNAL: { label: 'Internal team', action: 'PRM_SENT_TO_INTERNAL' },
  LEGAL: { label: 'Legal', action: 'PRM_SENT_TO_LEGAL' },
  ACCOUNTS: { label: 'Accounts', action: 'PRM_SENT_TO_ACCOUNTS' },
  ADMIN: { label: 'Admin', action: 'PRM_SENT_TO_ADMIN' },
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;

/** Normalises an email typed by the partner; null when it is not one plain address. */
export function cleanEmail(v: unknown): string | null {
  const e = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return isDeliverableEmail(e) ? e : null;
}

/** An investor's part of the investment (amount × share). */
export const investorPart = (amount: number, share: number) => round2((amount * share) / 100);

/**
 * Acceptance by email code (decisions of 18 Dec 2026), until investors get their own dashboard:
 * - The landowner accepts the price SGK entered after the in-person talks (the "accepted price"). The Advance waits for it.
 * - Every investor in a GPI, the partner too if they invest, accepts the amount and their share before the partner submits.
 * The person receives the code by email and gives it to the partner, who types it in. Codes follow the login rules:
 * valid for otp_ttl_seconds, otp_max_attempts tries, a wait between sends; only a keyed hash is stored.
 * Also BDM coordination: a note on a deal, sent to a team, who are notified.
 */
@Injectable()
export class PrmConsentService {
  private readonly logger = new Logger('PrmConsent');
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settings: SettingsService,
    private readonly delivery: OtpDeliveryService,
    private readonly audit: AuditService,
  ) {}

  private hash(id: string, code: string) {
    return hmac(this.config.otpHmacKey, `prm-consent:${id}:${code}`);
  }

  private staffAudit(c: PoolClient, actor: StaffContext, meta: RequestMeta, action: string, dealId: string, extra: Record<string, unknown>) {
    return this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType: 'prm_deal', entityId: dealId,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }

  private partnerAudit(c: PoolClient, partnerId: string, meta: RequestMeta, action: string, dealId: string, extra: Record<string, unknown>) {
    return this.audit.record({
      category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action, entityType: 'prm_deal', entityId: dealId,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }

  /** Creates a code (inside the caller's transaction) after the resend wait. Returns the code to send after commit. */
  private async issue(c: PoolClient, dealId: string, subject: string, email: string, terms: Record<string, unknown>) {
    const s = await this.settings.auth();
    const last = (await c.query(
      `SELECT created_at + ($3 || ' seconds')::interval AS next FROM prm.consent_codes WHERE deal_id = $1 AND subject = $2 ORDER BY created_at DESC LIMIT 1`,
      [dealId, subject, String(s.otpResendCooldownSeconds)],
    )).rows[0];
    if (last && last.next > new Date()) throw new ApiError('OTP_RESEND_COOLDOWN', { resendAfter: new Date(last.next).toISOString() });
    // Only the newest code counts.
    await c.query('UPDATE prm.consent_codes SET consumed_at = now() WHERE deal_id = $1 AND subject = $2 AND consumed_at IS NULL', [dealId, subject]);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const id = (await c.query(
      `INSERT INTO prm.consent_codes (deal_id, subject, email, code_hash, terms, expires_at) VALUES ($1, $2, $3, 'pending', $4, now() + ($5 || ' seconds')::interval) RETURNING id, expires_at`,
      [dealId, subject, email, JSON.stringify(terms), String(s.otpTtlSeconds)],
    )).rows[0];
    await c.query('UPDATE prm.consent_codes SET code_hash = $2 WHERE id = $1', [id.id, this.hash(id.id, code)]);
    return { code, ttl: s.otpTtlSeconds, expiresAt: new Date(id.expires_at).toISOString(), resendAfter: new Date(Date.now() + s.otpResendCooldownSeconds * 1000).toISOString() };
  }

  /** Sends the email after the code is saved. A failed send voids the code. */
  private async deliver(dealId: string, subject: string, email: string, code: string, ttl: number, lines: string[]) {
    try {
      await this.delivery.sendAcceptanceCode(`prm:${dealId}:${subject}`, email, code, lines, ttl);
    } catch (e) {
      this.logger.warn(`Acceptance code not sent for deal ${dealId} (${(e as Error).message})`);
      await this.pool.query('UPDATE prm.consent_codes SET consumed_at = now() WHERE deal_id = $1 AND subject = $2 AND consumed_at IS NULL', [dealId, subject]);
      throw new ApiError('EMAIL_NOT_SENT');
    }
  }

  /** Checks a code against the newest one for this subject; returns that row's terms and email on a match. */
  private async check(c: PoolClient, dealId: string, subject: string, code: unknown) {
    const s = await this.settings.auth();
    const typed = typeof code === 'string' ? code.trim() : '';
    if (!/^\d{6}$/.test(typed)) throw new ApiError('VALIDATION_FAILED', { fields: { code: 'Enter the 6-digit code' } });
    const row = (await c.query(
      `SELECT id, email, terms, attempts, expires_at, consumed_at FROM prm.consent_codes WHERE deal_id = $1 AND subject = $2 ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [dealId, subject],
    )).rows[0];
    if (!row || row.consumed_at) throw new ApiError('OTP_INVALID');
    if (new Date(row.expires_at) < new Date()) throw new ApiError('OTP_EXPIRED');
    if (row.attempts >= s.otpMaxAttempts) throw new ApiError('OTP_ATTEMPTS_EXCEEDED');
    if (!safeEqual(this.hash(row.id, typed), (await c.query('SELECT code_hash FROM prm.consent_codes WHERE id = $1', [row.id])).rows[0].code_hash)) {
      await c.query('UPDATE prm.consent_codes SET attempts = attempts + 1 WHERE id = $1', [row.id]);
      return null;
    }
    await c.query('UPDATE prm.consent_codes SET consumed_at = now() WHERE id = $1', [row.id]);
    return { email: row.email as string, terms: row.terms as Record<string, any> };
  }

  // =====================================================================================================================
  // Accepted price (GPL)
  // =====================================================================================================================
  /** Admin / Sub Admin / Accounts enter the price agreed with the landowner in person. A new price clears the acceptance. */
  async setAcceptedPrice(actor: StaffContext, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!actor.permissions.includes(PRM_PERMISSION.recordPayments) && !actor.permissions.includes(PRM_PERMISSION.finalApprove)) throw new ApiError('FORBIDDEN');
    const price = Number(typeof body.price === 'string' ? body.price.replace(/,/g, '') : body.price);
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
    if (!Number.isFinite(price) || price <= 0 || price > 999_999_999_999) throw new ApiError('VALIDATION_FAILED', { fields: { price: 'Enter the price agreed with the landowner' } });
    if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
    return inTx(this.pool, async (c) => {
      const d = (await c.query(`SELECT d.status, d.deal_type, g.accepted_price, g.price_accepted_at FROM prm.deals d JOIN prm.gpl_details g ON g.deal_id = d.id WHERE d.id = $1 FOR UPDATE OF d`, [dealId])).rows[0];
      if (!d) throw new ApiError('NOT_FOUND');
      if (!PRICE_OPEN.includes(d.status)) throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status }, 'The accepted price is set after the go-ahead and before the Advance.');
      const value = round2(price);
      await c.query(
        `UPDATE prm.gpl_details SET accepted_price = $2, accepted_price_note = $3, accepted_price_by = $4, accepted_price_at = now(), price_accepted_at = NULL, price_accepted_email = NULL WHERE deal_id = $1`,
        [dealId, value, note || null, actor.staffId],
      );
      await c.query('UPDATE prm.consent_codes SET consumed_at = now() WHERE deal_id = $1 AND subject = $2 AND consumed_at IS NULL', [dealId, 'LANDOWNER']);
      const notice = `SGK entered the accepted price: ${inr(value)}. Send the code to the landowner and enter it to confirm.`;
      await addEvent(c, { dealId, event: 'ACCEPTED_PRICE_SET', comment: `Accepted price ${inr(value)}${note ? ` · ${note}` : ''}`, partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      await this.staffAudit(c, actor, meta, 'PRM_ACCEPTED_PRICE_SET', dealId, {
        before: { acceptedPrice: d.accepted_price === null ? null : Number(d.accepted_price), landownerAccepted: !!d.price_accepted_at },
        after: { acceptedPrice: value, note: note || null }, metadata: { notice },
      });
      return { acceptedPrice: value };
    });
  }

  private async ownGpl(c: PoolClient, dealId: string, partnerId: string) {
    if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
    const d = (await c.query(
      `SELECT d.status, d.deal_code, d.title, g.accepted_price, g.price_accepted_at, g.owner_email, g.owner_name FROM prm.deals d JOIN prm.gpl_details g ON g.deal_id = d.id
        WHERE d.id = $1 AND d.growth_partner_id = $2 AND d.deal_type = 'GPL' FOR UPDATE OF d`, [dealId, partnerId],
    )).rows[0];
    if (!d) throw new ApiError('NOT_FOUND');
    if (!PRICE_OPEN.includes(d.status)) throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status });
    if (d.accepted_price === null) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'SGK has not entered the accepted price yet.');
    if (d.price_accepted_at) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'The landowner has already accepted this price.');
    return d;
  }

  /** The partner sends the landowner the code (to the email on the deal, or a corrected one). */
  async sendLandownerCode(partnerId: string, dealId: string, body: Record<string, unknown>) {
    const typed = body.email === undefined || body.email === '' ? undefined : cleanEmail(body.email);
    if (typed === null) throw new ApiError('VALIDATION_FAILED', { fields: { email: "Enter the landowner's email address" } });
    const r = await inTx(this.pool, async (c) => {
      const d = await this.ownGpl(c, dealId, partnerId);
      const email = typed ?? (d.owner_email as string | null);
      if (!email) throw new ApiError('VALIDATION_FAILED', { fields: { email: "Enter the landowner's email address" } });
      if (typed) await c.query('UPDATE prm.gpl_details SET owner_email = $2 WHERE deal_id = $1', [dealId, typed]);
      const price = Number(d.accepted_price);
      const issued = await this.issue(c, dealId, 'LANDOWNER', email, { acceptedPrice: price });
      return { ...issued, email, lines: [`Land: ${d.title}${d.deal_code ? ` (${d.deal_code})` : ''}`, `Owner: ${d.owner_name ?? ''}`, `Price agreed with SGK: ${inr(price)}`] };
    });
    await this.deliver(dealId, 'LANDOWNER', r.email, r.code, r.ttl, r.lines);
    return { sentTo: maskEmail(r.email), expiresAt: r.expiresAt, resendAfter: r.resendAfter };
  }

  /** The partner types the landowner's code. On a match the price is accepted and SGK is told (the Advance can follow). */
  async acceptLandownerCode(partnerId: string, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const r = await inTx(this.pool, async (c) => {
      const d = await this.ownGpl(c, dealId, partnerId);
      const ok = await this.check(c, dealId, 'LANDOWNER', body.code);
      if (!ok) return null;
      if (Number(ok.terms.acceptedPrice) !== Number(d.accepted_price)) throw new ApiError('OTP_EXPIRED'); // price changed since the code was sent
      await c.query('UPDATE prm.gpl_details SET price_accepted_at = now(), price_accepted_email = $2 WHERE deal_id = $1', [dealId, ok.email]);
      const price = Number(d.accepted_price);
      const notice = `The landowner accepted the price of ${inr(price)} (code sent to ${maskEmail(ok.email)}). The Advance can be recorded.`;
      await addEvent(c, { dealId, event: 'PRICE_ACCEPTED', comment: notice, partnerVisible: true, actorType: 'GROWTH_PARTNER', actorId: partnerId });
      await this.partnerAudit(c, partnerId, meta, 'PRM_PRICE_ACCEPTED', dealId, { after: { acceptedPrice: price, email: maskEmail(ok.email) }, metadata: { notice } });
      return { acceptedPrice: price, acceptedAt: new Date().toISOString() };
    });
    if (!r) throw new ApiError('OTP_INVALID'); // the failed try is counted (committed above)
    return r;
  }

  // =====================================================================================================================
  // Investors (GPI)
  // =====================================================================================================================
  private async ownGpi(c: PoolClient, dealId: string, coId: string, partnerId: string) {
    if (!UUID_RE.test(dealId) || !UUID_RE.test(coId)) throw new ApiError('NOT_FOUND');
    const d = (await c.query(
      `SELECT d.status, d.title, g.amount, p.name AS project FROM prm.deals d JOIN prm.gpi_details g ON g.deal_id = d.id JOIN prm.projects p ON p.id = g.project_id
        WHERE d.id = $1 AND d.growth_partner_id = $2 AND d.deal_type = 'GPI' FOR UPDATE OF d`, [dealId, partnerId],
    )).rows[0];
    if (!d) throw new ApiError('NOT_FOUND');
    if (!GPI_OPEN.includes(d.status)) throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status }, 'This investment can no longer be changed.');
    const x = (await c.query('SELECT * FROM prm.co_investors WHERE id = $1 AND deal_id = $2', [coId, dealId])).rows[0];
    if (!x) throw new ApiError('NOT_FOUND');
    return { d, x };
  }

  /** Sends one investor the code, with the project, the total amount, their share and their part. */
  async sendInvestorCode(partnerId: string, dealId: string, coId: string) {
    const r = await inTx(this.pool, async (c) => {
      const { d, x } = await this.ownGpi(c, dealId, coId, partnerId);
      const fields: Record<string, string> = {};
      if (!x.email) fields.email = `Add ${x.full_name}'s email address and save first`;
      if (!d.amount) fields.amount = 'Enter the investment amount first';
      if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
      const amount = Number(d.amount);
      const share = Number(x.share_percent);
      const part = investorPart(amount, share);
      const stages = (await c.query('SELECT stage_no, percent, due_date::text AS due FROM prm.investment_stages WHERE deal_id = $1 AND committed ORDER BY stage_no', [dealId])).rows;
      const issued = await this.issue(c, dealId, coId, x.email, { amount, share, part });
      const lines = [
        `Project: ${d.project}`, `Investment by the Growth Partner's group: ${inr(amount)}`, `Investor: ${x.full_name}`,
        `Your share: ${share}% = ${inr(part)}`,
        ...(stages.length ? [`Payment stages chosen: ${stages.map((s) => `stage ${s.stage_no} (${Number(s.percent)}%, due ${s.due})`).join(', ')}`] : []),
      ];
      return { ...issued, email: x.email as string, lines };
    });
    await this.deliver(dealId, coId, r.email, r.code, r.ttl, r.lines);
    return { sentTo: maskEmail(r.email), expiresAt: r.expiresAt, resendAfter: r.resendAfter };
  }

  /** The partner types an investor's code; on a match that investor has accepted the amount and share at that moment. */
  async acceptInvestorCode(partnerId: string, dealId: string, coId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const r = await inTx(this.pool, async (c) => {
      const { d, x } = await this.ownGpi(c, dealId, coId, partnerId);
      const ok = await this.check(c, dealId, coId, body.code);
      if (!ok) return null;
      const amount = Number(d.amount ?? 0);
      const share = Number(x.share_percent);
      // The amount, share or email changed after the code was sent: it no longer matches what they read.
      if (Number(ok.terms.amount) !== amount || Number(ok.terms.share) !== share || ok.email !== x.email) throw new ApiError('OTP_EXPIRED');
      const part = investorPart(amount, share);
      await c.query('UPDATE prm.co_investors SET accepted_at = now(), accepted_amount = $2, accepted_share = $3, accepted_email = $4 WHERE id = $1', [coId, part, share, ok.email]);
      await this.partnerAudit(c, partnerId, meta, 'PRM_INVESTOR_ACCEPTED', dealId, { after: { coInvestorId: coId, name: x.full_name, share, part, email: maskEmail(ok.email) } });
      return { coInvestorId: coId, acceptedAt: new Date().toISOString(), part };
    });
    if (!r) throw new ApiError('OTP_INVALID');
    return r;
  }

  // =====================================================================================================================
  // BDM coordination
  // =====================================================================================================================
  /** A note on a deal, optionally sent to a team (who are notified). Staff only; the partner never sees it. */
  async coordinate(actor: StaffContext, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const team = body.team === undefined || body.team === '' || body.team === null ? null : String(body.team);
    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 1500) : '';
    const fields: Record<string, string> = {};
    if (team && !TEAMS[team]) fields.team = 'Choose Internal team, Legal, Accounts or Admin';
    if (!message) fields.message = 'Write the note';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
    return inTx(this.pool, async (c) => {
      const d = (await c.query('SELECT status FROM prm.deals WHERE id = $1 AND status <> $2', [dealId, 'DRAFT'])).rows[0];
      if (!d) throw new ApiError('NOT_FOUND');
      const who = team ? TEAMS[team].label : null;
      await addEvent(c, { dealId, event: team ? 'SENT_TO_TEAM' : 'STAFF_NOTE', comment: who ? `To ${who}: ${message}` : message, partnerVisible: false, actorType: 'STAFF', actorId: actor.staffId });
      await this.staffAudit(c, actor, meta, team ? TEAMS[team].action : 'PRM_STAFF_NOTE', dealId, {
        after: { team, message }, metadata: { notice: `${actor.role === 'BDM' ? 'BDM' : 'SGK'} asks ${who ?? 'the team'} to look at this deal: ${message}` },
      });
      return { ok: true };
    });
  }
}

/** Clears an investor's acceptance when their share, email or part of the amount no longer matches what they accepted. */
export async function clearStaleAcceptance(c: PoolClient, dealId: string): Promise<void> {
  await c.query(
    `UPDATE prm.co_investors x SET accepted_at = NULL, accepted_amount = NULL, accepted_share = NULL, accepted_email = NULL
       FROM prm.gpi_details g
      WHERE g.deal_id = x.deal_id AND x.deal_id = $1 AND x.accepted_at IS NOT NULL
        AND (x.accepted_share <> x.share_percent OR x.accepted_email IS DISTINCT FROM x.email
             OR x.accepted_amount <> round(coalesce(g.amount, 0) * x.share_percent / 100, 2))`, [dealId]);
}
