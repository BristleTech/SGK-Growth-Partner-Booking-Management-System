import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AuthGuard, RequireActor, RequirePermissions } from '../auth/guards';
import { ApiError } from '../errors/api-error';
import { istToday, isValidDate, weekdayOf } from './business-time';
import { SettingsService } from '../settings/settings.service';
import { AvailabilityService } from './availability.service';
import { Inject } from '@nestjs/common';
import { OCCUPIED_CELLS, OccupiedCellsSource, cellKey } from './occupied-cells';
import { PENDING_STATUSES } from '../bookings/booking-rules';

/** Schema V1.2 §20.7 — Admin cabin calendar, one day, 5 × 7 (Admin only in Phase 4, P4-12 = A). */
@Controller('admin/calendar')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
@RequirePermissions('booking.view.all')
export class AdminCalendarController {
  constructor(
    private readonly availability: AvailabilityService,
    private readonly settings: SettingsService,
    @Inject(OCCUPIED_CELLS) private readonly occupied: OccupiedCellsSource,
  ) {}

  @Get()
  async day(@Query('date') date: string) {
    if (!isValidDate(date)) throw new ApiError('INVALID_DATE');
    const now = this.availability.now();
    const [cabins, slots, holiday] = await Promise.all([this.availability.cabins(), this.availability.slots(), this.availability.holidayOn(date)]);
    const nonWorking = !(await this.workingDays()).includes(weekdayOf(date));
    const base = { date, today: istToday(now), nonBookable: await this.availability.nonBookable() };
    if (nonWorking || holiday) {
      return { ...base, closed: nonWorking ? 'NON_WORKING' : 'HOLIDAY', holidayName: holiday, cabins: cabins.map((c) => ({ code: c.code, name: c.name })), rows: [], summary: null };
    }
    const blocks = new Map((await this.availability.activeBlocks(date)).map((b) => [cellKey(date, b.cabinCode, b.slotCode), b]));
    const occupied = await this.occupied.occupiedOn(date);
    // P5-11: Available, On hold, Pending, Blocked, Past — with Booking Reference and partner name for On hold / Pending.
    const rows = slots.map((sl) => ({
      slot: { code: sl.code, start: sl.start, end: sl.end },
      cells: cabins.map((c) => {
        const k = cellKey(date, c.code, sl.code);
        const block = blocks.get(k);
        const occ = occupied.get(k);
        const past = this.availability.slotStarted(date, sl, now);
        // P6-6: Confirmed has its own state; a suggested slot shows as Pending · suggested slot.
        const suggested = occ?.resourceType === 'ALTERNATIVE';
        const occState = !occ ? null
          : occ.kind === 'HOLD' ? 'ON_HOLD'
          : suggested || (PENDING_STATUSES as readonly string[]).includes(occ.status ?? '') ? 'PENDING'
          : occ.status === 'CONFIRMED' ? 'CONFIRMED' : 'BOOKED';
        const state = block ? 'BLOCKED' : occState ?? (past ? 'PAST' : 'AVAILABLE');
        const booking = occ ? { referenceId: occ.referenceId, partnerName: occ.partnerName, suggestedSlot: suggested } : null;
        return { cabinCode: c.code, state, block: block ?? null, booking, started: past };
      }),
    }));
    const all = rows.flatMap((r) => r.cells);
    return {
      ...base,
      closed: null,
      holidayName: null,
      cabins: cabins.map((c) => ({ code: c.code, name: c.name, capacityTotal: c.capacityTotal, hasPresentationScreen: c.hasPresentationScreen })),
      rows,
      summary: {
        total: all.length,
        available: all.filter((c) => c.state === 'AVAILABLE').length,
        blocked: all.filter((c) => c.state === 'BLOCKED').length,
        past: all.filter((c) => c.state === 'PAST').length,
      },
      bookingSummary: {
        onHold: all.filter((c) => c.state === 'ON_HOLD').length,
        pending: all.filter((c) => c.state === 'PENDING').length,
      },
      confirmedCount: all.filter((c) => c.state === 'CONFIRMED').length,
    };
  }

  private async workingDays(): Promise<string[]> {
    return (await this.settings.booking()).workingDays;
  }
}
