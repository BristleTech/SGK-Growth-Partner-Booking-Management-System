import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PlatformModule } from '../src/audit/audit.module';
import { CLOCK, systemClock } from '../src/availability/clock';
import { ConfigModule } from '../src/config/config.module';
import { DatabaseModule } from '../src/database/database.module';
import { QrPassService } from '../src/qr/qr-pass.service';

@Module({ imports: [ConfigModule, DatabaseModule, PlatformModule], providers: [QrPassService, { provide: CLOCK, useValue: systemClock }] })
class BackfillModule {}

/**
 * P6-8 / Phase 8: issue QR passes for upcoming CONFIRMED bookings that have none.
 * Safe to run more than once. Prints counts only — never tokens.
 */
async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(BackfillModule, { logger: ['error', 'warn'] });
  const r = await app.get(QrPassService).backfill();
  console.log(`QR backfill: issued ${r.issued}, skipped ${r.skipped}.`);
  await app.close();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
