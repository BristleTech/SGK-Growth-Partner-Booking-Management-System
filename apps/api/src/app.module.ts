import { Module } from '@nestjs/common';
import { PlatformModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { AvailabilityModule } from './availability/availability.module';
import { BookingsModule } from './bookings/bookings.module';
import { WorkflowModule } from './workflow/workflow.module';
import { OperationsModule } from './operations/operations.module';
import { QrModule } from './qr/qr.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ReceptionModule } from './reception/reception.module';
import { ReportingModule } from './reporting/reporting.module';
import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health/health.controller';
import { HealthService } from './health/health.service';
import { FilesModule } from './files/files.module';
import { MasterDataModule } from './master-data/master-data.module';
import { PartnersModule } from './partners/partners.module';
import { StaffModule } from './staff/staff.module';
import { SecurityModule } from './security/rate-limit';
import { PrmModule } from './prm/prm.module';
import { RecycleBinModule } from './recycle-bin/recycle-bin.module';
import { IrmModule } from './irm/irm.module';

@Module({
  imports: [ConfigModule, DatabaseModule, PlatformModule, SecurityModule, FilesModule, MasterDataModule, AuthModule, StaffModule, PartnersModule, AvailabilityModule, BookingsModule, WorkflowModule, OperationsModule, QrModule, NotificationsModule, ReceptionModule, ReportingModule, PrmModule, IrmModule, RecycleBinModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class AppModule {}
