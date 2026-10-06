import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { CLOCK, Clock } from '../availability/clock';
import { OccupiedCell, OccupiedCellsSource, cellKey } from '../availability/occupied-cells';
import { HOLDING_STATUSES, PARTNER_DAY_SQL, loadBookingRules } from './booking-rules';

/**
 * Phase 5 replaces the empty Phase 4 input (P4-1 = A): a cell is occupied by any ACTIVE booking resource —
 * a booking or an unexpired review hold. An expired hold never occupies a cell, even before the job releases it.
 */
@Injectable()
export class BookingResourcesOccupiedCells implements OccupiedCellsSource {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, @Inject(CLOCK) private readonly clock: Clock) {}

  async occupiedOn(date: string): Promise<Map<string, OccupiedCell>> {
    return this.occupiedBetween(date, date);
  }

  /** Phase 12 (D-06): the same query as occupiedOn, for a date range — used by the month calendar. */
  async occupiedBetween(from: string, to: string): Promise<Map<string, OccupiedCell>> {
    const { rows } = await this.pool.query(
      `SELECT r.id AS resource_id, r.resource_type, r.booking_date::text AS date, c.code AS cabin, s.code AS slot, r.booking_id, b.reference_id, b.status,
              coalesce(b.growth_partner_id, r.hold_owner_gp_id) AS partner_id, p.full_name AS partner_name, r.hold_expires_at
         FROM booking.booking_resources r
         JOIN master.cabins c ON c.id = r.cabin_id
         JOIN master.slots s ON s.id = r.slot_id
         LEFT JOIN booking.bookings b ON b.id = r.booking_id
         LEFT JOIN partner.growth_partners p ON p.id = coalesce(b.growth_partner_id, r.hold_owner_gp_id)
        WHERE r.booking_date BETWEEN $1 AND $3 AND r.active AND (r.hold_expires_at IS NULL OR r.hold_expires_at > $2)`,
      [from, this.clock.now(), to],
    );
    return new Map(
      rows.map((r) => [
        cellKey(r.date, r.cabin, r.slot),
        {
          kind: r.resource_type === 'REVIEW_HOLD' ? ('HOLD' as const) : ('BOOKING' as const),
          resourceId: r.resource_id,
          resourceType: r.resource_type,
          bookingId: r.booking_id,
          referenceId: r.reference_id,
          status: r.status,
          partnerId: r.partner_id,
          partnerName: r.partner_name,
          holdExpiresAt: r.hold_expires_at ? r.hold_expires_at.toISOString() : null,
        },
      ]),
    );
  }

  /** One booking per partner per day (C48, P5-3): any booking in a cell-holding status that day, including Completed/No-show. */
  async partnerDayTaken(partnerId: string, date: string, excludeBookingId: string | null = null): Promise<boolean> {
    const rules = await loadBookingRules((sql) => this.pool.query(sql));
    if (!rules.oneBookingPerDay) return false;
    const { rows } = await this.pool.query(PARTNER_DAY_SQL, [partnerId, date, HOLDING_STATUSES, excludeBookingId]);
    return rows.length > 0;
  }

  /** Phase 12 (D-06): batch form of partnerDayTaken (same rule, same statuses) for the month calendar. */
  async partnerDaysTaken(partnerId: string, from: string, to: string): Promise<Set<string>> {
    const rules = await loadBookingRules((sql) => this.pool.query(sql));
    if (!rules.oneBookingPerDay) return new Set();
    const { rows } = await this.pool.query(
      // Same rule as PARTNER_DAY_SQL: the booking's own date, or the date of its active suggested (ALTERNATIVE) slot.
      `SELECT b.booking_date::text AS d FROM booking.bookings b
        WHERE b.growth_partner_id = $1 AND b.status = ANY($4::booking.booking_status[]) AND b.booking_date BETWEEN $2 AND $3
       UNION
       SELECT r.booking_date::text FROM booking.bookings b JOIN booking.booking_resources r ON r.booking_id = b.id
        WHERE b.growth_partner_id = $1 AND b.status = ANY($4::booking.booking_status[])
          AND r.active AND r.resource_type = 'ALTERNATIVE' AND r.booking_date BETWEEN $2 AND $3`,
      [partnerId, from, to, HOLDING_STATUSES]);
    return new Set(rows.map((r) => r.d as string));
  }
}
