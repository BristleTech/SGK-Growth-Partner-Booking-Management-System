import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { CLOCK, Clock } from '../availability/clock';
import { OccupiedCell, OccupiedCellsSource, cellKey } from '../availability/occupied-cells';
import { HOLDING_STATUSES, loadBookingRules } from './booking-rules';

/**
 * Phase 5 replaces the empty Phase 4 input (P4-1 = A): a cell is occupied by any ACTIVE booking resource —
 * a booking or an unexpired review hold. An expired hold never occupies a cell, even before the job releases it.
 */
@Injectable()
export class BookingResourcesOccupiedCells implements OccupiedCellsSource {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, @Inject(CLOCK) private readonly clock: Clock) {}

  async occupiedOn(date: string): Promise<Map<string, OccupiedCell>> {
    const { rows } = await this.pool.query(
      `SELECT r.resource_type, c.code AS cabin, s.code AS slot, r.booking_id, b.reference_id, b.status,
              coalesce(b.growth_partner_id, r.hold_owner_gp_id) AS partner_id, p.full_name AS partner_name, r.hold_expires_at
         FROM booking.booking_resources r
         JOIN master.cabins c ON c.id = r.cabin_id
         JOIN master.slots s ON s.id = r.slot_id
         LEFT JOIN booking.bookings b ON b.id = r.booking_id
         LEFT JOIN partner.growth_partners p ON p.id = coalesce(b.growth_partner_id, r.hold_owner_gp_id)
        WHERE r.booking_date = $1 AND r.active AND (r.hold_expires_at IS NULL OR r.hold_expires_at > $2)`,
      [date, this.clock.now()],
    );
    return new Map(
      rows.map((r) => [
        cellKey(date, r.cabin, r.slot),
        {
          kind: r.resource_type === 'REVIEW_HOLD' ? ('HOLD' as const) : ('BOOKING' as const),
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
  async partnerDayTaken(partnerId: string, date: string): Promise<boolean> {
    const rules = await loadBookingRules((sql) => this.pool.query(sql));
    if (!rules.oneBookingPerDay) return false;
    const { rows } = await this.pool.query(
      `SELECT 1 FROM booking.bookings WHERE growth_partner_id = $1 AND booking_date = $2 AND status = ANY($3::booking.booking_status[]) LIMIT 1`,
      [partnerId, date, HOLDING_STATUSES],
    );
    return rows.length > 0;
  }
}
