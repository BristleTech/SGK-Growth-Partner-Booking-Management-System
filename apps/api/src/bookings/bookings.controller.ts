import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { PartnerContext, RequestMeta } from '../auth/auth-context';
import { Auth, AuthGuard, Meta, RequireActor } from '../auth/guards';
import { BookingsService } from './bookings.service';
import { HoldsService } from './holds.service';

/** Schema V1.2 §20.4–§20.5 — review holds and partner bookings (own bookings only). */
@Controller()
@UseGuards(AuthGuard)
@RequireActor('GROWTH_PARTNER')
export class BookingsController {
  constructor(private readonly holds: HoldsService, private readonly bookings: BookingsService) {}

  @Post('booking-holds')
  @HttpCode(201)
  hold(@Auth() auth: PartnerContext, @Body() body: Record<string, unknown>) {
    return this.holds.create(auth.partnerId, body ?? {});
  }

  @Delete('booking-holds/:id')
  @HttpCode(204)
  async releaseHold(@Auth() auth: PartnerContext, @Param('id') id: string): Promise<void> {
    await this.holds.release(auth.partnerId, id);
  }

  @Post('bookings')
  @HttpCode(201)
  submit(@Auth() auth: PartnerContext, @Body() body: Record<string, unknown>, @Meta() meta: RequestMeta) {
    return this.bookings.submit(auth.partnerId, body ?? {}, meta);
  }

  @Get('bookings')
  list(@Auth() auth: PartnerContext) {
    return this.bookings.list(auth.partnerId);
  }

  @Get('bookings/:referenceId')
  detail(@Auth() auth: PartnerContext, @Param('referenceId') ref: string) {
    return this.bookings.detail(auth.partnerId, ref);
  }

  @Post('bookings/:referenceId/cancel')
  @HttpCode(200)
  cancel(@Auth() auth: PartnerContext, @Param('referenceId') ref: string, @Meta() meta: RequestMeta) {
    return this.bookings.cancel(auth.partnerId, ref, meta);
  }
}
