import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { SettingsService } from '../settings/settings.service';
import { isValidDate, weekdayOf } from './business-time';
import { AvailabilityService } from './availability.service';
import { OCCUPIED_CELLS, OccupiedCellsSource, cellKey } from './occupied-cells';
import { cellTakenInTx } from '../bookings/booking-rules';

/**
 * Admin blocks (TS §21; P4-3, P4-4): one cabin + date + slot at a time, with a reason from the approved list;
 * "Other" needs a note. Blocking and (from Phase 5) booking take the same per-cell lock, so they cannot race.
 */
@Injectable()
export class BlocksService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(OCCUPIED_CELLS) private readonly occupied: OccupiedCellsSource,
    private readonly availability: AvailabilityService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  async block(body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    const date = body.date;
    if (!isValidDate(date)) throw new ApiError('INVALID_DATE');
    const cabin = (await this.pool.query('SELECT id, code FROM master.cabins WHERE code = $1 AND is_active', [body.cabinCode])).rows[0];
    const slot = (await this.pool.query(`SELECT id, code, to_char(start_time, 'HH24:MI') AS start, to_char(end_time, 'HH24:MI') AS "end" FROM master.slots WHERE code = $1 AND is_active`, [body.slotCode])).rows[0];
    if (!cabin || !slot) throw new ApiError('VALIDATION_FAILED', { fields: { cell: 'Choose a cabin and a slot' } });
    const reason = (await this.pool.query(
      `SELECT code, label, requires_text FROM master.reference_options WHERE list_key = 'BLOCK_REASON' AND code = $1 AND is_active`,
      [typeof body.reasonCode === 'string' ? body.reasonCode : ''],
    )).rows[0];
    if (!reason) throw new ApiError('REASON_REQUIRED');
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (reason.requires_text && !note) throw new ApiError('VALIDATION_FAILED', { fields: { note: 'Add a note explaining the reason' } });
    if (note.length > 500) throw new ApiError('VALIDATION_FAILED', { fields: { note: 'Use at most 500 characters' } });

    const s = await this.settings.booking();
    if (!s.workingDays.includes(weekdayOf(date)) || (await this.availability.holidayOn(date))) throw new ApiError('DAY_CLOSED');
    if (this.availability.slotStarted(date, slot, this.availability.now())) throw new ApiError('SLOT_IN_PAST');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Same per-cell lock the Phase 5 booking transaction will take (Schema V1.2 §9).
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [cellKey(date, cabin.code, slot.code)]);
      const dup = await client.query(
        'SELECT 1 FROM booking.cabin_blocks WHERE booking_date = $1 AND cabin_id = $2 AND slot_id = $3 AND released_at IS NULL',
        [date, cabin.id, slot.id],
      );
      if (dup.rows[0]) throw new ApiError('SLOT_ALREADY_BLOCKED');
      // C34 / P5-10 = A: a cell with a booking or an active hold cannot be blocked; handle the booking first.
      // Checked on this transaction's own connection (never a second pool connection while holding the lock).
      if ((await cellTakenInTx(client, date, cabin.id, slot.id, this.availability.now())) === 'OCCUPIED') throw new ApiError('SLOT_HAS_ACTIVE_BOOKING');
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO booking.cabin_blocks (booking_date, cabin_id, slot_id, reason_code, reason_note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [date, cabin.id, slot.id, reason.code, note || null, actor.staffId],
      );
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'CABIN_BLOCKED',
        entityType: 'cabin_block', entityId: rows[0].id,
        after: { date, cabinCode: cabin.code, slotCode: slot.code, reasonCode: reason.code, note: note || null },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
      return { id: rows[0].id, date, cabinCode: cabin.code, slotCode: slot.code, reasonCode: reason.code, reasonLabel: reason.label, note: note || null };
    } catch (e) {
      await client.query('ROLLBACK');
      if ((e as { code?: string }).code === '23505') throw new ApiError('SLOT_ALREADY_BLOCKED');
      throw e;
    } finally {
      client.release();
    }
  }

  async unblock(id: string, actor: StaffContext, meta: RequestMeta): Promise<void> {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const b = (await client.query(
        `SELECT b.id, b.booking_date::text AS date, c.code AS cabin, s.code AS slot, to_char(s.start_time, 'HH24:MI') AS start, b.reason_code, b.reason_note, b.released_at
           FROM booking.cabin_blocks b JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id
          WHERE b.id = $1 FOR UPDATE OF b`,
        [id],
      )).rows[0];
      if (!b || b.released_at) throw new ApiError('NOT_FOUND');
      if (this.availability.slotStarted(b.date, { id: '', code: b.slot, start: b.start, end: '' }, this.availability.now())) throw new ApiError('SLOT_IN_PAST');
      await client.query('UPDATE booking.cabin_blocks SET released_at = now(), released_by = $2 WHERE id = $1', [id, actor.staffId]);
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'CABIN_UNBLOCKED',
        entityType: 'cabin_block', entityId: id,
        before: { date: b.date, cabinCode: b.cabin, slotCode: b.slot, reasonCode: b.reason_code, note: b.reason_note },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
}
