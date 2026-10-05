import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor, RequirePermissions } from '../auth/guards';
import { ReceptionService } from './reception.service';

/** Schema V1.2 §20.9 — Reception (Admin and Reception). R1: checkin.create; R2: booking.no_show / meeting.complete. */
@Controller('reception')
@UseGuards(AuthGuard)
@RequireActor('STAFF')
export class ReceptionController {
  constructor(private readonly svc: ReceptionService) {}

  @Get('today')
  @RequirePermissions('checkin.create')
  today(@Query('date') date: string) {
    return this.svc.today(date);
  }

  @Get('bookings/search')
  @RequirePermissions('checkin.create')
  search(@Query('q') q: string, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.svc.search(q, a, m);
  }

  @Get('bookings/:id')
  @RequirePermissions('checkin.create')
  view(@Param('id') id: string) {
    return this.svc.view(id);
  }

  @Get('bookings/:id/check-in-details')
  @RequirePermissions('checkin.create')
  details(@Param('id') id: string) {
    return this.svc.checkInDetails(id);
  }

  @Post('bookings/:id/check-in')
  @HttpCode(200)
  @RequirePermissions('checkin.create')
  checkIn(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.svc.checkIn(id, body ?? {}, a, m);
  }

  @Post('bookings/:id/no-show')
  @HttpCode(200)
  @RequirePermissions('booking.no_show')
  noShow(@Param('id') id: string, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.svc.noShow(id, a, m);
  }

  @Post('bookings/:id/complete')
  @HttpCode(200)
  @RequirePermissions('meeting.complete')
  complete(@Param('id') id: string, @Body() body: Record<string, unknown>, @Auth() a: StaffContext, @Meta() m: RequestMeta) {
    return this.svc.complete(id, body ?? {}, a, m);
  }
}
