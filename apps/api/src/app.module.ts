import { Module } from '@nestjs/common';
import { PlatformModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { ConfigModule } from './config/config.module';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health/health.controller';
import { MasterDataModule } from './master-data/master-data.module';
import { StaffModule } from './staff/staff.module';

@Module({
  imports: [ConfigModule, DatabaseModule, PlatformModule, MasterDataModule, AuthModule, StaffModule],
  controllers: [HealthController],
})
export class AppModule {}
