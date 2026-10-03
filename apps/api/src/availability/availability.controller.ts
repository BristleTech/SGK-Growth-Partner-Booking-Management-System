import { Controller, Get, Inject, Param, Query, UseGuards } from '@nestjs/common';
import { Pool } from 'pg';
import { PartnerContext } from '../auth/auth-context';
import { Auth, AuthGuard, RequireActor } from '../auth/guards';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { ensureActivePartner } from '../partners/active-partner';
import { AvailabilityService } from './availability.service';

/**
 * Schema V1.2 §20.4 — partner availability (APIs only in Phase 4; screens arrive with the Phase 5 booking flow, P4-2 = A).
 * Partners see only AVAILABLE / UNAVAILABLE: never block reasons or other partners' bookings.
 */
@Controller('availability')
@UseGuards(AuthGuard)
@RequireActor('GROWTH_PARTNER')
export class AvailabilityController {
  constructor(private readonly availability: AvailabilityService, @Inject(PG_POOL) private readonly pool: Pool) {}

  private cabinView(c: { code: string; name: string; descriptor: string; capacityTotal: number; hasPresentationScreen: boolean; facilities: string[] }) {
    return {
      code: c.code, name: c.name, descriptor: c.descriptor, capacityTotal: c.capacityTotal, maxGuests: c.capacityTotal - 1,
      hasPresentationScreen: c.hasPresentationScreen, facilities: c.facilities,
    };
  }

  @Get('calendar')
  async calendar(@Auth() auth: PartnerContext, @Query('month') month: string) {
    await ensureActivePartner(this.pool, auth.partnerId);
    return this.availability.monthStates(month, auth.partnerId);
  }

  @Get()
  async day(@Auth() auth: PartnerContext, @Query('date') date: string) {
    await ensureActivePartner(this.pool, auth.partnerId);
    const g = await this.availability.dayGrid(date, auth.partnerId);
    if (g.state === 'OUTSIDE_WINDOW') throw new ApiError('BOOKING_WINDOW_CLOSED');
    return {
      date: g.date,
      state: g.state,
      cabins: g.grid.map((x) => ({ ...this.cabinView(x.cabin), availableSlotCount: x.availableSlotCount, slots: x.slots })),
      nonBookable: await this.availability.nonBookable(),
    };
  }

  @Get(':date/:cabinCode')
  async cabinDay(@Auth() auth: PartnerContext, @Param('date') date: string, @Param('cabinCode') cabinCode: string) {
    await ensureActivePartner(this.pool, auth.partnerId);
    const g = await this.availability.dayGrid(date, auth.partnerId);
    if (g.state === 'OUTSIDE_WINDOW') throw new ApiError('BOOKING_WINDOW_CLOSED');
    const x = g.grid.find((r) => r.cabin.code === cabinCode);
    if (!x) throw new ApiError('NOT_FOUND');
    return { date: g.date, state: g.state, cabin: { ...this.cabinView(x.cabin), availableSlotCount: x.availableSlotCount, slots: x.slots } };
  }
}
