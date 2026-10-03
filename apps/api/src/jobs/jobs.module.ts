import { Module } from '@nestjs/common';
import { CLOCK, systemClock } from '../availability/clock';
import { JobsService } from './jobs.service';

@Module({ providers: [JobsService, { provide: CLOCK, useValue: systemClock }], exports: [JobsService] })
export class JobsModule {}
