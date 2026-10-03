import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { PartnerContext, RequestMeta, StaffContext } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { AdminBookingsService } from './admin-bookings.service';
import { AlternativeService } from './alternative.service';
import { LeadershipService } from './leadership.service';

/** Schema V1.2 §20.7 — Admin Booking Requests (P6-1 = A: list, detail, send to leader, confirm, reject only). */
@Controller('admin/bookings')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
export class AdminBookingsController {
  constructor(private readonly svc: AdminBookingsService) {}

  @Get()
  @RequirePermissions('booking.view.all')
  list(@Query() q: Record<string, unknown>) {
    return this.svc.list(q);
  }

  @Get(':id')
  @RequirePermissions('booking.view.all')
  detail(@Param('id') id: string) {
    return this.svc.detail(id);
  }

  @Post(':id/route')
  @HttpCode(200)
  @RequirePermissions('booking.route')
  route(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.svc.route(id, body ?? {}, a, m);
  }

  @Get(':id/confirmation-check')
  @RequirePermissions('booking.confirm')
  check(@Param('id') id: string) {
    return this.svc.confirmationCheck(id);
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @RequirePermissions('booking.confirm')
  confirm(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.svc.confirm(id, body ?? {}, a, m);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermissions('booking.reject')
  reject(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.svc.reject(id, body ?? {}, a, m);
  }
}

/** Schema V1.2 §20.6 — leadership (MD / CEO / BDM, own role only) + the suggestion-options API (P6-4). */
@Controller('leadership')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
@RequirePermissions('booking.view.routed')
export class LeadershipController {
  constructor(private readonly svc: LeadershipService) {}

  @Get('requests')
  inbox(@Auth() a: StaffContext) {
    return this.svc.inbox(a);
  }

  @Get('for-information')
  info(@Auth() a: StaffContext) {
    return this.svc.forInformation(a);
  }

  @Get('requests/:id')
  detail(@Param('id') id: string, @Auth() a: StaffContext) {
    return this.svc.detail(id, a);
  }

  @Post('requests/:id/approve')
  @HttpCode(200)
  approve(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.svc.approve(id, body ?? {}, a, m);
  }

  @Post('requests/:id/reject')
  @HttpCode(200)
  reject(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.svc.reject(id, body ?? {}, a, m);
  }

  @Get('requests/:id/suggestion-options')
  options(@Param('id') id: string, @Query('date') date: string, @Auth() a: StaffContext) {
    return this.svc.suggestionOptions(id, date, a);
  }

  @Post('requests/:id/suggest-slot')
  @HttpCode(200)
  suggest(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.svc.suggest(id, body ?? {}, a, m);
  }
}

/** Schema V1.2 §20.5 — the partner's answer to a suggested slot. */
@Controller('bookings')
@UseGuards(AuthGuard)
@RequireActor('GROWTH_PARTNER')
export class PartnerAlternativeController {
  constructor(private readonly svc: AlternativeService) {}

  @Post(':referenceId/alternative/accept')
  @HttpCode(200)
  accept(@Param('referenceId') ref: string, @Auth() a: PartnerContext, @Meta() m: RequestMeta) {
    return this.svc.accept(a.partnerId, ref, m);
  }

  @Post(':referenceId/alternative/decline')
  @HttpCode(200)
  decline(@Param('referenceId') ref: string, @Auth() a: PartnerContext, @Meta() m: RequestMeta) {
    return this.svc.decline(a.partnerId, ref, m);
  }
}
