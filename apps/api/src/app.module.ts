import { Module } from '@nestjs/common';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health/health.controller';
import { MasterDataModule } from './master-data/master-data.module';

@Module({
  imports: [DatabaseModule, MasterDataModule],
  controllers: [HealthController],
})
export class AppModule {}
