import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { CLOCK, Clock } from '../availability/clock';
import { AvailabilityService } from '../availability/availability.service';
import { isValidDate } from '../availability/business-time';
import { OCCUPIED_CELLS, OccupiedCellsSource, cellKey } from '../availability/occupied-cells';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { ensureActivePartner } from '../partners/active-partner';
import { CELL_LOCK_SQL, cellTakenInTx, loadBookingRules, partnerDayLockKey, partnerDayTakenInTx } from './booking-rules';

/**
 * 5-minute review hold (PRD §13, Schema V1.2 §10). One hold per partner; the hold is an active booking resource,
 * so the single Date + Cabin + Slot index protects it. Expiry uses server time; the browser countdown is display only.
 */
@Injectable()
export class HoldsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(OCCUPIED_CELLS) private readonly occupied: OccupiedCellsSource,
    private readonly availability: AvailabilityService,
  ) {}

  /** Releases expired review holds on one cell before it is taken (Schema V1.2 §9.5). */
  static async releaseExpiredOnCell(client: PoolClient, date: string, cabinId: string, slotId: string, now: Date): Promise<void> {
    await client.query(
      `UPDATE booking.booking_resources SET active = false, released_at = $5, release_reason = 'HOLD_EXPIRED'
        WHERE booking_date = $1 AND cabin_id = $2 AND slot_id = $3 AND active AND resource_type = 'REVIEW_HOLD' AND hold_expires_at <= $4`,
      [date, cabinId, slotId, now, now],
    );
  }

  async create(partnerId: string, body: Record<string, unknown>) {
    await ensureActivePartner(this.pool, partnerId);
    const date = body.date;
    if (!isValidDate(date)) throw new ApiError('INVALID_DATE');
    const cabin = (await this.pool.query('SELECT id, code FROM master.cabins WHERE code = $1 AND is_active', [body.cabinCode])).rows[0];
    const slot = (await this.pool.query('SELECT id, code FROM master.slots WHERE code = $1 AND is_active', [body.slotCode])).rows[0];
    if (!cabin || !slot) throw new ApiError('VALIDATION_FAILED', { fields: { cell: 'Choose a cabin and a slot' } });
    const now = this.clock.now();
    const rules = await loadBookingRules((sql) => this.pool.query(sql));
    // All availability rules (window, notice, working day, holiday, block, booked) from the Phase 4 engine.
    if (await this.occupied.partnerDayTaken(partnerId, date)) throw new ApiError('ONE_BOOKING_PER_DAY');
    const grid = await this.availability.dayGrid(date, partnerId);
    const cell = grid.grid.find((g) => g.cabin.code === cabin.code)?.slots.find((x) => x.code === slot.code);
    if (!cell || cell.state === 'UNAVAILABLE') throw new ApiError('SLOT_NOT_AVAILABLE');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(CELL_LOCK_SQL, [cellKey(date, cabin.code, slot.code)]);
      await client.query(CELL_LOCK_SQL, [partnerDayLockKey(partnerId, date)]);
      // Re-checked under the lock, on this connection: someone may have taken the cell or the day meanwhile.
      if (await partnerDayTakenInTx(client, partnerId, date)) throw new ApiError('ONE_BOOKING_PER_DAY');
      if (await cellTakenInTx(client, date, cabin.id, slot.id, now, partnerId)) throw new ApiError('SLOT_NOT_AVAILABLE');
      // One hold per partner: a new hold replaces the previous one.
      await client.query(
        `UPDATE booking.booking_resources SET active = false, released_at = now(), release_reason = 'HOLD_RELEASED_BY_USER'
          WHERE hold_owner_gp_id = $1 AND resource_type = 'REVIEW_HOLD' AND active`,
        [partnerId],
      );
      await HoldsService.releaseExpiredOnCell(client, date, cabin.id, slot.id, now);
      const expires = new Date(now.getTime() + rules.reviewHoldMinutes * 60_000);
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO booking.booking_resources (hold_owner_gp_id, booking_date, cabin_id, slot_id, resource_type, hold_expires_at)
         VALUES ($1, $2, $3, $4, 'REVIEW_HOLD', $5) RETURNING id`,
        [partnerId, date, cabin.id, slot.id, expires],
      );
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

  async release(partnerId: string, holdId: string): Promise<void> {
    if (!UUID_RE.test(holdId)) throw new ApiError('NOT_FOUND');
    const { rows } = await this.pool.query(
      `SELECT hold_owner_gp_id, active FROM booking.booking_resources WHERE id = $1 AND resource_type = 'REVIEW_HOLD'`,
      [holdId],
    );
    if (!rows[0]) throw new ApiError('NOT_FOUND');
    if (rows[0].hold_owner_gp_id !== partnerId) throw new ApiError('HOLD_NOT_OWNED');
    await this.pool.query(
      `UPDATE booking.booking_resources SET active = false, released_at = now(), release_reason = 'HOLD_RELEASED_BY_USER'
        WHERE id = $1 AND active AND resource_type = 'REVIEW_HOLD'`,
      [holdId],
    );
  }
}
