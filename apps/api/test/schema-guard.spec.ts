import { Pool } from 'pg';
import { migrate } from '../scripts/migrate';
import { BOOKING_RESOURCE_KEY_FIELDS } from '../src/master-data/booking-resource-key';
import { testDatabaseUrl, testPool } from './test-db';

describe('Phase 1 schema guards (PostgreSQL)', () => {
  let pool: Pool;
  beforeAll(() => {
    pool = testPool();
  });
  afterAll(() => pool.end());

  it('contains no leader-room tables, columns or resources (C30)', async () => {
    const { rows } = await pool.query(
      `SELECT table_schema, table_name, column_name FROM information_schema.columns
        WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
          AND (table_name ILIKE '%leader%' OR column_name ILIKE '%leader%' OR table_name ILIKE '%room%' OR column_name ILIKE '%room%')`,
    );
    expect(rows).toEqual([]);
  });

  it('contains only the Phase 1–4 tables — no booking_resources or other lock tables yet (P2-9, P3-18, P4-1)', async () => {
    const { rows } = await pool.query(
      `SELECT table_schema || '.' || table_name AS t FROM information_schema.tables
        WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1`,
    );
    expect(rows.map((r) => r.t)).toEqual([
      'booking.cabin_blocks',
      'identity.otp_challenges',
      'identity.permissions',
      'identity.role_permissions',
      'identity.roles',
      'identity.sessions',
      'identity.staff_user_roles',
      'identity.staff_users',
      'master.cabins',
      'master.categories',
      'master.holidays',
      'master.non_bookable_periods',
      'master.reference_options',
      'master.slots',
      'partner.growth_partners',
      'partner.kyc_documents',
      'platform.audit_events',
      'platform.system_settings',
      'public.schema_migrations',
    ]);
  });

  it('defines Date + Cabin + Slot as the one and only booking-resource key', () => {
    expect([...BOOKING_RESOURCE_KEY_FIELDS]).toEqual(['bookingDate', 'cabinCode', 'slotCode']);
  });

  it('re-running the migrations changes nothing', async () => {
    expect(await migrate(testDatabaseUrl(), () => undefined)).toEqual([]);
  });
});
