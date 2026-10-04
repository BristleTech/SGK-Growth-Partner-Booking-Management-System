import { Module } from '@nestjs/common';
import { AvailabilityModule } from '../availability/availability.module';
import { BookingsModule } from '../bookings/bookings.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { AdminOperationsService } from './admin-operations.service';
import { GuestsService } from './guests.service';
import { AdminOperationsController, PartnerRescheduleController } from './operations.controllers';
import { RescheduleService } from './reschedule.service';
import { StaffHoldsService } from './staff-holds.service';

@Module({
  imports: [AvailabilityModule, BookingsModule, WorkflowModule],
  controllers: [AdminOperationsController, PartnerRescheduleController],
  providers: [AdminOperationsService, GuestsService, RescheduleService, StaffHoldsService],
})
export class OperationsModule {}
