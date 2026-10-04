import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { PartnerContext, RequestMeta, StaffContext } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { AvailabilityService } from '../availability/availability.service';
import { BookingsService } from '../bookings/bookings.service';
import { ApiError } from '../errors/api-error';
import { ensureActivePartner } from '../partners/active-partner';
import { AdminBookingsService } from '../workflow/admin-bookings.service';
import { AdminOperationsService } from './admin-operations.service';
import { GuestsService } from './guests.service';
import { RescheduleService } from './reschedule.service';
import { StaffHoldsService } from './staff-holds.service';
import { Inject } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { UUID_RE } from '../common/crypto';

/** Phase 7 Admin operations (Schema V1.2 §20.7). Admin only through the existing permissions. */
@Controller('admin')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
export class AdminOperationsController {
  constructor(
    private readonly ops: AdminOperationsService,
    private readonly holds: StaffHoldsService,
    private readonly bookings: BookingsService,
    private readonly reschedule: RescheduleService,
    private readonly admin: AdminBookingsService,
    private readonly availability: AvailabilityService,
    private readonly guests: GuestsService,
    @Inject(PG_POOL) private readonly pool: Pool,
  ) {}

  @Post('bookings/:id/cancel')
  @HttpCode(200)
  @RequirePermissions('booking.cancel')
  async cancel(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    await this.ops.cancel(id, body ?? {}, a, m);
    return this.admin.detail(id);
  }

  @Patch('bookings/:id')
  @RequirePermissions('booking.modify')
  async edit(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    await this.ops.edit(id, body ?? {}, a, m);
    return this.admin.detail(id);
  }

  @Get('bookings/:id/move-options')
  @RequirePermissions('booking.modify')
  moveOptions(@Param('id') id: string, @Query('date') date: string) {
    return this.ops.moveOptions(id, date);
  }

  @Post('bookings/:id/change-slot')
  @HttpCode(200)
  @RequirePermissions('booking.modify')
  async move(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    const r = await this.ops.move(id, body ?? {}, a, m);
    return { ...(await this.admin.detail(id)), leaderApprovalRequired: r.leaderApprovalRequired };
  }

  /** Partner-aware availability for manual booking and Admin reschedule: exactly what the partner would see. */
  @Get('partner-availability/calendar')
  @RequirePermissions('booking.create')
  async calendar(@Query('partnerId') partnerId: string, @Query('month') month: string) {
    await this.activePartner(partnerId);
    return this.availability.monthStates(month, partnerId);
  }

  @Get('partner-availability')
  @RequirePermissions('booking.create')
  async day(@Query('partnerId') partnerId: string, @Query('date') date: string) {
    await this.activePartner(partnerId);
    const g = await this.availability.dayGrid(date, partnerId);
    return {
      date: g.date, state: g.state,
      cabins: g.grid.map((x) => ({ code: x.cabin.code, name: x.cabin.name, descriptor: x.cabin.descriptor, capacityTotal: x.cabin.capacityTotal,
        maxGuests: x.cabin.capacityTotal - 1, hasPresentationScreen: x.cabin.hasPresentationScreen, facilities: x.cabin.facilities,
        availableSlotCount: x.availableSlotCount, slots: x.slots })),
      nonBookable: await this.availability.nonBookable(),
    };
  }

  private async activePartner(partnerId: unknown) {
    if (typeof partnerId !== 'string' || !UUID_RE.test(partnerId)) throw new ApiError('VALIDATION_FAILED', { fields: { partnerId: 'Choose a Growth Partner' } });
    await ensureActivePartner(this.pool, partnerId);
  }

  @Post('booking-holds')
  @HttpCode(201)
  @RequirePermissions('booking.create')
  hold(@Body() body: Record<string, unknown>, @Auth() a: StaffContext) {
    return this.holds.create(a, body ?? {});
  }

  @Delete('booking-holds/:id')
  @HttpCode(204)
  @RequirePermissions('booking.create')
  async release(@Param('id') id: string, @Auth() a: StaffContext): Promise<void> {
    await this.holds.release(a, id);
  }

  /** P7-1/P7-3 = A: manual booking for an ACTIVE partner, the partner's rules, starts Under review. */
  @Post('bookings/manual')
  @HttpCode(201)
  @RequirePermissions('booking.create')
  async manual(@Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    const partnerId = body?.partnerId;
    await this.activePartner(partnerId);
    const r = await this.bookings.submit(partnerId as string, body ?? {}, m, a);
    const id = (await this.pool.query('SELECT id FROM booking.bookings WHERE reference_id = $1', [r.referenceId])).rows[0].id;
    return this.admin.detail(id);
  }

  /** P7-9 = B: Admin reschedules on behalf of the partner (permission: booking.modify). */
  @Post('bookings/:id/reschedule')
  @HttpCode(201)
  @RequirePermissions('booking.modify')
  async rescheduleForPartner(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    const r = await this.reschedule.create(id, body?.holdId, { kind: 'STAFF', staff: a }, m);
    return this.admin.detail(r.id);
  }

  @Get('guests')
  @RequirePermissions('guest.view.all')
  guestList(@Query('q') q: string) {
    return this.guests.list(q);
  }

  @Get('guests/:id')
  @RequirePermissions('guest.view.all')
  guest(@Param('id') id: string) {
    return this.guests.detail(id);
  }
}

/** P7-9 = B: the partner reschedules their own Confirmed booking (V0.5). */
@Controller('bookings')
@UseGuards(AuthGuard)
@RequireActor('GROWTH_PARTNER')
export class PartnerRescheduleController {
  constructor(private readonly reschedule: RescheduleService, private readonly bookings: BookingsService) {}

  @Post(':referenceId/reschedule')
  @HttpCode(201)
  async create(@Param('referenceId') ref: string, @Body() body: Record<string, unknown>, @Auth() a: PartnerContext, @Meta() m: RequestMeta) {
    const id = await this.reschedule.originalIdForPartner(a.partnerId, ref);
    const r = await this.reschedule.create(id, body?.holdId, { kind: 'PARTNER', partnerId: a.partnerId }, m);
    return this.bookings.detail(a.partnerId, r.referenceId);
  }
}
