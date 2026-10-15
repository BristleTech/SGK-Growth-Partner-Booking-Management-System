import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { BookingSettings, SettingsService } from '../settings/settings.service';
import { addDays, daysInMonth, istInstant, istToday, isValidDate, weekdayOf } from './business-time';
import { CLOCK, Clock } from './clock';
import { OCCUPIED_CELLS, OccupiedCell, OccupiedCellsSource, cellKey } from './occupied-cells';

export type DateState = 'AVAILABLE' | 'FULLY_BOOKED' | 'HOLIDAY' | 'NON_WORKING' | 'OUTSIDE_WINDOW' | 'ALREADY_BOOKED_BY_YOU';
export type SlotState = 'AVAILABLE' | 'UNAVAILABLE' | 'HELD_BY_YOU';

export interface CabinRow {
  id: string;
  code: string;
  name: string;
  descriptor: string;
  capacityTotal: number;
  hasPresentationScreen: boolean;
  facilities: string[];
}
export interface SlotRow {
  id: string;
  code: string;
  start: string;
  end: string;
}
export interface ActiveBlock {
  id: string;
  cabinCode: string;
  slotCode: string;
  reasonCode: string;
  reasonLabel: string;
  note: string | null;
  createdByName: string;
  createdAt: string;
}

/**
 * The availability engine (TS §13, Schema V1.2 §9). The server alone decides availability, in IST (C12).
 * A cell is AVAILABLE only when: working day, not a holiday, inside the booking window, minimum notice met,
 * no active Admin block, and not occupied by a booking or hold (empty until Phase 5 — P4-1 = A).
 */
@Injectable()
export class AvailabilityService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(OCCUPIED_CELLS) private readonly occupied: OccupiedCellsSource,
    private readonly settings: SettingsService,
  ) {}

  now(): Date {
    return this.clock.now();
  }

  async cabins(): Promise<CabinRow[]> {
    const { rows } = await this.pool.query(
      `SELECT id, code, name, descriptor, capacity_total, has_presentation_screen, facilities FROM master.cabins WHERE is_active ORDER BY display_order`,
    );
    return rows.map((r) => ({
      id: r.id, code: r.code, name: r.name, descriptor: r.descriptor, capacityTotal: r.capacity_total,
      hasPresentationScreen: r.has_presentation_screen, facilities: r.facilities,
    }));
  }

  async slots(): Promise<SlotRow[]> {
    const { rows } = await this.pool.query(
      `SELECT id, code, to_char(start_time, 'HH24:MI') AS s, to_char(end_time, 'HH24:MI') AS e FROM master.slots WHERE is_active ORDER BY display_order`,
    );
    return rows.map((r) => ({ id: r.id, code: r.code, start: r.s, end: r.e }));
  }

  async nonBookable() {
    const { rows } = await this.pool.query(
      `SELECT label, to_char(start_time, 'HH24:MI') AS s, to_char(end_time, 'HH24:MI') AS e FROM master.non_bookable_periods ORDER BY start_time`,
    );
    return rows.map((r) => ({ label: r.label, start: r.s, end: r.e }));
  }

  async holidayOn(date: string): Promise<string | null> {
    const { rows } = await this.pool.query('SELECT name FROM master.holidays WHERE holiday_date = $1', [date]);
    return rows[0]?.name ?? null;
  }

  async activeBlocks(date: string): Promise<ActiveBlock[]> {
    const { rows } = await this.pool.query(
      `SELECT b.id, c.code AS cabin, s.code AS slot, b.reason_code, coalesce(o.label, b.reason_code) AS reason_label, b.reason_note,
              u.full_name, b.created_at
         FROM booking.cabin_blocks b
         JOIN master.cabins c ON c.id = b.cabin_id
         JOIN master.slots s ON s.id = b.slot_id
         JOIN identity.staff_users u ON u.id = b.created_by
         LEFT JOIN master.reference_options o ON o.list_key = 'BLOCK_REASON' AND o.code = b.reason_code
        WHERE b.booking_date = $1 AND b.released_at IS NULL`,
      [date],
    );
    return rows.map((r) => ({
      id: r.id, cabinCode: r.cabin, slotCode: r.slot, reasonCode: r.reason_code, reasonLabel: r.reason_label,
      note: r.reason_note, createdByName: r.full_name, createdAt: r.created_at.toISOString(),
    }));
  }

  /** Whole-day state before looking at individual cells. */
  dayClosure(date: string, s: BookingSettings, holiday: string | null, now: Date): Exclude<DateState, 'AVAILABLE' | 'FULLY_BOOKED'> | null {
    const today = istToday(now);
    if (date < today || date > addDays(today, s.bookingWindowDays)) return 'OUTSIDE_WINDOW';
    if (!s.workingDays.includes(weekdayOf(date))) return 'NON_WORKING';
    if (holiday) return 'HOLIDAY';
    return null;
  }

  /** Minimum notice: a slot can still be booked only if it starts at least N minutes from now (N = 0: until it starts). */
  slotOpenForBooking(date: string, slot: SlotRow, s: BookingSettings, now: Date): boolean {
    const startsIn = istInstant(date, slot.start).getTime() - now.getTime();
    return startsIn > 0 && startsIn >= s.minimumNoticeMinutes * 60_000;
  }

  slotStarted(date: string, slot: SlotRow, now: Date): boolean {
    return istInstant(date, slot.start).getTime() <= now.getTime();
  }

  /**
   * Every cell of one date with its partner-facing state. With a viewing partner, their own unexpired hold shows as
   * HELD_BY_YOU and, if one-booking-per-day applies and they already have a booking that day, the date shows
   * ALREADY_BOOKED_BY_YOU with no bookable cells (C48, P5-3).
   */
  async dayGrid(date: string, viewerPartnerId?: string, opts: { ignoreResourceId?: string; excludeBookingId?: string } = {}) {
    if (!isValidDate(date)) throw new ApiError('INVALID_DATE');
    const now = this.now();
    const [s, cabins, slots, holiday] = await Promise.all([this.settings.booking(), this.cabins(), this.slots(), this.holidayOn(date)]);
    const closure = this.dayClosure(date, s, holiday, now);
    const blocked = new Set((closure ? [] : await this.activeBlocks(date)).map((b) => cellKey(date, b.cabinCode, b.slotCode)));
    const occupied = closure ? new Map() : await this.occupied.occupiedOn(date);
    const dayTaken = !closure && viewerPartnerId ? await this.occupied.partnerDayTaken(viewerPartnerId, date, opts.excludeBookingId ?? null) : false;
    return this.computeDay({ date, now, s, cabins, slots, holiday, closure, blocked, occupied, dayTaken, viewerPartnerId, ignoreResourceId: opts.ignoreResourceId });
  }

  /** The cell and date rules, shared unchanged by dayGrid and the batched month calendar (Phase 12, D-06). */
  private computeDay(x: {
    date: string; now: Date; s: BookingSettings; cabins: CabinRow[]; slots: SlotRow[]; holiday: string | null;
    closure: DateState | null; blocked: Set<string>; occupied: Map<string, OccupiedCell>; dayTaken: boolean; viewerPartnerId?: string; ignoreResourceId?: string;
  }) {
    const { date, now, s, cabins, slots, holiday, closure, blocked, occupied, dayTaken, viewerPartnerId } = x;
    const grid = cabins.map((c) => {
      const cells = slots.map((sl) => {
        const k = cellKey(date, c.code, sl.code);
        const open = !closure && !dayTaken && this.slotOpenForBooking(date, sl, s, now) && !blocked.has(k);
        const found = occupied.get(k);
        const occ = found && x.ignoreResourceId && found.resourceId === x.ignoreResourceId ? undefined : found;
        const mine = occ?.kind === 'HOLD' && viewerPartnerId && occ.partnerId === viewerPartnerId;
        const state: SlotState = open && !occ ? 'AVAILABLE' : open && mine ? 'HELD_BY_YOU' : 'UNAVAILABLE';
        return { code: sl.code, start: sl.start, end: sl.end, state };
      });
      return { cabin: c, slots: cells, availableSlotCount: cells.filter((y) => y.state !== 'UNAVAILABLE').length };
    });
    const free = grid.reduce((n, g) => n + g.availableSlotCount, 0);
    const state: DateState = closure ?? (dayTaken ? 'ALREADY_BOOKED_BY_YOU' : free === 0 ? 'FULLY_BOOKED' : 'AVAILABLE');
    return { date, state, holidayName: holiday, grid, availableCount: free };
  }

  /**
   * Month calendar. Phase 12 (D-06): the month's settings, cabins, slots, holidays, blocks, occupied cells and the
   * partner's taken days are loaded ONCE, then each day goes through the same computeDay rules as dayGrid.
   * Falls back to per-day loading when the occupied-cells source has no batch methods.
   */
  async monthStates(month: unknown, viewerPartnerId?: string) {
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ApiError('INVALID_DATE');
    const days = daysInMonth(month);
    const src = this.occupied;
    if (!src.occupiedBetween || (viewerPartnerId && !src.partnerDaysTaken)) {
      const out: Array<{ date: string; state: DateState }> = [];
      for (const d of days) out.push({ date: d, state: (await this.dayGrid(d, viewerPartnerId)).state });
      return out;
    }
    const from = days[0];
    const to = days[days.length - 1];
    const now = this.now();
    const [s, cabins, slots] = await Promise.all([this.settings.booking(), this.cabins(), this.slots()]);
    const holidays = new Map((await this.pool.query(`SELECT holiday_date::text AS d, name FROM master.holidays WHERE holiday_date BETWEEN $1 AND $2`, [from, to])).rows
      .map((r) => [r.d as string, r.name as string]));
    const blocked = new Set((await this.pool.query(
      `SELECT b.booking_date::text AS d, c.code AS cabin, s.code AS slot FROM booking.cabin_blocks b JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id
        WHERE b.booking_date BETWEEN $1 AND $2 AND b.released_at IS NULL`, [from, to])).rows.map((r) => cellKey(r.d, r.cabin, r.slot)));
    const occupied = await src.occupiedBetween(from, to);
    const taken = viewerPartnerId && src.partnerDaysTaken ? await src.partnerDaysTaken(viewerPartnerId, from, to) : new Set<string>();
    return days.map((date) => {
      const holiday = holidays.get(date) ?? null;
      const closure = this.dayClosure(date, s, holiday, now);
      const dayTaken = !closure && !!viewerPartnerId && taken.has(date);
      return { date, state: this.computeDay({ date, now, s, cabins, slots, holiday, closure, blocked, occupied, dayTaken, viewerPartnerId }).state };
    });
  }
}
