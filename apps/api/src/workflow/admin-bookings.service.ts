import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { CLOCK, Clock } from '../availability/clock';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { bookingHistory, bookingView } from './booking-view';
import { evaluateChecks } from './confirmation-checks';
import { lockBooking, optionalNote, rejectionText, releaseAll } from './workflow-common';

/** V0.5 Admin tabs for the Booking Requests list (P6-1: list, detail, send, confirm, reject only). */
export const ADMIN_TABS: Record<string, string[]> = {
  review: ['UNDER_REVIEW'],
  leadership: ['AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED'],
  confirm: ['AWAITING_CONFIRMATION'],
  confirmed: ['CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'NO_SHOW'],
  closed: ['REJECTED', 'CANCELLED', 'DECLINED', 'EXPIRED', 'RESCHEDULED'],
};

@Injectable()
export class AdminBookingsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, @Inject(CLOCK) private readonly clock: Clock, private readonly audit: AuditService) {}

  private meta(actor: StaffContext, meta: RequestMeta) {
    return { category: 'BUSINESS' as const, actorType: 'STAFF' as const, actorId: actor.staffId, actorRole: actor.role, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
  }

  async list(q: Record<string, unknown>) {
    const tab = typeof q.tab === 'string' && ADMIN_TABS[q.tab] ? q.tab : 'review';
    const args: unknown[] = [ADMIN_TABS[tab]];
    let search = '';
    if (typeof q.q === 'string' && q.q.trim()) {
      args.push(`%${q.q.trim()}%`);
      search = `AND (b.reference_id ILIKE $2 OR p.full_name ILIKE $2 OR p.gp_id ILIKE $2 OR p.mobile_e164 LIKE $2
                OR EXISTS (SELECT 1 FROM booking.booking_guests g JOIN guest.guests x ON x.id = g.guest_id WHERE g.booking_id = b.id AND (g.name_as_entered ILIKE $2 OR x.mobile_e164 LIKE $2)))`;
    }
    const { rows } = await this.pool.query(
      `SELECT b.id, b.reference_id, b.status, b.booking_date::text AS date, c.name AS cabin, s.code AS slot_code, to_char(s.start_time, 'HH24:MI') AS start,
              to_char(s.end_time, 'HH24:MI') AS "end", p.full_name AS partner, b.requested_decision_maker AS dm, b.guest_count, b.submitted_at
         FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id JOIN partner.growth_partners p ON p.id = b.growth_partner_id
        WHERE b.status = ANY($1::booking.booking_status[]) ${search}
        ORDER BY b.booking_date, s.start_time LIMIT 200`, args);
    const counts = (await this.pool.query(`SELECT status, count(*)::int AS n FROM booking.bookings GROUP BY status`)).rows;
    return {
      tab,
      items: rows.map((r) => ({
        id: r.id, referenceId: r.reference_id, status: r.status, date: r.date, cabin: r.cabin, slot: { code: r.slot_code, start: r.start, end: r.end },
        partnerName: r.partner, decisionMaker: r.dm, guestCount: r.guest_count, submittedAt: r.submitted_at.toISOString(),
      })),
      tabCounts: Object.fromEntries(Object.entries(ADMIN_TABS).map(([k, st]) => [k, counts.filter((c) => st.includes(c.status)).reduce((n, c) => n + c.n, 0)])),
    };
  }

  async detail(id: string) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    return { ...(await bookingView(this.pool, id, 'ADMIN')), history: await bookingHistory(this.pool, id) };
  }

  /** T2: send to the leader the partner chose. There is no approver field (C30). */
  async route(id: string, body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const note = optionalNote(body);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const b = await lockBooking(client, id);
      if (b.requested_decision_maker === 'NONE') throw new ApiError('NOT_APPLICABLE_FOR_NONE');
      if (b.status !== 'UNDER_REVIEW') throw new ApiError('INVALID_STATE_TRANSITION');
      const now = this.clock.now();
      await client.query(
        `UPDATE booking.bookings SET status = 'AWAITING_LEADERSHIP', routed_at = $2, routed_by = $3, routing_note = $4, version = version + 1, updated_at = now() WHERE id = $1`,
        [id, now, actor.staffId, note]);
      await this.audit.record({ ...this.meta(actor, meta), action: 'BOOKING_ROUTED', entityType: 'booking', entityId: id,
        before: { status: 'UNDER_REVIEW' }, after: { status: 'AWAITING_LEADERSHIP' }, metadata: { referenceId: b.reference_id, to: b.requested_decision_maker, note } }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return this.detail(id);
  }

  async confirmationCheck(id: string) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      const b = await lockBookingNoWait(client, id);
      return { checks: await evaluateChecks(client, b, this.clock.now()) };
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  /** T3 (No specific person, from Under review) and T10 (after approval): the 8-point operational confirmation. */
  async confirm(id: string, body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    if (body.verified !== true) throw new ApiError('VALIDATION_FAILED', { fields: { verified: 'Confirm that you have verified these details' } });
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const b = await lockBooking(client, id);
      const direct = b.requested_decision_maker === 'NONE';
      if (b.status === 'UNDER_REVIEW' && !direct) throw new ApiError('LEADERSHIP_APPROVAL_REQUIRED');
      if (!(b.status === 'AWAITING_CONFIRMATION' || (b.status === 'UNDER_REVIEW' && direct))) throw new ApiError('INVALID_STATE_TRANSITION');
      const now = this.clock.now();
      const checks = await evaluateChecks(client, b, now);
      if (checks.some((c) => !c.passed)) throw new ApiError('CONFIRMATION_CHECK_FAILED', { checks });
      await client.query(
        `UPDATE booking.bookings SET status = 'CONFIRMED', confirmed_at = $2, confirmed_by = $3, confirmation_checklist = $4, version = version + 1, updated_at = now() WHERE id = $1`,
        [id, now, actor.staffId, JSON.stringify({ checks, verifiedBy: actor.staffId, at: now.toISOString() })]);
      await this.audit.record({ ...this.meta(actor, meta), action: 'BOOKING_CONFIRMED', entityType: 'booking', entityId: id,
        before: { status: b.status }, after: { status: 'CONFIRMED' }, metadata: { referenceId: b.reference_id, direct, checks: checks.map((c) => c.key) } }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return this.detail(id);
  }

  /** T11: Admin rejects only at Under review or Awaiting confirmation, with a reason (C44, P6-2). */
  async reject(id: string, body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const reason = await rejectionText(client, body);
      const b = await lockBooking(client, id);
      if (!['UNDER_REVIEW', 'AWAITING_CONFIRMATION'].includes(b.status)) throw new ApiError('INVALID_STATE_TRANSITION');
      const now = this.clock.now();
      await client.query(
        `UPDATE booking.bookings SET status = 'REJECTED', rejected_at = $2, rejected_by = $3, rejection_reason = $4, rejection_reason_code = $5,
                rejected_by_role = 'ADMIN', version = version + 1, updated_at = now() WHERE id = $1`,
        [id, now, actor.staffId, reason.text, reason.code]);
      await releaseAll(client, id, 'REJECTED', now);
      await this.audit.record({ ...this.meta(actor, meta), action: 'BOOKING_REJECTED', entityType: 'booking', entityId: id,
        before: { status: b.status }, after: { status: 'REJECTED' }, metadata: { referenceId: b.reference_id, reasonCode: reason.code, reason: reason.text, by: 'ADMIN' } }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return this.detail(id);
  }
}

async function lockBookingNoWait(client: import('pg').PoolClient, id: string) {
  const { rows } = await client.query(
    `SELECT b.*, b.booking_date::text AS date_text, c.code AS cabin_code, c.capacity_total, c.has_presentation_screen,
            s.code AS slot_code, to_char(s.start_time, 'HH24:MI') AS slot_start
       FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id WHERE b.id = $1`, [id]);
  if (!rows[0]) throw new ApiError('NOT_FOUND');
  return rows[0];
}
