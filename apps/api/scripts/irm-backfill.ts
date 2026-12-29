import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool } from 'pg';
import { PlatformModule } from '../src/audit/audit.module';
import { AuditService } from '../src/audit/audit.service';
import { ConfigModule } from '../src/config/config.module';
import { DatabaseModule, PG_POOL } from '../src/database/database.module';
import { createInvestorAccounts } from '../src/irm/irm-accounts';

@Module({ imports: [ConfigModule, DatabaseModule, PlatformModule] })
class BackfillModule {}

/**
 * IRM (Layer 3): investor accounts for investments that reached the Advance before IRM existed. One account per PAN;
 * each accepted co-investor becomes a holding. No message is sent (the notifications module is not loaded): Admin sends
 * each welcome from Investor 360 when ready. Safe to run more than once.
 *
 *   npm run irm:backfill            → shows what would be made, changes nothing
 *   npm run irm:backfill -- --apply → makes the accounts
 */
async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const app = await NestFactory.createApplicationContext(BackfillModule, { logger: ['error', 'warn'] });
  const pool = app.get<Pool>(PG_POOL);
  const audit = app.get(AuditService);
  const deals = (await pool.query(
    `SELECT id, deal_code FROM prm.deals WHERE deal_type = 'GPI' AND status IN ('ADVANCE_DONE', 'AGREEMENT_DONE', 'CLOSED', 'COMMISSION_PAID') ORDER BY deal_code`)).rows;
  let created = 0;
  let linked = 0;
  const skipped: string[] = [];
  for (const d of deals) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const r = await createInvestorAccounts(c, audit, d.id, { actorType: 'SYSTEM_JOB', actorId: null }, { ip: null, userAgent: 'irm-backfill', requestId: null }, { welcome: false });
      await c.query(apply ? 'COMMIT' : 'ROLLBACK');
      created += r.created.length;
      linked += r.linked.length;
      for (const s of r.skipped) skipped.push(`${d.deal_code}: ${s.name} — ${s.reason}`);
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }
  console.log(`${apply ? 'Done' : 'Dry run (nothing saved; add --apply)'}: ${deals.length} investments checked, ${created} new accounts, ${linked} investments added to existing accounts.`);
  if (skipped.length) console.log(`Skipped (fix the details in PRM, then run again):\n  ${skipped.join('\n  ')}`);
  await app.close();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
