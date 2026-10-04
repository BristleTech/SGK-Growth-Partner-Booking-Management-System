import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta } from '../auth/auth-context';
import { CLOCK, Clock } from '../availability/clock';
import { CELL_LOCK_SQL, partnerDayLockKey, partnerDayTakenInTx } from '../bookings/booking-rules';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { lockBooking, releaseAll, restoreOriginalIfReschedule } from './workflow-common';

/** The partner's answer to a suggested GP cabin slot (PRD §20; T7 accept, T8 decline; C13, C48, C49, C50). */
@Injectable()
export class AlternativeService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, @Inject(CLOCK) private readonly clock: Clock, private readonly audit: AuditService) {}

  private async bookingIdFor(partnerId: string, reference: string): Promise<string> {
    const r = (await this.pool.query(
      `SELECT b.id FROM booking.booking_references r JOIN booking.bookings b ON b.id = r.booking_id WHERE r.reference_id = $1 AND b.growth_partner_id = $2`,
      [reference, partnerId])).rows[0];
    if (!r) throw new ApiError('NOT_FOUND');
    return r.id;
  }

  /** Locks the booking and its open suggestion; refuses if expired (checked here too, not only by the job). */
  private async lockOpen(client: import('pg').PoolClient, id: string) {
    const b = await lockBooking(client, id);
    if (b.status === 'EXPIRED' && b.leadership_decision === 'NEW_SLOT_SUGGESTED') throw new ApiError('ALTERNATIVE_HOLD_EXPIRED');
    if (b.status !== 'NEW_SLOT_SUGGESTED') throw new ApiError('INVALID_STATE_TRANSITION');
    const d = (await client.query(
      `SELECT * FROM booking.booking_decisions WHERE booking_id = $1 AND decision = 'NEW_SLOT_SUGGESTED' AND partner_response IS NULL ORDER BY decision_at DESC LIMIT 1 FOR UPDATE`,
      [id])).rows[0];
    if (!d) throw new ApiError('INVALID_STATE_TRANSITION');
    if (d.alternative_hold_expires_at <= this.clock.now()) throw new ApiError('ALTERNATIVE_HOLD_EXPIRED');
    const alt = (await client.query(
      `SELECT r.id, r.booking_date::text AS date, r.cabin_id, r.slot_id, c.code AS cabin_code, c.capacity_total, c.has_presentation_screen, s.code AS slot_code
         FROM booking.booking_resources r JOIN master.cabins c ON c.id = r.cabin_id JOIN master.slots s ON s.id = r.slot_id
        WHERE r.booking_id = $1 AND r.active AND r.resource_type = 'ALTERNATIVE'`, [id])).rows[0];
    if (!alt) throw new ApiError('INVALID_STATE_TRANSITION');
    return { b, d, alt };
  }

  async accept(partnerId: string, reference: string, meta: RequestMeta) {
    const id = await this.bookingIdFor(partnerId, reference);
    const client = await this.pool.connect();
    let newReference: string = reference;
    let previousReference: string | null = null;
    try {
      await client.query('BEGIN');
      const { b, d, alt } = await this.lockOpen(client, id);
      await client.query(CELL_LOCK_SQL, [`${alt.date}|${alt.cabin_code}|${alt.slot_code}`]);
      await client.query(CELL_LOCK_SQL, [partnerDayLockKey(partnerId, alt.date)]);
      // Checked again at acceptance (C48, P6-5), plus head-count (C25/C28) and the Surya-only rule (C50).
      if (await partnerDayTakenInTx(client, partnerId, alt.date, id)) throw new ApiError('ONE_BOOKING_PER_DAY');
      if (1 + b.guest_count > alt.capacity_total) throw new ApiError('CABIN_CAPACITY_EXCEEDED', { maxGuests: alt.capacity_total - 1 });
      const screen = (await client.query(
        `SELECT 1 FROM booking.booking_special_requirements r JOIN master.reference_options o ON o.list_key = 'SPECIAL_REQUIREMENT' AND o.code = r.requirement_code
          WHERE r.booking_id = $1 AND o.requires_presentation_screen LIMIT 1`, [id])).rows[0];
      if (screen && !alt.has_presentation_screen) throw new ApiError('SPECIAL_REQUIREMENT_NOT_AVAILABLE_IN_CABIN');
      const now = this.clock.now();

      // The booking's own reservation (PRIMARY, or RESCHEDULE_TARGET for a reschedule) is released and the suggested
      // cell takes over that same role.
      const main = (await client.query(
        `UPDATE booking.booking_resources SET active = false, released_at = $2, release_reason = 'ALTERNATIVE_ACCEPTED'
          WHERE booking_id = $1 AND active AND resource_type IN ('PRIMARY', 'RESCHEDULE_TARGET') RETURNING resource_type`, [id, now])).rows[0];
      await client.query(`UPDATE booking.booking_resources SET resource_type = $2::booking.resource_type WHERE id = $1`, [alt.id, main?.resource_type ?? 'PRIMARY']);

      // C49: a suggested slot in another calendar year gets a new reference; the old one stays in the history.
      const newYear = Number(alt.date.slice(0, 4));
      let number = String(b.booking_number);
      if (newYear !== b.reference_year) {
        number = String((await client.query(`SELECT nextval('booking.booking_number_seq') AS n`)).rows[0].n);
        newReference = `SGK-GP-${newYear}-${number.padStart(6, '0')}`;
        previousReference = b.reference_id;
        await client.query(`UPDATE booking.booking_references SET is_current = false, superseded_at = $2, superseded_reason = 'ALTERNATIVE_ACCEPTED_NEW_YEAR' WHERE reference_id = $1`, [b.reference_id, now]);
        await client.query(`INSERT INTO booking.booking_references (reference_id, booking_id, booking_number, reference_year) VALUES ($1, $2, $3, $4)`, [newReference, id, number, newYear]);
        await client.query(`UPDATE booking.booking_references SET superseded_by = $2 WHERE reference_id = $1`, [b.reference_id, newReference]);
      }
      // The accepted suggestion is the leader's approval of the new slot (V0.5: decision becomes Approved).
      await client.query(
        `UPDATE booking.bookings SET booking_date = $2, cabin_id = $3, slot_id = $4, booking_number = $5, reference_id = $6, reference_year = $7,
                status = 'AWAITING_CONFIRMATION', leadership_decision = 'APPROVED', version = version + 1, updated_at = now() WHERE id = $1`,
        [id, alt.date, alt.cabin_id, alt.slot_id, number, newReference, newYear]);
      await client.query(`UPDATE booking.booking_decisions SET partner_response = 'ACCEPTED', partner_responded_at = $2 WHERE id = $1`, [d.id, now]);
      await this.audit.record({
        category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'ALTERNATIVE_SLOT_ACCEPTED', entityType: 'booking', entityId: id,
        before: { status: 'NEW_SLOT_SUGGESTED', date: b.date_text, cabinCode: b.cabin_code, slotCode: b.slot_code, referenceId: b.reference_id },
        after: { status: 'AWAITING_CONFIRMATION', date: alt.date, cabinCode: alt.cabin_code, slotCode: alt.slot_code, referenceId: newReference },
        metadata: { referenceId: newReference, previousReferenceId: previousReference }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return { status: 'AWAITING_CONFIRMATION', referenceId: newReference, previousReferenceId: previousReference };
  }

  async decline(partnerId: string, reference: string, meta: RequestMeta) {
    const id = await this.bookingIdFor(partnerId, reference);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { b, d } = await this.lockOpen(client, id);
      const now = this.clock.now();
      await client.query(`UPDATE booking.bookings SET status = 'DECLINED', declined_at = $2, version = version + 1, updated_at = now() WHERE id = $1`, [id, now]);
      await releaseAll(client, id, 'DECLINED', now);
      await restoreOriginalIfReschedule(client, id, this.audit, 'DECLINED');
      await client.query(`UPDATE booking.booking_decisions SET partner_response = 'DECLINED', partner_responded_at = $2 WHERE id = $1`, [d.id, now]);
      await this.audit.record({
        category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'ALTERNATIVE_SLOT_DECLINED', entityType: 'booking', entityId: id,
        before: { status: 'NEW_SLOT_SUGGESTED' }, after: { status: 'DECLINED' }, metadata: { referenceId: b.reference_id },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return { status: 'DECLINED' };
  }
}
