import { Inject, Injectable, Logger } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { CLOCK, Clock } from '../availability/clock';
import { PG_POOL } from '../database/database.module';
import { EXPIRES_AT_SLOT_START } from '../bookings/booking-rules';
import { lockBookingRow, restoreOriginalIfReschedule } from '../workflow/workflow-common';
import { LIVE_STAGE_PAYMENT, movedStageDates } from '../irm/irm-book';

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

  /**
   * prm-reminders (GP PRM): (1) a go-ahead not confirmed by the partner gets a reminder on each day set in PRM settings
   * (prm_go_ahead_reminder_days, 7 and 14 by default); nothing is withdrawn automatically. (2) A committed payment stage
   * still unpaid after its end date is marked Overdue and the Accounts team is told once. Safe to repeat.
   */
  async prmReminders(): Promise<{ goAhead: number; overdue: number }> {
    const now = this.clock.now();
    const days = (await this.pool.query(`SELECT value FROM platform.system_settings WHERE key = 'prm_go_ahead_reminder_days'`)).rows[0]?.value;
    const steps: number[] = Array.isArray(days) ? days.map(Number).filter((n) => n > 0).sort((a, b) => a - b) : [];
    let goAhead = 0;
    if (steps.length) {
      const { rows } = await this.pool.query<{ id: string; go_ahead_at: Date; go_ahead_reminders: number }>(
        `SELECT id, go_ahead_at, go_ahead_reminders FROM prm.deals WHERE status = 'GO_AHEAD_SENT' AND go_ahead_at IS NOT NULL AND go_ahead_reminders < $1`,
        [steps.length],
      );
      for (const d of rows) {
        const waited = Math.floor((now.getTime() - d.go_ahead_at.getTime()) / 86_400_000);
        const due = steps.filter((n) => waited >= n).length; // reminders that should have gone by now
        if (due <= d.go_ahead_reminders) continue;
        await this.inTx(async (c) => {
          const upd = await c.query(
            `UPDATE prm.deals SET go_ahead_reminders = $2 WHERE id = $1 AND status = 'GO_AHEAD_SENT' AND go_ahead_reminders = $3 RETURNING id`,
            [d.id, due, d.go_ahead_reminders],
          );
          if (!upd.rowCount) return;
          await this.audit.record({
            category: 'BUSINESS', actorType: 'SYSTEM_JOB', action: 'PRM_GO_AHEAD_REMINDER', entityType: 'prm_deal', entityId: d.id,
            after: { reminder: due, daysWaiting: waited },
            metadata: { notice: `SGK sent the go-ahead ${waited} days ago and is waiting for your confirmation. Open the project and tap Confirm.` },
          }, c);
          goAhead++;
        });
      }
    }
    const today = new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const late = (await this.pool.query<{ deal_id: string; stage_no: number; end_date: string; amount: string }>(
      `SELECT s.deal_id, s.stage_no, s.end_date::text AS end_date, s.amount FROM prm.investment_stages s JOIN prm.deals d ON d.id = s.deal_id
        WHERE s.committed AND s.overdue_notified_at IS NULL AND s.end_date < $1::date
          AND d.status IN ('GO_AHEAD_SENT', 'PARTNER_CONFIRMED', 'ADVANCE_DONE', 'AGREEMENT_DONE', 'CLOSED', 'COMMISSION_PAID')
          -- not yet fully received (investors may pay their parts in more than one go; IRM, 0063)
          AND coalesce((SELECT sum(m.amount) FROM prm.money_events m WHERE m.deal_id = s.deal_id AND m.stage_no = s.stage_no AND ${LIVE_STAGE_PAYMENT}), 0) < s.amount - 0.005`,
      [today],
    )).rows;
    let overdue = 0;
    // Admin may have moved the dates for the investors who still owe (IRM): then it is not late yet.
    const moved = await movedStageDates(this.pool, [...new Set(late.map((s) => s.deal_id))], today);
    for (const s of late) {
      const end = moved.get(s.deal_id)?.get(s.stage_no)?.endDate ?? s.end_date;
      if (end >= today) continue;
      await this.inTx(async (c) => {
        const upd = await c.query(
          'UPDATE prm.investment_stages SET overdue_notified_at = $3 WHERE deal_id = $1 AND stage_no = $2 AND overdue_notified_at IS NULL RETURNING deal_id',
          [s.deal_id, s.stage_no, now],
        );
        if (!upd.rowCount) return;
        await this.audit.record({
          category: 'BUSINESS', actorType: 'SYSTEM_JOB', action: 'PRM_STAGE_OVERDUE', entityType: 'prm_deal', entityId: s.deal_id,
          after: { stageNo: s.stage_no, endDate: end, amount: Number(s.amount) },
          metadata: { notice: `Stage ${s.stage_no} payment (₹${Number(s.amount).toLocaleString('en-IN')}) was due by ${end} and is not marked received.` },
        }, c);
        overdue++;
      });
    }
    if (goAhead || overdue) this.logger.log(`PRM reminders: ${goAhead} go-ahead, ${overdue} overdue stage(s)`);
    return { goAhead, overdue };
  }

  private async inTx(fn: (c: import('pg').PoolClient) => Promise<void>): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await fn(client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
}
