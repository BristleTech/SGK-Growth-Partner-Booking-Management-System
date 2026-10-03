import { Module } from '@nestjs/common';
import { AdminCalendarController } from './admin-calendar.controller';
import { AvailabilityController } from './availability.controller';
import { AvailabilityService } from './availability.service';
import { BlocksController } from './blocks.controller';
import { BlocksService } from './blocks.service';
import { BookingSettingsController } from './booking-settings.controller';
import { BookingSettingsService } from './booking-settings.service';
import { CLOCK, systemClock } from './clock';
import { OCCUPIED_CELLS } from './occupied-cells';
import { BookingResourcesOccupiedCells } from '../bookings/booking-occupied-cells';

@Module({
  controllers: [AvailabilityController, AdminCalendarController, BlocksController, BookingSettingsController],
  providers: [
    AvailabilityService,
    BlocksService,
    BookingSettingsService,
    { provide: CLOCK, useValue: systemClock },
    // Phase 5 connects bookings and holds (booking.booking_resources) — the Phase 4 input is no longer empty (P4-1 = A).
    { provide: OCCUPIED_CELLS, useClass: BookingResourcesOccupiedCells },
  ],
  exports: [AvailabilityService, OCCUPIED_CELLS, CLOCK],
})
export class AvailabilityModule {}
