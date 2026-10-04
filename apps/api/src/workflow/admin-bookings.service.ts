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
import { istInstant } from '../availability/business-time';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { issuePass, revokeActivePass } from '../qr/qr-lifecycle';
import { lockBooking, optionalNote, rejectionText, releaseAll, restoreOriginalIfReschedule } from './workflow-common';

/** V0.5 Admin tabs for the Booking Requests list (P6-1: list, detail, send, confirm, reject only). */
export const ADMIN_TABS: Record<string, string[]> = {
  all: ['UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED', 'AWAITING_CONFIRMATION', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'NO_SHOW',
    'REJECTED', 'CANCELLED', 'DECLINED', 'EXPIRED', 'RESCHEDULED'],
  review: ['UNDER_REVIEW'],
  leadership: ['AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED'],
  confirm: ['AWAITING_CONFIRMATION'],
  confirmed: ['CONFIRMED', 'CHECKED_IN'],
  completed: ['COMPLETED'],
  cancelled: ['CANCELLED'],
  rejected: ['REJECTED'],
  expired: ['EXPIRED'],
  noshow: ['NO_SHOW'],
  declined: ['DECLINED'],
  rescheduled: ['RESCHEDULED'],
  // Phase 6 grouping, kept for older links
  closed: ['REJECTED', 'CANCELLED', 'DECLINED', 'EXPIRED', 'RESCHEDULED'],
};

@Injectable()
export class AdminBookingsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private meta(actor: StaffContext, meta: RequestMeta) {
    return { category: 'BUSINESS' as const, actorType: 'STAFF' as const, actorId: actor.staffId, actorRole: actor.role, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
  }

  async list(q: Record<string, unknown>) {
    const tab = typeof q.tab === 'string' && ADMIN_TABS[q.tab] ? q.tab : 'review';
    const createdBy = q.createdBy === 'ADMIN' ? `AND b.created_by_type = 'ADMIN'` : '';
    const args: unknown[] = [ADMIN_TABS[tab]];
    let search = '';
    if (typeof q.q === 'string' && q.q.trim()) {
      args.push(`%${q.q.trim()}%`);
      search = `AND (b.reference_id ILIKE $2 OR p.full_name ILIKE $2 OR p.gp_id ILIKE $2 OR p.mobile_e164 LIKE $2
                OR EXISTS (SELECT 1 FROM booking.booking_guests g JOIN guest.guests x ON x.id = g.guest_id WHERE g.booking_id = b.id AND (g.name_as_entered ILIKE $2 OR x.mobile_e164 LIKE $2)))`;
    }
    const { rows } = await this.pool.query(
      `SELECT b.id, b.reference_id, b.status, b.booking_date::text AS date, c.name AS cabin, s.code AS slot_code, to_char(s.start_time, 'HH24:MI') AS start,
              to_char(s.end_time, 'HH24:MI') AS "end", p.full_name AS partner, b.requested_decision_maker AS dm, b.guest_count, b.submitted_at, b.created_by_type, b.parent_booking_id IS NOT NULL AS is_reschedule
         FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id JOIN partner.growth_partners p ON p.id = b.growth_partner_id
        WHERE b.status = ANY($1::booking.booking_status[]) ${search} ${createdBy}
        ORDER BY b.booking_date, s.start_time LIMIT 200`, args);
    const counts = (await this.pool.query(`SELECT status, count(*)::int AS n FROM booking.bookings GROUP BY status`)).rows;
    return {
      tab,
      items: rows.map((r) => ({
        id: r.id, referenceId: r.reference_id, status: r.status, date: r.date, cabin: r.cabin, slot: { code: r.slot_code, start: r.start, end: r.end },
        partnerName: r.partner, decisionMaker: r.dm, guestCount: r.guest_count, submittedAt: r.submitted_at.toISOString(),
        createdByAdmin: r.created_by_type === 'ADMIN', isReschedule: r.is_reschedule,
      })),
      tabCounts: Object.fromEntries(Object.entries(ADMIN_TABS).filter(([k]) => k !== 'closed').map(([k, st]) => [k, counts.filter((c) => st.includes(c.status)).reduce((n, c) => n + c.n, 0)])),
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
      // A reschedule can be confirmed only while its original is still Confirmed and upcoming (C45 interim a, P7-12).
      let parent: Record<string, any> | null = null;
      if (b.parent_booking_id) {
        await client.query('SELECT id FROM booking.bookings WHERE id = $1 FOR UPDATE', [b.parent_booking_id]);
        parent = (await client.query(
          `SELECT b.id, b.status, b.reference_id, b.booking_date::text AS date_text, to_char(s.start_time, 'HH24:MI') AS start
             FROM booking.bookings b JOIN master.slots s ON s.id = b.slot_id WHERE b.id = $1`, [b.parent_booking_id])).rows[0];
        if (!parent || parent.status !== 'CONFIRMED' || istInstant(parent.date_text, parent.start).getTime() <= now.getTime()) {
          throw new ApiError('RESCHEDULE_ORIGINAL_NOT_CONFIRMED');
        }
      }
      const checks = await evaluateChecks(client, b, now);
      if (checks.some((c) => !c.passed)) throw new ApiError('CONFIRMATION_CHECK_FAILED', { checks });
      await client.query(
        `UPDATE booking.bookings SET status = 'CONFIRMED', confirmed_at = $2, confirmed_by = $3, confirmation_checklist = $4, version = version + 1, updated_at = now() WHERE id = $1`,
        [id, now, actor.staffId, JSON.stringify({ checks, verifiedBy: actor.staffId, at: now.toISOString() })]);
      await this.audit.record({ ...this.meta(actor, meta), action: 'BOOKING_CONFIRMED', entityType: 'booking', entityId: id,
        before: { status: b.status }, after: { status: 'CONFIRMED' }, metadata: { referenceId: b.reference_id, direct, checks: checks.map((c) => c.key) } }, client);
      // Phase 8: a signed QR pass is issued in the same step as the confirmation (TS §25).
      await issuePass(client, id, this.config.qrActiveVersion, { type: 'STAFF', id: actor.staffId, role: actor.role },
        parent ? 'RESCHEDULE_CONFIRMATION' : direct ? 'DIRECT_CONFIRMATION' : 'CONFIRMATION', this.audit, now);
      if (parent) {
        await revokeActivePass(client, parent.id, 'RESCHEDULED', { type: 'STAFF', id: actor.staffId, role: actor.role }, this.audit, now);
        // T18: the new booking becomes the reservation; the original becomes RESCHEDULED and its slot is released.
        await client.query(`UPDATE booking.booking_resources SET resource_type = 'PRIMARY' WHERE booking_id = $1 AND active AND resource_type = 'RESCHEDULE_TARGET'`, [id]);
        await client.query(
          `UPDATE booking.bookings SET status = 'RESCHEDULED', rescheduled_at = $2, rescheduled_to_booking_id = $3, version = version + 1, updated_at = now() WHERE id = $1`,
          [parent.id, now, id]);
        await releaseAll(client, parent.id, 'RESCHEDULE_CONFIRMED', now);
        await this.audit.record({ ...this.meta(actor, meta), action: 'BOOKING_RESCHEDULED', entityType: 'booking', entityId: parent.id,
          before: { status: 'CONFIRMED' }, after: { status: 'RESCHEDULED' }, metadata: { referenceId: parent.reference_id, rescheduledTo: b.reference_id } }, client);
      }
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
      await restoreOriginalIfReschedule(client, id, this.audit, 'REJECTED');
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
