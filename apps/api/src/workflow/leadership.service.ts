import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { AvailabilityService } from '../availability/availability.service';
import { addDays, istInstant, istToday, isValidDate } from '../availability/business-time';
import { CLOCK, Clock } from '../availability/clock';
import { OCCUPIED_CELLS, OccupiedCellsSource, cellKey } from '../availability/occupied-cells';
import { CELL_LOCK_SQL, cellTakenInTx, partnerDayLockKey, partnerDayTakenInTx } from '../bookings/booking-rules';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { SettingsService } from '../settings/settings.service';
import { bookingHistory, bookingView } from './booking-view';
import { LEADER_ROLES, lockBooking, optionalNote, rejectionText, releaseAll, restoreOriginalIfReschedule } from './workflow-common';

/**
 * Leadership (PRD §15–§17, §20; TS §11, §17): MD → MD only, CEO → CEO only, BDM → BDM only.
 * The acting leader comes from the login role, never from the request. A leader is an approver, never a booking resource (C30).
 */
@Injectable()
export class LeadershipService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(OCCUPIED_CELLS) private readonly occupied: OccupiedCellsSource,
    private readonly availability: AvailabilityService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  /** Role and permission check: the leader's own role, with that role's decide permission. */
  role(actor: StaffContext): 'MD' | 'CEO' | 'BDM' {
    const r = actor.role as 'MD' | 'CEO' | 'BDM';
    if (!LEADER_ROLES.includes(r) || !actor.permissions.includes(`leadership.${r.toLowerCase()}.decide`)) throw new ApiError('FORBIDDEN');
    return r;
  }

  private meta(actor: StaffContext, meta: RequestMeta) {
    return { category: 'BUSINESS' as const, actorType: 'STAFF' as const, actorId: actor.staffId, actorRole: actor.role, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
  }

  private async rows(where: string, args: unknown[]) {
    const { rows } = await this.pool.query(
      `SELECT b.id, b.reference_id, b.status, b.leadership_decision, b.booking_date::text AS date, c.name AS cabin, s.code AS slot_code,
              to_char(s.start_time, 'HH24:MI') AS start, to_char(s.end_time, 'HH24:MI') AS "end", p.full_name AS partner, b.guest_count,
              o.label AS purpose, b.routed_at
         FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id
         JOIN partner.growth_partners p ON p.id = b.growth_partner_id
         LEFT JOIN master.reference_options o ON o.list_key = 'MEETING_PURPOSE' AND o.code = b.purpose_code
        WHERE ${where} ORDER BY b.booking_date, s.start_time LIMIT 200`, args);
    return rows.map((r) => ({
      id: r.id, referenceId: r.reference_id, status: r.status, leadershipDecision: r.leadership_decision, date: r.date, cabin: r.cabin,
      slot: { code: r.slot_code, start: r.start, end: r.end }, partnerName: r.partner, guestCount: r.guest_count, purpose: r.purpose,
      routedAt: r.routed_at ? r.routed_at.toISOString() : null,
    }));
  }

  async inbox(actor: StaffContext) {
    const role = this.role(actor);
    return {
      role,
      waiting: await this.rows(`b.status = 'AWAITING_LEADERSHIP' AND b.requested_decision_maker = $1`, [role]),
      history: await this.rows(`b.requested_decision_maker = $1 AND b.routed_at IS NOT NULL AND b.status <> 'AWAITING_LEADERSHIP'`, [role]),
    };
  }

  /** PRD §16 / V0.5: "No specific person" meetings that SGK confirmed, today onwards — read-only for every leader. */
  async forInformation(actor: StaffContext) {
    this.role(actor);
    return { items: await this.rows(`b.requested_decision_maker = 'NONE' AND b.booking_date >= $1::date AND b.status IN ('CONFIRMED', 'CHECKED_IN', 'COMPLETED')`, [istToday(this.clock.now())]) };
  }

  async detail(id: string, actor: StaffContext) {
    const role = this.role(actor);
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const b = (await this.pool.query('SELECT requested_decision_maker AS dm, status, routed_at FROM booking.bookings WHERE id = $1', [id])).rows[0];
    if (!b) throw new ApiError('NOT_FOUND');
    const info = b.dm === 'NONE' && ['CONFIRMED', 'CHECKED_IN', 'COMPLETED'].includes(b.status);
    if (!(b.dm === role && b.routed_at) && !info) throw new ApiError('UNAUTHORIZED_LEADERSHIP_ACTION');
    return { ...(await bookingView(this.pool, id, 'LEADER')), canDecide: b.dm === role && b.status === 'AWAITING_LEADERSHIP', readOnly: info, history: await bookingHistory(this.pool, id) };
  }

  /** Locks the booking and enforces: own role, Awaiting leadership (PRD §15). */
  private async lockOwn(client: import('pg').PoolClient, id: string, role: string) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const b = await lockBooking(client, id);
    if (b.requested_decision_maker !== role) throw new ApiError('UNAUTHORIZED_LEADERSHIP_ACTION');
    if (b.status !== 'AWAITING_LEADERSHIP') throw new ApiError('INVALID_STATE_TRANSITION');
    return b;
  }

  async approve(id: string, body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    const role = this.role(actor);
    const note = optionalNote(body);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const b = await this.lockOwn(client, id, role);
      const now = this.clock.now();
      await client.query(`UPDATE booking.bookings SET status = 'AWAITING_CONFIRMATION', leadership_decision = 'APPROVED', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await client.query(`INSERT INTO booking.booking_decisions (booking_id, requested_role, decision, decision_by, decision_at, note) VALUES ($1, $2, 'APPROVED', $3, $4, $5)`,
        [id, role, actor.staffId, now, note]);
      await this.audit.record({ ...this.meta(actor, meta), action: 'LEADERSHIP_APPROVED', entityType: 'booking', entityId: id,
        before: { status: b.status }, after: { status: 'AWAITING_CONFIRMATION', leadershipDecision: 'APPROVED' }, metadata: { referenceId: b.reference_id, note } }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return this.detail(id, actor);
  }

  async reject(id: string, body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    const role = this.role(actor);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const reason = await rejectionText(client, body);
      const b = await this.lockOwn(client, id, role);
      const now = this.clock.now();
      await client.query(
        `UPDATE booking.bookings SET status = 'REJECTED', leadership_decision = 'REJECTED', rejected_at = $2, rejected_by = $3, rejection_reason = $4,
                rejection_reason_code = $5, rejected_by_role = $6, version = version + 1, updated_at = now() WHERE id = $1`,
        [id, now, actor.staffId, reason.text, reason.code, role]);
      await releaseAll(client, id, 'REJECTED', now);
      await restoreOriginalIfReschedule(client, id, this.audit, 'REJECTED');
      await client.query(`INSERT INTO booking.booking_decisions (booking_id, requested_role, decision, decision_by, decision_at, reason) VALUES ($1, $2, 'REJECTED', $3, $4, $5)`,
        [id, role, actor.staffId, now, reason.text]);
      await this.audit.record({ ...this.meta(actor, meta), action: 'LEADERSHIP_REJECTED', entityType: 'booking', entityId: id,
        before: { status: b.status }, after: { status: 'REJECTED', leadershipDecision: 'REJECTED' }, metadata: { referenceId: b.reference_id, reasonCode: reason.code, reason: reason.text } }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return this.detail(id, actor);
  }

  /** Booking facts needed to filter suggestions: guests, Surya-only requirements, partner, original slot. */
  private async suggestionFacts(id: string) {
    const b = (await this.pool.query(
      `SELECT b.id, b.growth_partner_id, b.guest_count, b.requested_decision_maker, b.status, b.booking_date::text AS date, to_char(s.start_time, 'HH24:MI') AS start,
              EXISTS (SELECT 1 FROM booking.booking_special_requirements r JOIN master.reference_options o ON o.list_key = 'SPECIAL_REQUIREMENT' AND o.code = r.requirement_code
                       WHERE r.booking_id = b.id AND o.requires_presentation_screen) AS needs_screen
         FROM booking.bookings b JOIN master.slots s ON s.id = b.slot_id WHERE b.id = $1`, [id])).rows[0];
    if (!b) throw new ApiError('NOT_FOUND');
    return b;
  }

  /**
   * P6-4: only bookable GP cabin/date/slot options that already satisfy Phase 4 availability (window, notice, working day,
   * holiday, blocks, bookings and holds), head-count, one booking per day (P6-5) and the Surya-only rule (C50 interim).
   * Without a date: the next bookable dates with their option counts.
   */
  async suggestionOptions(id: string, date: unknown, actor: StaffContext) {
    const role = this.role(actor);
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const b = await this.suggestionFacts(id);
    if (b.requested_decision_maker !== role) throw new ApiError('UNAUTHORIZED_LEADERSHIP_ACTION');
    if (b.status !== 'AWAITING_LEADERSHIP') throw new ApiError('INVALID_STATE_TRANSITION');
    const optionsFor = async (d: string) => {
      const grid = await this.availability.dayGrid(d);
      if (grid.state !== 'AVAILABLE' && grid.state !== 'FULLY_BOOKED') return [];
      if (await this.occupied.partnerDayTaken(b.growth_partner_id, d, b.id)) return [];
      return grid.grid
        .filter((g) => 1 + b.guest_count <= g.cabin.capacityTotal && (!b.needs_screen || g.cabin.hasPresentationScreen))
        .flatMap((g) => g.slots.filter((s) => s.state === 'AVAILABLE').map((s) => ({ date: d, cabinCode: g.cabin.code, cabinName: g.cabin.name, slotCode: s.code, start: s.start, end: s.end })));
    };
    if (typeof date === 'string' && date) {
      if (!isValidDate(date)) throw new ApiError('INVALID_DATE');
      return { date, needsPresentationScreen: b.needs_screen, options: await optionsFor(date) };
    }
    const s = await this.settings.booking();
    const today = istToday(this.clock.now());
    const dates: Array<{ date: string; count: number }> = [];
    for (let i = 0; i <= s.bookingWindowDays && dates.length < 12; i++) {
      const d = addDays(today, i);
      const n = (await optionsFor(d)).length;
      if (n) dates.push({ date: d, count: n });
    }
    return { needsPresentationScreen: b.needs_screen, dates };
  }

  /** T5: suggest another GP cabin slot; both slots held; expiry = earliest of 24 h / original start / suggested start (C43). */
  async suggest(id: string, body: Record<string, unknown>, actor: StaffContext, meta: RequestMeta) {
    const role = this.role(actor);
    const note = optionalNote(body);
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const date = body.date;
    if (!isValidDate(date)) throw new ApiError('INVALID_DATE');
    const cabin = (await this.pool.query('SELECT id, code, capacity_total, has_presentation_screen FROM master.cabins WHERE code = $1 AND is_active', [body.cabinCode])).rows[0];
    const slot = (await this.pool.query(`SELECT id, code, to_char(start_time, 'HH24:MI') AS start FROM master.slots WHERE code = $1 AND is_active`, [body.slotCode])).rows[0];
    if (!cabin || !slot) throw new ApiError('VALIDATION_FAILED', { fields: { cell: 'Pick an available slot' } });
    // Pre-check with the Phase 4 engine (window, notice, working day, holiday, block, booked) before taking a connection.
    const pre = await this.suggestionOptions(id, date, actor);
    const offered = (pre as { options: Array<{ cabinCode: string; slotCode: string }> }).options.some((o) => o.cabinCode === cabin.code && o.slotCode === slot.code);
    const facts = await this.suggestionFacts(id);
    if (!offered) {
      if (1 + facts.guest_count > cabin.capacity_total) throw new ApiError('CABIN_CAPACITY_EXCEEDED', { maxGuests: cabin.capacity_total - 1 });
      if (facts.needs_screen && !cabin.has_presentation_screen) throw new ApiError('SPECIAL_REQUIREMENT_NOT_AVAILABLE_IN_CABIN');
      if (await this.occupied.partnerDayTaken(facts.growth_partner_id, date, id)) throw new ApiError('ONE_BOOKING_PER_DAY');
      throw new ApiError('SLOT_NOT_AVAILABLE');
    }
    const hours = (await this.pool.query(`SELECT value FROM platform.system_settings WHERE key = 'alternative_hold_hours'`)).rows[0]?.value ?? 24;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const b = await this.lockOwn(client, id, role);
      await client.query(CELL_LOCK_SQL, [cellKey(date, cabin.code, slot.code)]);
      await client.query(CELL_LOCK_SQL, [partnerDayLockKey(b.growth_partner_id, date)]);
      const now = this.clock.now();
      if (await cellTakenInTx(client, date, cabin.id, slot.id, now)) throw new ApiError('SLOT_NOT_AVAILABLE');
      if (await partnerDayTakenInTx(client, b.growth_partner_id, date, id)) throw new ApiError('ONE_BOOKING_PER_DAY');
      const expires = new Date(Math.min(
        now.getTime() + Number(hours) * 3_600_000,
        istInstant(b.date_text, b.slot_start).getTime(),
        istInstant(date, slot.start).getTime(),
      ));
      await client.query(
        `INSERT INTO booking.booking_resources (booking_id, booking_date, cabin_id, slot_id, resource_type) VALUES ($1, $2, $3, $4, 'ALTERNATIVE')`,
        [id, date, cabin.id, slot.id]);
      await client.query(`UPDATE booking.bookings SET status = 'NEW_SLOT_SUGGESTED', leadership_decision = 'NEW_SLOT_SUGGESTED', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await client.query(
        `INSERT INTO booking.booking_decisions (booking_id, requested_role, decision, decision_by, decision_at, suggested_booking_date, suggested_cabin_id, suggested_slot_id,
                alternative_hold_expires_at, note) VALUES ($1, $2, 'NEW_SLOT_SUGGESTED', $3, $4, $5, $6, $7, $8, $9)`,
        [id, role, actor.staffId, now, date, cabin.id, slot.id, expires, note]);
      await this.audit.record({ ...this.meta(actor, meta), action: 'LEADERSHIP_SUGGESTED_SLOT', entityType: 'booking', entityId: id,
        before: { status: b.status }, after: { status: 'NEW_SLOT_SUGGESTED', suggested: { date, cabinCode: cabin.code, slotCode: slot.code }, expiresAt: expires.toISOString() },
        metadata: { referenceId: b.reference_id, note } }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      if ((e as { code?: string }).code === '23505') throw new ApiError('SLOT_NOT_AVAILABLE');
      throw e;
    } finally {
      client.release();
    }
    return this.detail(id, actor);
  }
}
