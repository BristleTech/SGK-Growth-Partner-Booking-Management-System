import { Module } from '@nestjs/common';
import { AvailabilityModule } from '../availability/availability.module';
import { ReceptionController } from './reception.controller';
import { ReceptionService } from './reception.service';

@Module({ imports: [AvailabilityModule], controllers: [ReceptionController], providers: [ReceptionService] })
export class ReceptionModule {}
