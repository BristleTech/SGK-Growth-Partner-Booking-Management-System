import { Module } from '@nestjs/common';
import { CLOCK, systemClock } from '../availability/clock';
import { IrmJobsService } from './irm-jobs.service';
import { JobsService } from './jobs.service';

@Module({ providers: [JobsService, IrmJobsService, { provide: CLOCK, useValue: systemClock }], exports: [JobsService, IrmJobsService] })
export class JobsModule {}
