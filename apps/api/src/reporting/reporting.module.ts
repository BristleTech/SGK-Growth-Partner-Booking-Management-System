import { Module } from '@nestjs/common';
import { AvailabilityModule } from '../availability/availability.module';
import { AuditViewerService } from './audit-viewer.service';
import { DashboardService } from './dashboard.service';
import { ReportingController } from './reporting.controller';
import { ReportsService } from './reports.service';
import { SystemHealthService } from './system-health.service';

@Module({ imports: [AvailabilityModule], controllers: [ReportingController], providers: [ReportsService, DashboardService, AuditViewerService, SystemHealthService] })
export class ReportingModule {}
