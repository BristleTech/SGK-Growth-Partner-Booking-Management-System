import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { AvailabilityService } from '../availability/availability.service';
import { istInstant } from '../availability/business-time';
import { CLOCK, Clock } from '../availability/clock';
import { OCCUPIED_CELLS, OccupiedCellsSource, cellKey } from '../availability/occupied-cells';
import { CELL_LOCK_SQL, cellTakenInTx, partnerDayLockKey, partnerDayTakenInTx } from '../bookings/booking-rules';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { PENDING } from '../workflow/workflow-common';

export type RescheduleActor = { kind: 'PARTNER'; partnerId: string } | { kind: 'STAFF'; staff: StaffContext };

/**
 * Reschedule (C32, C33, T17; P7-9 = B, P7-10b = B, P7-12):
 *  - only a CONFIRMED booking whose slot has not started;
 *  - creates a NEW booking with its own reference, linked to the original (parent / sequence);
 *  - copies guests, purpose, agenda, decision maker and special requirements — only date, cabin and slot change;
 *  - the original stays held (RESCHEDULE_ORIGINAL) and the new cell is held (RESCHEDULE_TARGET);
 *  - the new booking then follows the normal path (same leader again for MD/CEO/BDM; C33);
 *  - one-booking-per-day counts the original; only one pending reschedule per original (C45 interim b, c).
 */
@Injectable()
export class RescheduleService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(OCCUPIED_CELLS) private readonly occupied: OccupiedCellsSource,
    private readonly availability: AvailabilityService,
    private readonly audit: AuditService,
  ) {}

  async originalIdForPartner(partnerId: string, reference: string): Promise<string> {
    const r = (await this.pool.query(
      `SELECT b.id FROM booking.booking_references r JOIN booking.bookings b ON b.id = r.booking_id WHERE r.reference_id = $1 AND b.growth_partner_id = $2`,
      [reference, partnerId])).rows[0];
    if (!r) throw new ApiError('NOT_FOUND');
    return r.id;
  }

  private async checkOriginal(q: Pool | PoolClient, originalId: string, lock: boolean) {
    if (lock) await q.query('SELECT id FROM booking.bookings WHERE id = $1 FOR UPDATE', [originalId]);
    const o = (await q.query(
      `SELECT b.*, b.booking_date::text AS date_text, to_char(s.start_time, 'HH24:MI') AS slot_start
         FROM booking.bookings b JOIN master.slots s ON s.id = b.slot_id WHERE b.id = $1`, [originalId])).rows[0];
    if (!o) throw new ApiError('NOT_FOUND');
    if (o.status !== 'CONFIRMED' || istInstant(o.date_text, o.slot_start).getTime() <= this.clock.now().getTime()) throw new ApiError('RESCHEDULE_NOT_ALLOWED');
    const pending = (await q.query(`SELECT 1 FROM booking.bookings WHERE parent_booking_id = $1 AND status = ANY($2::booking.booking_status[])`, [originalId, PENDING])).rows[0];
    if (pending) throw new ApiError('RESCHEDULE_ALREADY_PENDING');
    return o;
  }

  async create(originalId: string, holdIdRaw: unknown, actor: RescheduleActor, meta: RequestMeta): Promise<{ id: string; referenceId: string; partnerId: string }> {
    if (!UUID_RE.test(originalId)) throw new ApiError('NOT_FOUND');
    const holdId = typeof holdIdRaw === 'string' && UUID_RE.test(holdIdRaw) ? holdIdRaw : null;
    if (!holdId) throw new ApiError('REVIEW_HOLD_EXPIRED');
    const o = await this.checkOriginal(this.pool, originalId, false);
    if (actor.kind === 'PARTNER' && o.growth_partner_id !== actor.partnerId) throw new ApiError('NOT_FOUND');
    const partnerId: string = o.growth_partner_id;
    const now = this.clock.now();
    // Pre-check with the Phase 4 engine (window, notice, working day, holiday, block, booked) before taking a connection.
    const pre = (await this.pool.query(
      `SELECT r.booking_date::text AS date, c.code AS cabin, s.code AS slot FROM booking.booking_resources r
         JOIN master.cabins c ON c.id = r.cabin_id JOIN master.slots s ON s.id = r.slot_id WHERE r.id = $1`, [holdId])).rows[0];
    if (!pre) throw new ApiError('REVIEW_HOLD_EXPIRED');
    if (await this.occupied.partnerDayTaken(partnerId, pre.date)) throw new ApiError('ONE_BOOKING_PER_DAY');
    const grid = await this.availability.dayGrid(pre.date, partnerId, { ignoreResourceId: holdId });
    const cell = grid.grid.find((g) => g.cabin.code === pre.cabin)?.slots.find((x) => x.code === pre.slot);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const orig = await this.checkOriginal(client, originalId, true);
      const hold = (await client.query(
        `SELECT r.*, r.booking_date::text AS date, c.code AS cabin, c.capacity_total, c.has_presentation_screen, s.code AS slot
           FROM booking.booking_resources r JOIN master.cabins c ON c.id = r.cabin_id JOIN master.slots s ON s.id = r.slot_id
          WHERE r.id = $1 AND r.resource_type = 'REVIEW_HOLD' FOR UPDATE OF r`, [holdId])).rows[0];
      if (!hold) throw new ApiError('REVIEW_HOLD_EXPIRED');
      const mine = actor.kind === 'PARTNER' ? hold.hold_owner_gp_id === actor.partnerId : hold.hold_owner_staff_id === actor.staff.staffId;
      if (!mine) throw new ApiError('HOLD_NOT_OWNED');
      if (!hold.active || hold.hold_expires_at <= now) throw new ApiError('REVIEW_HOLD_EXPIRED');
      if (!cell || cell.state === 'UNAVAILABLE') throw new ApiError('SLOT_NO_LONGER_AVAILABLE');
      await client.query(CELL_LOCK_SQL, [cellKey(hold.date, hold.cabin, hold.slot)]);
      await client.query(CELL_LOCK_SQL, [partnerDayLockKey(partnerId, hold.date)]);
      if (await partnerDayTakenInTx(client, partnerId, hold.date)) throw new ApiError('ONE_BOOKING_PER_DAY');
      if (await cellTakenInTx(client, hold.date, hold.cabin_id, hold.slot_id, now, undefined, hold.id)) throw new ApiError('SLOT_NO_LONGER_AVAILABLE');
      if (1 + orig.guest_count > hold.capacity_total) throw new ApiError('CABIN_CAPACITY_EXCEEDED', { maxGuests: hold.capacity_total - 1 });
      const screen = (await client.query(
        `SELECT 1 FROM booking.booking_special_requirements r JOIN master.reference_options o ON o.list_key = 'SPECIAL_REQUIREMENT' AND o.code = r.requirement_code
          WHERE r.booking_id = $1 AND o.requires_presentation_screen LIMIT 1`, [originalId])).rows[0];
      if (screen && !hold.has_presentation_screen) throw new ApiError('SPECIAL_REQUIREMENT_NOT_AVAILABLE_IN_CABIN');

      const n = String((await client.query(`SELECT nextval('booking.booking_number_seq') AS n`)).rows[0].n);
      const year = Number(hold.date.slice(0, 4));
      const reference = `SGK-GP-${year}-${n.padStart(6, '0')}`;
      const leadership = orig.requested_decision_maker === 'NONE' ? 'NOT_REQUIRED' : 'PENDING';
      const createdType = actor.kind === 'PARTNER' ? 'GROWTH_PARTNER' : 'ADMIN';
      const createdId = actor.kind === 'PARTNER' ? actor.partnerId : actor.staff.staffId;
      const child = (await client.query<{ id: string }>(
        `INSERT INTO booking.bookings (booking_number, reference_id, reference_year, growth_partner_id, booking_date, cabin_id, slot_id,
           purpose_code, purpose_other_text, agenda, requested_decision_maker, special_instructions, status, leadership_decision,
           guest_count, created_by_type, created_by_id, parent_booking_id, reschedule_sequence, submitted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'UNDER_REVIEW', $13, $14, $15, $16, $17, $18, $19) RETURNING id`,
        [n, reference, year, partnerId, hold.date, hold.cabin_id, hold.slot_id, orig.purpose_code, orig.purpose_other_text, orig.agenda,
         orig.requested_decision_maker, orig.special_instructions, leadership, orig.guest_count, createdType, createdId, originalId,
         orig.reschedule_sequence + 1, now])).rows[0];
      await client.query(`INSERT INTO booking.booking_references (reference_id, booking_id, booking_number, reference_year) VALUES ($1, $2, $3, $4)`, [reference, child.id, n, year]);
      await client.query(
        `INSERT INTO booking.booking_guests (booking_id, guest_id, position, name_as_entered, email_as_entered, name_differs)
         SELECT $2, guest_id, position, name_as_entered, email_as_entered, name_differs FROM booking.booking_guests WHERE booking_id = $1`, [originalId, child.id]);
      await client.query(
        `INSERT INTO booking.booking_special_requirements (booking_id, requirement_code) SELECT $2, requirement_code FROM booking.booking_special_requirements WHERE booking_id = $1`,
        [originalId, child.id]);
      await client.query(`INSERT INTO booking.booking_decisions (booking_id, requested_role, decision, decision_at) VALUES ($1, $2, $3, $4)`,
        [child.id, orig.requested_decision_maker, leadership, now]);
      await client.query(`UPDATE booking.booking_resources SET resource_type = 'RESCHEDULE_TARGET', booking_id = $2, hold_expires_at = NULL WHERE id = $1`, [hold.id, child.id]);
      await client.query(`UPDATE booking.booking_resources SET resource_type = 'RESCHEDULE_ORIGINAL' WHERE booking_id = $1 AND active AND resource_type = 'PRIMARY'`, [originalId]);
      const who = actor.kind === 'PARTNER'
        ? { actorType: 'GROWTH_PARTNER' as const, actorId: actor.partnerId }
        : { actorType: 'STAFF' as const, actorId: actor.staff.staffId, actorRole: actor.staff.role };
      const m = { ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
      await this.audit.record({ category: 'BUSINESS', ...who, ...m, action: 'RESCHEDULE_REQUESTED', entityType: 'booking', entityId: child.id,
        after: { referenceId: reference, date: hold.date, cabinCode: hold.cabin, slotCode: hold.slot, status: 'UNDER_REVIEW' },
        metadata: { referenceId: reference, rescheduleOf: orig.reference_id, byAdmin: actor.kind === 'STAFF' } }, client);
      await this.audit.record({ category: 'BUSINESS', ...who, ...m, action: 'RESCHEDULE_REQUESTED', entityType: 'booking', entityId: originalId,
        metadata: { referenceId: orig.reference_id, rescheduleReferenceId: reference, byAdmin: actor.kind === 'STAFF' } }, client);
      await client.query('COMMIT');
      return { id: child.id, referenceId: reference, partnerId };
    } catch (e) {
      await client.query('ROLLBACK');
      if ((e as { code?: string; constraint?: string }).constraint === 'ux_bookings_one_pending_reschedule') throw new ApiError('RESCHEDULE_ALREADY_PENDING');
      if ((e as { code?: string }).code === '23505') throw new ApiError('SLOT_NO_LONGER_AVAILABLE');
      throw e;
    } finally {
      client.release();
    }
  }
}
