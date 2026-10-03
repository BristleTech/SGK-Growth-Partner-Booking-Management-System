import { Module } from '@nestjs/common';
import { AdminCalendarController } from './admin-calendar.controller';
import { AvailabilityController } from './availability.controller';
import { AvailabilityService } from './availability.service';
import { BlocksController } from './blocks.controller';
import { BlocksService } from './blocks.service';
import { BookingSettingsController } from './booking-settings.controller';
import { BookingSettingsService } from './booking-settings.service';
import { CLOCK, systemClock } from './clock';
import { NoBookingsYetOccupiedCells, OCCUPIED_CELLS } from './occupied-cells';

@Module({
  controllers: [AvailabilityController, AdminCalendarController, BlocksController, BookingSettingsController],
  providers: [
    AvailabilityService,
    BlocksService,
    BookingSettingsService,
    { provide: CLOCK, useValue: systemClock },
    // Phase 4: no bookings or holds yet (P4-1 = A). Phase 5 replaces this with booking_resources.
    { provide: OCCUPIED_CELLS, useClass: NoBookingsYetOccupiedCells },
  ],
  exports: [AvailabilityService],
})
export class AvailabilityModule {}
