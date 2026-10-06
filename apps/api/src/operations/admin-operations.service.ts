import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { AvailabilityService } from '../availability/availability.service';
import { addDays, istInstant, istToday, isValidDate } from '../availability/business-time';
import { CLOCK, Clock } from '../availability/clock';
import { OCCUPIED_CELLS, OccupiedCellsSource, cellKey } from '../availability/occupied-cells';
import { CELL_LOCK_SQL, PARTNER_CANCELLABLE, cellTakenInTx, partnerDayLockKey, partnerDayTakenInTx } from '../bookings/booking-rules';
import { BookingsService } from '../bookings/bookings.service';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { SettingsService } from '../settings/settings.service';
import { evaluateChecks } from '../workflow/confirmation-checks';
import { PENDING, cancelWithCascade, lockBooking } from '../workflow/workflow-common';
import { revokeActivePass, syncPassWindow } from '../qr/qr-lifecycle';

const EDITABLE = [...PENDING, 'CONFIRMED'];
const MOVABLE = ['UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'AWAITING_CONFIRMATION', 'CONFIRMED'];

/** Phase 7 Admin operations: cancel (P7-6, P7-7), edit (P7-4), direct cabin/slot move (P7-8). */
@Injectable()
export class AdminOperationsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(OCCUPIED_CELLS) private readonly occupied: OccupiedCellsSource,
    private readonly availability: AvailabilityService,
    private readonly settings: SettingsService,
    private readonly bookings: BookingsService,
    private readonly audit: AuditService,
  ) {}

  private who(actor: StaffContext, meta: RequestMeta) {
    return { category: 'BUSINESS' as const, actorType: 'STAFF' as const, actorId: actor.staffId, actorRole: actor.role, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
  }

  private started(b: { date_text: string; slot_start: string }): boolean {
    return istInstant(b.date_text, b.slot_start).getTime() <= this.clock.now().getTime();
  }

  private checkVersion(b: { version: number }, body: Record<string, unknown>) {
    if (body.version !== undefined && Number(body.version) !== b.version) throw new ApiError('VERSION_CONFLICT');
  }

  // ---------------------------------------------------------------- cancel
  async cancel(id: string, body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const code = typeof body.reasonCode === 'string' ? body.reasonCode : '';
      const r = (await client.query(
        `SELECT code, label, requires_text FROM master.reference_options WHERE list_key = 'CANCELLATION_REASON' AND code = $1 AND is_active`, [code])).rows[0];
      if (!r) throw new ApiError('REASON_REQUIRED');
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (r.requires_text && !message) throw new ApiError('VALIDATION_FAILED', { fields: { message: 'Add a message for the partner' } });
      if (message.length > 500) throw new ApiError('VALIDATION_FAILED', { fields: { message: 'Use at most 500 characters' } });
      const b = await lockBooking(client, id);
      this.checkVersion(b, body);
      if (!(PARTNER_CANCELLABLE as readonly string[]).includes(b.status)) throw new ApiError('INVALID_STATE_TRANSITION');
      if (this.started(b)) throw new ApiError('CANCELLATION_NOT_ALLOWED'); // P7-7 = A: until the slot starts
      const note = message ? `${r.label} — ${message}` : r.label;
      await cancelWithCascade(client, b, { type: 'STAFF', id: actor.staffId, role: actor.role }, this.clock.now(), { code: r.code, note }, this.audit,
        { ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId });
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  // ---------------------------------------------------------------- edit (P7-4 = A)
  async edit(id: string, body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const forbidden = ['requestedDecisionMaker', 'decisionMaker', 'partnerId', 'date', 'cabinCode', 'slotCode', 'status'].filter((k) => k in body);
    if (forbidden.length) throw new ApiError('VALIDATION_FAILED', { fields: Object.fromEntries(forbidden.map((k) => [k, 'This cannot be changed here'])) });
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const b = await lockBooking(client, id);
      this.checkVersion(b, body);
      if (!EDITABLE.includes(b.status) || this.started(b)) throw new ApiError('INVALID_STATE_TRANSITION');
      const partner = (await client.query('SELECT mobile_e164 FROM partner.growth_partners WHERE id = $1', [b.growth_partner_id])).rows[0];
      const curGuests = (await client.query(
        `SELECT g.name_as_entered AS name, x.mobile_e164 AS mobile, g.email_as_entered AS email FROM booking.booking_guests g JOIN guest.guests x ON x.id = g.guest_id
          WHERE g.booking_id = $1 ORDER BY g.position`, [id])).rows;
      const curReqs = (await client.query('SELECT requirement_code FROM booking.booking_special_requirements WHERE booking_id = $1 ORDER BY requirement_code', [id])).rows.map((r) => r.requirement_code);
      const before = {
        guests: curGuests.map((g) => ({ name: g.name, mobile: g.mobile, email: g.email })), purposeCode: b.purpose_code, purposeOtherText: b.purpose_other_text,
        agenda: b.agenda, specialRequirements: curReqs, specialInstructions: b.special_instructions,
      };
      const merged: Record<string, unknown> = {
        guests: body.guests ?? before.guests,
        purposeCode: body.purposeCode ?? before.purposeCode,
        purposeOtherText: 'purposeOtherText' in body ? body.purposeOtherText : before.purposeOtherText,
        agenda: body.agenda ?? before.agenda,
        requestedDecisionMaker: b.requested_decision_maker,
        specialRequirements: body.specialRequirements ?? before.specialRequirements,
        specialInstructions: 'specialInstructions' in body ? body.specialInstructions : before.specialInstructions,
      };
      const v = await this.bookings.validate(merged, partner.mobile_e164, client); // inside the transaction: same connection (D-05)
      // Head-count and Surya-only rule against the booking's cabin, and a suggested cabin if one is held.
      const cabins = (await client.query(
        `SELECT DISTINCT c.capacity_total, c.has_presentation_screen FROM booking.booking_resources r JOIN master.cabins c ON c.id = r.cabin_id WHERE r.booking_id = $1 AND r.active`, [id])).rows;
      for (const c of cabins) {
        if (1 + v.guests.length > c.capacity_total) throw new ApiError('CABIN_CAPACITY_EXCEEDED', { maxGuests: c.capacity_total - 1 });
        if (!c.has_presentation_screen && v.reqs.some((r) => v.specials.get(r)?.requires_presentation_screen)) throw new ApiError('SPECIAL_REQUIREMENT_NOT_AVAILABLE_IN_CABIN');
      }
      const after = {
        guests: v.guests.map((g) => ({ name: g.name, mobile: g.mobile, email: g.email })), purposeCode: v.purposeCode, purposeOtherText: v.purposeOther,
        agenda: v.agenda, specialRequirements: [...v.reqs].sort(), specialInstructions: v.note,
      };
      const changed = (Object.keys(after) as Array<keyof typeof after>).filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
      if (!changed.length) {
        await client.query('ROLLBACK');
        return;
      }
      const now = this.clock.now();
      if (changed.includes('guests')) {
        await client.query('DELETE FROM booking.booking_guests WHERE booking_id = $1', [id]);
        await this.bookings.linkGuests(client, id, v.guests, now);
      }
      if (changed.includes('specialRequirements')) {
        await client.query('DELETE FROM booking.booking_special_requirements WHERE booking_id = $1', [id]);
        for (const r of v.reqs) await client.query('INSERT INTO booking.booking_special_requirements (booking_id, requirement_code) VALUES ($1, $2)', [id, r]);
      }
      await client.query(
        `UPDATE booking.bookings SET purpose_code = $2, purpose_other_text = $3, agenda = $4, special_instructions = $5, guest_count = $6,
                version = version + 1, updated_at = now() WHERE id = $1`,
        [id, v.purposeCode, v.purposeOther, v.agenda, v.note, v.guests.length]);
      if (b.status === 'CONFIRMED') {
        // A Confirmed booking stays Confirmed only if the 8-point check still passes (P7-4 = A).
        const fresh = await lockBooking(client, id);
        const checks = await evaluateChecks(client, fresh, now);
        if (checks.some((c) => !c.passed)) throw new ApiError('CONFIRMATION_CHECK_FAILED', { checks });
      }
      await this.audit.record({ ...this.who(actor, meta), action: 'BOOKING_MODIFIED', entityType: 'booking', entityId: id,
        before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, after[k]])),
        metadata: { referenceId: b.reference_id, fields: changed } }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  // ---------------------------------------------------------------- move (P7-8 = A)
  private async facts(id: string) {
    const b = (await this.pool.query(
      `SELECT b.*, b.booking_date::text AS date_text, to_char(s.start_time, 'HH24:MI') AS slot_start, c.code AS cabin_code, s.code AS slot_code,
              EXISTS (SELECT 1 FROM booking.booking_special_requirements r JOIN master.reference_options o ON o.list_key = 'SPECIAL_REQUIREMENT' AND o.code = r.requirement_code
                       WHERE r.booking_id = b.id AND o.requires_presentation_screen) AS needs_screen
         FROM booking.bookings b JOIN master.slots s ON s.id = b.slot_id JOIN master.cabins c ON c.id = b.cabin_id WHERE b.id = $1`, [id])).rows[0];
    if (!b) throw new ApiError('NOT_FOUND');
    return b;
  }

  /** Bookable cells for moving this booking: Phase 4 availability, head-count, Surya-only, one-per-day (this booking excluded). */
  async moveOptions(id: string, date: unknown) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const b = await this.facts(id);
    const optionsFor = async (d: string) => {
      const grid = await this.availability.dayGrid(d);
      if (grid.state !== 'AVAILABLE' && grid.state !== 'FULLY_BOOKED') return [];
      if (await this.occupied.partnerDayTaken(b.growth_partner_id, d, b.id)) return [];
      return grid.grid
        .filter((g) => 1 + b.guest_count <= g.cabin.capacityTotal && (!b.needs_screen || g.cabin.hasPresentationScreen))
        .flatMap((g) => g.slots.filter((s) => s.state === 'AVAILABLE').map((s) => ({ date: d, cabinCode: g.cabin.code, cabinName: g.cabin.name, slotCode: s.code, start: s.start, end: s.end })));
    };
    const current = { date: b.date_text, cabinCode: b.cabin_code, slotCode: b.slot_code };
    if (typeof date === 'string' && date) {
      if (!isValidDate(date)) throw new ApiError('INVALID_DATE');
      return { current, guestCount: b.guest_count, needsPresentationScreen: b.needs_screen, date, options: await optionsFor(date) };
    }
    const s = await this.settings.booking();
    const today = istToday(this.clock.now());
    const dates: Array<{ date: string; count: number }> = [];
    for (let i = 0; i <= s.bookingWindowDays && dates.length < 12; i++) {
      const d = addDays(today, i);
      if (d.slice(0, 4) !== b.date_text.slice(0, 4)) continue;
      const n = (await optionsFor(d)).length;
      if (n) dates.push({ date: d, count: n });
    }
    return { current, guestCount: b.guest_count, needsPresentationScreen: b.needs_screen, dates };
  }

  async move(id: string, body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const date = body.date;
    if (!isValidDate(date)) throw new ApiError('INVALID_DATE');
    const cabin = (await this.pool.query('SELECT id, code, capacity_total, has_presentation_screen FROM master.cabins WHERE code = $1 AND is_active', [body.cabinCode])).rows[0];
    const slot = (await this.pool.query(`SELECT id, code FROM master.slots WHERE code = $1 AND is_active`, [body.slotCode])).rows[0];
    if (!cabin || !slot) throw new ApiError('VALIDATION_FAILED', { fields: { cell: 'Pick an available slot' } });
    const f = await this.facts(id);
    if (date.slice(0, 4) !== f.date_text.slice(0, 4)) throw new ApiError('MOVE_ACROSS_YEAR_NOT_SUPPORTED');
    const pre = await this.moveOptions(id, date) as { options: Array<{ cabinCode: string; slotCode: string }> };
    if (!pre.options.some((o) => o.cabinCode === cabin.code && o.slotCode === slot.code)) {
      if (1 + f.guest_count > cabin.capacity_total) throw new ApiError('CABIN_CAPACITY_EXCEEDED', { maxGuests: cabin.capacity_total - 1 });
      if (f.needs_screen && !cabin.has_presentation_screen) throw new ApiError('SPECIAL_REQUIREMENT_NOT_AVAILABLE_IN_CABIN');
      if (await this.occupied.partnerDayTaken(f.growth_partner_id, date, id)) throw new ApiError('ONE_BOOKING_PER_DAY');
      throw new ApiError('SLOT_NOT_AVAILABLE');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const b = await lockBooking(client, id);
      this.checkVersion(b, body);
      if (!MOVABLE.includes(b.status) || this.started(b)) throw new ApiError('INVALID_STATE_TRANSITION');
      const pendingChild = (await client.query(`SELECT 1 FROM booking.bookings WHERE parent_booking_id = $1 AND status = ANY($2::booking.booking_status[])`, [id, PENDING])).rows[0];
      if (pendingChild) throw new ApiError('RESCHEDULE_ALREADY_PENDING');
      await client.query(CELL_LOCK_SQL, [cellKey(date, cabin.code, slot.code)]);
      await client.query(CELL_LOCK_SQL, [partnerDayLockKey(b.growth_partner_id, date)]);
      const now = this.clock.now();
      if (await cellTakenInTx(client, date, cabin.id, slot.id, now)) throw new ApiError('SLOT_NOT_AVAILABLE');
      if (await partnerDayTakenInTx(client, b.growth_partner_id, date, id)) throw new ApiError('ONE_BOOKING_PER_DAY');
      // Old cell released and new cell reserved in ONE update of the booking's own reservation row.
      const moved = await client.query(
        `UPDATE booking.booking_resources SET booking_date = $2, cabin_id = $3, slot_id = $4
          WHERE booking_id = $1 AND active AND resource_type IN ('PRIMARY', 'RESCHEDULE_TARGET') RETURNING id`, [id, date, cabin.id, slot.id]);
      if (!moved.rows[0]) throw new ApiError('INVALID_STATE_TRANSITION');
      const timeChanged = date !== b.date_text || slot.id !== b.slot_id;
      const needsLeader = b.requested_decision_maker !== 'NONE' && timeChanged && ['AWAITING_CONFIRMATION', 'CONFIRMED'].includes(b.status);
      const nextStatus = needsLeader ? 'AWAITING_LEADERSHIP' : b.status;
      await client.query(
        `UPDATE booking.bookings SET booking_date = $2, cabin_id = $3, slot_id = $4, status = $5,
                leadership_decision = CASE WHEN $6 THEN 'PENDING'::booking.leadership_decision ELSE leadership_decision END,
                confirmed_at = CASE WHEN $6 THEN NULL ELSE confirmed_at END, confirmed_by = CASE WHEN $6 THEN NULL ELSE confirmed_by END,
                confirmation_checklist = CASE WHEN $6 THEN NULL ELSE confirmation_checklist END,
                version = version + 1, updated_at = now() WHERE id = $1`,
        [id, date, cabin.id, slot.id, nextStatus, needsLeader]);
      if (needsLeader) {
        // Q8: the pass is revoked now; a NEW pass is issued only when the booking is Confirmed again.
        await revokeActivePass(client, id, 'SENT_BACK_TO_LEADERSHIP', { type: 'STAFF', id: actor.staffId, role: actor.role }, this.audit, now);
        // P7-8: a date or time change on an MD/CEO/BDM booking goes back to the SAME leader for approval.
        await client.query(`INSERT INTO booking.booking_decisions (booking_id, requested_role, decision, decision_at) VALUES ($1, $2, 'PENDING', $3)`,
          [id, b.requested_decision_maker, now]);
      }
      if (nextStatus === 'CONFIRMED') {
        await syncPassWindow(client, id); // same pass; its meeting-day window follows the new date and slot
        const fresh = await lockBooking(client, id);
        const checks = await evaluateChecks(client, fresh, now);
        if (checks.some((c) => !c.passed)) throw new ApiError('CONFIRMATION_CHECK_FAILED', { checks });
      }
      await this.audit.record({ ...this.who(actor, meta), action: 'BOOKING_SLOT_CHANGED', entityType: 'booking', entityId: id,
        before: { date: b.date_text, cabinCode: b.cabin_code, slotCode: b.slot_code, status: b.status },
        after: { date, cabinCode: cabin.code, slotCode: slot.code, status: nextStatus },
        metadata: { referenceId: b.reference_id, leaderApprovalRequired: needsLeader, sameDateAndTime: !timeChanged } }, client);
      await client.query('COMMIT');
      return { status: nextStatus, leaderApprovalRequired: needsLeader };
    } catch (e) {
      await client.query('ROLLBACK');
      if ((e as { code?: string }).code === '23505') throw new ApiError('SLOT_NOT_AVAILABLE');
      throw e;
    } finally {
      client.release();
    }
  }
}

export type { PoolClient };
