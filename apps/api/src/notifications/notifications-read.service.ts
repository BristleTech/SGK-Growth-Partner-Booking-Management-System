import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuthContext } from '../auth/auth-context';
import { CLOCK, Clock } from '../availability/clock';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';

const REGISTRATION_EVENTS = ['GP_REGISTRATION_SUBMITTED', 'GP_REGISTRATION_RESUBMITTED', 'GP_ACTIVATED', 'GP_REJECTED'];

/** In-app inbox (own messages only) and the read-only Admin delivery log (N16, N20, N21). */
@Injectable()
export class NotificationsReadService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, @Inject(CLOCK) private readonly clock: Clock) {}

  private me(a: AuthContext): { type: 'GROWTH_PARTNER' | 'STAFF' | 'INVESTOR'; id: string } {
    if (a.actorType === 'GROWTH_PARTNER') return { type: 'GROWTH_PARTNER', id: a.partnerId };
    if (a.actorType === 'INVESTOR') return { type: 'INVESTOR', id: a.investorId };
    return { type: 'STAFF', id: a.staffId };
  }

  async list(a: AuthContext, q: Record<string, unknown>) {
    const me = this.me(a);
    const pageSize = Math.min(50, Math.max(1, Number(q.pageSize) || 20));
    const page = Math.max(1, Number(q.page) || 1);
    const unreadOnly = q.unread === 'true';
    const where = `recipient_type = $1 AND recipient_id = $2 AND channel = 'IN_APP' AND status = 'SENT'${unreadOnly ? ' AND read_at IS NULL' : ''}`;
    const total = Number((await this.pool.query(`SELECT count(*) FROM platform.notifications WHERE ${where}`, [me.type, me.id])).rows[0].count);
    const { rows } = await this.pool.query(
      `SELECT n.id, n.event_type, n.rendered_title, n.rendered_body, n.sent_at, n.read_at, b.reference_id
         FROM platform.notifications n LEFT JOIN booking.bookings b ON b.id = n.booking_id
        WHERE ${where.replace(/recipient_|channel|status|read_at/g, (m) => `n.${m}`)} ORDER BY n.sent_at DESC, n.id LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, [me.type, me.id]);
    return {
      items: rows.map((r) => ({ id: r.id, event: r.event_type, title: r.rendered_title, body: r.rendered_body, at: r.sent_at.toISOString(), read: !!r.read_at, referenceId: r.reference_id })),
      page, pageSize, total, unreadCount: await this.unread(a),
    };
  }

  async unread(a: AuthContext): Promise<number> {
    const me = this.me(a);
    return Number((await this.pool.query(
      `SELECT count(*) FROM platform.notifications WHERE recipient_type = $1 AND recipient_id = $2 AND channel = 'IN_APP' AND status = 'SENT' AND read_at IS NULL`,
      [me.type, me.id])).rows[0].count);
  }

  /** Marks the recipient's own notification read and returns ONLY a destination path; the destination enforces its own rules. */
  async open(a: AuthContext, id: string): Promise<{ to: string }> {
    const me = this.me(a);
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const n = (await this.pool.query(
      `UPDATE platform.notifications SET read_at = coalesce(read_at, $4)
        WHERE id = $1 AND recipient_type = $2 AND recipient_id = $3 AND channel = 'IN_APP' AND status = 'SENT'
        RETURNING event_type, booking_id, partner_id, prm_deal_id, payload->>'href' AS href`, [id, me.type, me.id, this.clock.now()])).rows[0];
    if (!n) throw new ApiError('NOT_FOUND');
    // IRM notices carry the page they are about; only paths inside the recipient's own panel are followed.
    const own = a.actorType === 'INVESTOR' ? /^\/investor(\/|\?|$)/ : a.actorType === 'STAFF' ? /^\/(admin|staff)\/irm(\/|\?|$)/ : null;
    if (typeof n.href === 'string' && own && own.test(n.href) && !n.href.includes('//')) return { to: n.href };
    if (a.actorType === 'INVESTOR') return { to: n.prm_deal_id ? `/investor/projects/${n.prm_deal_id}` : '/investor' };
    if (n.prm_deal_id) return { to: a.actorType === 'GROWTH_PARTNER' ? `/projects/deal/${n.prm_deal_id}` : `/admin/prm/deals/${n.prm_deal_id}` };
    const registration = REGISTRATION_EVENTS.includes(n.event_type);
    if (a.actorType === 'GROWTH_PARTNER') {
      if (registration || !n.booking_id) return { to: '/account' };
      const ref = (await this.pool.query('SELECT reference_id FROM booking.bookings WHERE id = $1', [n.booking_id])).rows[0]?.reference_id;
      return { to: ref ? `/bookings/${ref}` : '/bookings' };
    }
    if (registration) return { to: n.partner_id ? `/admin/partners/${n.partner_id}` : '/admin/partners' };
    if (['MD', 'CEO', 'BDM'].includes(a.role)) return { to: n.booking_id ? `/leader/requests/${n.booking_id}` : '/leader' };
    return { to: n.booking_id ? `/admin/bookings/${n.booking_id}` : '/admin/bookings' };
  }

  async readAll(a: AuthContext): Promise<{ updated: number }> {
    const me = this.me(a);
    const now = this.clock.now();
    const r = await this.pool.query(
      `UPDATE platform.notifications SET read_at = $3 WHERE recipient_type = $1 AND recipient_id = $2 AND channel = 'IN_APP' AND status = 'SENT' AND read_at IS NULL AND sent_at <= $3`,
      [me.type, me.id, now]);
    return { updated: r.rowCount ?? 0 };
  }

  // ------------------------------------------------------------------ Admin delivery log (audit.view; read-only)
  async log(q: Record<string, unknown>) {
    const args: unknown[] = [];
    const where: string[] = [];
    const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)); };
    if (typeof q.status === 'string' && ['QUEUED', 'SENDING', 'SENT', 'FAILED', 'SKIPPED'].includes(q.status)) add('n.status = ?::platform.notification_status', q.status);
    if (q.status === 'RETRYING') where.push(`n.status = 'QUEUED' AND n.attempts > 0`);
    if (typeof q.event === 'string' && /^[A-Z_]{3,60}$/.test(q.event)) add('n.event_type = ?', q.event);
    if (typeof q.channel === 'string' && ['IN_APP', 'SMS', 'WHATSAPP', 'EMAIL'].includes(q.channel)) add('n.channel = ?::platform.notification_channel', q.channel);
    if (typeof q.q === 'string' && q.q.trim()) add(`(b.reference_id ILIKE ? OR coalesce(gp.full_name, su.full_name) ILIKE $${args.length + 1})`, `%${q.q.trim()}%`);
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const from = `FROM platform.notifications n LEFT JOIN booking.bookings b ON b.id = n.booking_id
      LEFT JOIN partner.growth_partners gp ON n.recipient_type = 'GROWTH_PARTNER' AND gp.id = n.recipient_id
      LEFT JOIN identity.staff_users su ON n.recipient_type = 'STAFF' AND su.id = n.recipient_id`;
    const pageSize = Math.min(100, Math.max(1, Number(q.pageSize) || 25));
    const page = Math.max(1, Number(q.page) || 1);
    const total = Number((await this.pool.query(`SELECT count(*) ${from} ${w}`, args)).rows[0].count);
    const { rows } = await this.pool.query(
      `SELECT n.id, n.created_at, n.event_type, n.channel, n.status, n.skip_reason, n.attempts, n.failure_reason, n.recipient_type,
              coalesce(gp.full_name, su.full_name) AS recipient_name, b.reference_id
         ${from} ${w} ORDER BY n.created_at DESC, n.id LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`, args);
    const counts = (await this.pool.query(
      `SELECT count(*) FILTER (WHERE status = 'SENT') AS sent, count(*) FILTER (WHERE status = 'QUEUED' AND attempts = 0) AS queued,
              count(*) FILTER (WHERE status IN ('QUEUED', 'SENDING') AND attempts > 0) AS retrying, count(*) FILTER (WHERE status = 'FAILED') AS failed,
              count(*) FILTER (WHERE status = 'SKIPPED') AS skipped FROM platform.notifications`)).rows[0];
    return {
      counts: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, Number(v)])),
      items: rows.map((r) => ({ id: r.id, createdAt: r.created_at.toISOString(), event: r.event_type, channel: r.channel, status: r.status, skipReason: r.skip_reason,
        attempts: r.attempts, failureReason: r.failure_reason, recipient: { type: r.recipient_type, name: r.recipient_name }, referenceId: r.reference_id })),
      page, pageSize, total,
    };
  }

  /** Details — never the recipient's mobile number or email address. */
  async logDetail(id: string) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const n = (await this.pool.query(
      `SELECT n.*, coalesce(gp.full_name, su.full_name) AS recipient_name, b.reference_id
         FROM platform.notifications n LEFT JOIN booking.bookings b ON b.id = n.booking_id
         LEFT JOIN partner.growth_partners gp ON n.recipient_type = 'GROWTH_PARTNER' AND gp.id = n.recipient_id
         LEFT JOIN identity.staff_users su ON n.recipient_type = 'STAFF' AND su.id = n.recipient_id WHERE n.id = $1`, [id])).rows[0];
    if (!n) throw new ApiError('NOT_FOUND');
    const attempts = (await this.pool.query(
      `SELECT attempt_no, started_at, finished_at, outcome, error_code, error_message FROM platform.notification_attempts WHERE notification_id = $1 ORDER BY attempt_no`, [id])).rows;
    return {
      id: n.id, event: n.event_type, channel: n.channel, status: n.status, skipReason: n.skip_reason, attempts: n.attempts,
      recipient: { type: n.recipient_type, name: n.recipient_name }, referenceId: n.reference_id,
      createdAt: n.created_at.toISOString(), scheduledAt: n.scheduled_at?.toISOString() ?? null, sentAt: n.sent_at?.toISOString() ?? null,
      failedAt: n.failed_at?.toISOString() ?? null, failureReason: n.failure_reason,
      message: { title: n.rendered_title, subject: n.rendered_subject, body: n.rendered_body },
      attemptHistory: attempts.map((x) => ({ attempt: x.attempt_no, startedAt: x.started_at.toISOString(), finishedAt: x.finished_at?.toISOString() ?? null,
        outcome: x.outcome, errorCode: x.error_code, errorMessage: x.error_message })),
    };
  }

  async templates() {
    const { rows } = await this.pool.query(
      `SELECT id, event_type, audience, channel, locale, title, subject, body, is_active, approved_for_production FROM platform.notification_templates ORDER BY event_type, audience, channel`);
    return rows.map((r) => ({ id: r.id, event: r.event_type, audience: r.audience, channel: r.channel, locale: r.locale, title: r.title, subject: r.subject, body: r.body,
      active: r.is_active, approvedForProduction: r.approved_for_production }));
  }
}
