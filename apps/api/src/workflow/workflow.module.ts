import { Module } from '@nestjs/common';
import { AvailabilityModule } from '../availability/availability.module';
import { AdminBookingsService } from './admin-bookings.service';
import { AlternativeService } from './alternative.service';
import { LeadershipService } from './leadership.service';
import { AdminBookingsController, LeadershipController, PartnerAlternativeController } from './workflow.controllers';

@Module({
  imports: [AvailabilityModule],
  controllers: [AdminBookingsController, LeadershipController, PartnerAlternativeController],
  providers: [AdminBookingsService, LeadershipService, AlternativeService],
  exports: [AdminBookingsService],
})
export class WorkflowModule {}
