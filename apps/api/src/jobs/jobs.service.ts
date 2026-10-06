import { Inject, Injectable, Logger } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { CLOCK, Clock } from '../availability/clock';
import { PG_POOL } from '../database/database.module';
import { EXPIRES_AT_SLOT_START } from '../bookings/booking-rules';
import { lockBookingRow, restoreOriginalIfReschedule } from '../workflow/workflow-common';

/**
 * Background jobs (TS §30, Schema V1.2 §26). Safe to run repeatedly: each run only touches rows that still
 * need it, so a missed or duplicated run never causes harm. Run by the BullMQ worker (P5-13 = A).
 */
@Injectable()
export class JobsService {
  private readonly logger = new Logger('Jobs');

  constructor(@Inject(PG_POOL) private readonly pool: Pool, @Inject(CLOCK) private readonly clock: Clock, private readonly audit: AuditService) {}

  /** review-hold-expiry: releases 5-minute holds whose time has passed (PRD §13). */
  async expireReviewHolds(): Promise<number> {
    const now = this.clock.now();
    const { rowCount } = await this.pool.query(
      `UPDATE booking.booking_resources SET active = false, released_at = $1, release_reason = 'HOLD_EXPIRED'
        WHERE active AND resource_type = 'REVIEW_HOLD' AND hold_expires_at <= $1`,
      [now],
    );
    if (rowCount) this.logger.log(`released ${rowCount} expired review hold(s)`);
    return rowCount ?? 0;
  }

  /** pending-booking-expiry: a request still pending when its slot starts becomes EXPIRED and its cell is released (PRD §22, P5-9). */
  async expirePendingBookings(): Promise<number> {
    const now = this.clock.now();
    const { rows } = await this.pool.query<{ id: string; reference_id: string; status: string }>(
      `SELECT b.id, b.reference_id, b.status FROM booking.bookings b JOIN master.slots s ON s.id = b.slot_id
        WHERE b.status = ANY($2::booking.booking_status[]) AND ((b.booking_date + s.start_time) AT TIME ZONE 'Asia/Kolkata') <= $1`,
      [now, EXPIRES_AT_SLOT_START],
    );
    let n = 0;
    for (const b of rows) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        await lockBookingRow(client, b.id); // D-07: original before reschedule, one lock order
        const upd = await client.query(
          `UPDATE booking.bookings SET status = 'EXPIRED', expired_at = $2, version = version + 1, updated_at = now() WHERE id = $1 AND status = $3 RETURNING id`,
          [b.id, now, b.status],
        );
        if (upd.rows[0]) {
          await client.query(
            `UPDATE booking.booking_resources SET active = false, released_at = $2, release_reason = 'EXPIRED' WHERE booking_id = $1 AND active`,
            [b.id, now],
          );
          await restoreOriginalIfReschedule(client, b.id, this.audit, 'EXPIRED');
          await this.audit.record({
            category: 'BUSINESS', actorType: 'SYSTEM_JOB', action: 'BOOKING_EXPIRED', entityType: 'booking', entityId: b.id,
            before: { status: b.status }, after: { status: 'EXPIRED' }, metadata: { referenceId: b.reference_id, rule: 'AT_SLOT_START' },
          }, client);
          n++;
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    }
    if (n) this.logger.log(`expired ${n} pending booking request(s)`);
    return n;
  }

  /**
   * alternative-slot-hold-expiry (C06 + C43): a suggested slot not answered by its expiry time (earliest of 24 h,
   * the original slot start and the suggested slot start) → EXPIRED, BOTH slots released, "no response" recorded.
   */
  async expireSuggestedSlots(): Promise<number> {
    const now = this.clock.now();
    const { rows } = await this.pool.query<{ id: string; booking_id: string }>(
      `SELECT d.id, d.booking_id FROM booking.booking_decisions d JOIN booking.bookings b ON b.id = d.booking_id
        WHERE b.status = 'NEW_SLOT_SUGGESTED' AND d.decision = 'NEW_SLOT_SUGGESTED' AND d.partner_response IS NULL AND d.alternative_hold_expires_at <= $1`,
      [now],
    );
    let n = 0;
    for (const r of rows) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const b = await lockBookingRow(client, r.booking_id); // D-07: original before reschedule, one lock order
        if (b?.status === 'NEW_SLOT_SUGGESTED') {
          await client.query(`UPDATE booking.bookings SET status = 'EXPIRED', expired_at = $2, version = version + 1, updated_at = now() WHERE id = $1`, [r.booking_id, now]);
          await client.query(`UPDATE booking.booking_resources SET active = false, released_at = $2, release_reason = 'EXPIRED' WHERE booking_id = $1 AND active`, [r.booking_id, now]);
          await restoreOriginalIfReschedule(client, r.booking_id, this.audit, 'EXPIRED');
          await client.query(`UPDATE booking.booking_decisions SET partner_response = 'NO_RESPONSE', partner_responded_at = $2 WHERE id = $1`, [r.id, now]);
          await this.audit.record({
            category: 'BUSINESS', actorType: 'SYSTEM_JOB', action: 'BOOKING_EXPIRED', entityType: 'booking', entityId: r.booking_id,
            before: { status: 'NEW_SLOT_SUGGESTED' }, after: { status: 'EXPIRED' }, metadata: { referenceId: b.reference_id, rule: 'SUGGESTED_SLOT_NOT_ANSWERED' },
          }, client);
          n++;
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    }
    if (n) this.logger.log(`expired ${n} unanswered suggested slot(s)`);
    return n;
  }
}
