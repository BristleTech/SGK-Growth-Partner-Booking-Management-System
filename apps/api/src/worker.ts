import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PlatformModule } from './audit/audit.module';
import { ConfigModule } from './config/config.module';
import { DatabaseModule, PG_POOL } from './database/database.module';
import { startJobsRunner } from './jobs/jobs-runner';
import { JobsModule } from './jobs/jobs.module';
import { JobsService } from './jobs/jobs.service';
import { IrmJobsService } from './jobs/irm-jobs.service';
import { RecycleBinJobModule } from './recycle-bin/recycle-bin.module';
import { RecycleBinService } from './recycle-bin/recycle-bin.service';
import { NotificationsCoreModule } from './notifications/notifications.module';
import { NotificationDispatcher } from './notifications/notification-dispatcher';

@Module({ imports: [ConfigModule, DatabaseModule, PlatformModule, JobsModule, NotificationsCoreModule, RecycleBinJobModule] })
class WorkerModule {}

/** Background worker process (TS §30): runs independently of any browser or API request. */
async function main(): Promise<void> {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) throw new Error('REDIS_URL is not set');
  const app = await NestFactory.createApplicationContext(WorkerModule);
  const runner = await startJobsRunner(app.get(JobsService), redisUrl, {}, app.get(NotificationDispatcher), app.get(PG_POOL), app.get(IrmJobsService), app.get(RecycleBinService));
  const stop = async () => {
    await runner.close();
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
