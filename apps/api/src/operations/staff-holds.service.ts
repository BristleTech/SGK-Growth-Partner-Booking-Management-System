import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { StaffContext } from '../auth/auth-context';
import { AvailabilityService } from '../availability/availability.service';
import { isValidDate } from '../availability/business-time';
import { CLOCK, Clock } from '../availability/clock';
import { OCCUPIED_CELLS, OccupiedCellsSource, cellKey } from '../availability/occupied-cells';
import { CELL_LOCK_SQL, cellTakenInTx, loadBookingRules, partnerDayLockKey, partnerDayTakenInTx } from '../bookings/booking-rules';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { ensureActivePartner } from '../partners/active-partner';

/**
 * The 5-minute review hold, owned by an Admin acting for an ACTIVE partner (manual booking, Admin reschedule).
 * Exactly the partner's rules (P7-3 = A): the partner's availability and one-booking-per-day; no overrides.
 */
@Injectable()
export class StaffHoldsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(OCCUPIED_CELLS) private readonly occupied: OccupiedCellsSource,
    private readonly availability: AvailabilityService,
  ) {}

  async create(staff: StaffContext, body: Record<string, unknown>) {
    const partnerId = typeof body.partnerId === 'string' && UUID_RE.test(body.partnerId) ? body.partnerId : null;
    if (!partnerId) throw new ApiError('VALIDATION_FAILED', { fields: { partnerId: 'Choose a Growth Partner' } });
    await ensureActivePartner(this.pool, partnerId);
    const date = body.date;
    if (!isValidDate(date)) throw new ApiError('INVALID_DATE');
    const cabin = (await this.pool.query('SELECT id, code FROM master.cabins WHERE code = $1 AND is_active', [body.cabinCode])).rows[0];
    const slot = (await this.pool.query('SELECT id, code FROM master.slots WHERE code = $1 AND is_active', [body.slotCode])).rows[0];
    if (!cabin || !slot) throw new ApiError('VALIDATION_FAILED', { fields: { cell: 'Choose a cabin and a slot' } });
    if (await this.occupied.partnerDayTaken(partnerId, date)) throw new ApiError('ONE_BOOKING_PER_DAY');
    const grid = await this.availability.dayGrid(date, partnerId);
    const cell = grid.grid.find((g) => g.cabin.code === cabin.code)?.slots.find((x) => x.code === slot.code);
    if (!cell || cell.state !== 'AVAILABLE') throw new ApiError('SLOT_NOT_AVAILABLE');
    const now = this.clock.now();
    const rules = await loadBookingRules((sql) => this.pool.query(sql));
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(CELL_LOCK_SQL, [cellKey(date, cabin.code, slot.code)]);
      await client.query(CELL_LOCK_SQL, [partnerDayLockKey(partnerId, date)]);
      if (await partnerDayTakenInTx(client, partnerId, date)) throw new ApiError('ONE_BOOKING_PER_DAY');
      if (await cellTakenInTx(client, date, cabin.id, slot.id, now)) throw new ApiError('SLOT_NOT_AVAILABLE');
      await client.query(
        `UPDATE booking.booking_resources SET active = false, released_at = now(), release_reason = 'HOLD_RELEASED_BY_USER'
          WHERE hold_owner_staff_id = $1 AND resource_type = 'REVIEW_HOLD' AND active`, [staff.staffId]);
      await client.query(
        `UPDATE booking.booking_resources SET active = false, released_at = $4, release_reason = 'HOLD_EXPIRED'
          WHERE booking_date = $1 AND cabin_id = $2 AND slot_id = $3 AND active AND resource_type = 'REVIEW_HOLD' AND hold_expires_at <= $4`,
        [date, cabin.id, slot.id, now]);
      const expires = new Date(now.getTime() + rules.reviewHoldMinutes * 60_000);
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO booking.booking_resources (hold_owner_staff_id, booking_date, cabin_id, slot_id, resource_type, hold_expires_at)
         VALUES ($1, $2, $3, $4, 'REVIEW_HOLD', $5) RETURNING id`, [staff.staffId, date, cabin.id, slot.id, expires]);
      await client.query('COMMIT');
      return { holdId: rows[0].id, holdExpiresAt: expires.toISOString(), date, cabinCode: cabin.code, slotCode: slot.code };
    } catch (e) {
      await client.query('ROLLBACK');
      if ((e as { code?: string }).code === '23505') throw new ApiError('SLOT_NOT_AVAILABLE');
      throw e;
    } finally {
      client.release();
    }
  }

  async release(staff: StaffContext, holdId: string): Promise<void> {
    if (!UUID_RE.test(holdId)) throw new ApiError('NOT_FOUND');
    const r = (await this.pool.query(`SELECT hold_owner_staff_id FROM booking.booking_resources WHERE id = $1 AND resource_type = 'REVIEW_HOLD'`, [holdId])).rows[0];
    if (!r) throw new ApiError('NOT_FOUND');
    if (r.hold_owner_staff_id !== staff.staffId) throw new ApiError('HOLD_NOT_OWNED');
    await this.pool.query(
      `UPDATE booking.booking_resources SET active = false, released_at = now(), release_reason = 'HOLD_RELEASED_BY_USER' WHERE id = $1 AND active`, [holdId]);
  }
}
