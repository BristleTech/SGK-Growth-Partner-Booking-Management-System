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
          AND (table_name ILIKE '%leader%' OR table_name ILIKE '%room%' OR column_name ILIKE '%room%'
               OR (column_name ILIKE '%leader%' AND column_name <> 'leadership_decision'))`,
      // "leadership_decision" (who approves, C30) is allowed; nothing that models a leader room or leader resource is.
    );
    expect(rows).toEqual([]);
  });

  it('contains only the Phase 1–11 tables — booking_resources is the single lock table (P2-9, P3-18, P4-1)', async () => {
    const { rows } = await pool.query(
      `SELECT table_schema || '.' || table_name AS t FROM information_schema.tables
        WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY 1`,
    );
    expect(rows.map((r) => r.t)).toEqual([
      'booking.booking_decisions',
      'booking.booking_guests',
      'booking.booking_references',
      'booking.booking_resources',
      'booking.booking_special_requirements',
      'booking.bookings',
      'booking.cabin_blocks',
      'booking.check_ins',
      'booking.meeting_outcomes',
      'booking.qr_passes',
      'guest.guests',
      'identity.demo_login', // 0074: app reviewers' demo login (code hash + expiry)
      'identity.otp_challenges',
      'identity.permissions',
      'identity.role_permissions',
      'identity.roles',
      'identity.sessions',
      'identity.staff_password_resets',
      'identity.staff_user_permissions', // PRM extra actions per staff member (2026-12)
      'identity.staff_user_roles',
      'identity.staff_users',
      'irm.approvals', // IRM Layer 3 investor portal (2026-12)
      'irm.contact_changes',
      'irm.development_phases',
      'irm.files',
      'irm.holding_transfers',
      'irm.holdings',
      'irm.investor_bank',
      'irm.investor_bank_history',
      'irm.investors',
      'irm.job_marks',
      'irm.material_arrivals',
      'irm.media',
      'irm.media_chunks',
      'irm.milestone_approvals',
      'irm.milestone_date_requests',
      'irm.milestones',
      'irm.payouts',
      'irm.phases',
      'irm.project_managers',
      'irm.project_settings',
      'irm.quality_records',
      'irm.reminders_sent',
      'irm.request_messages',
      'irm.requests',
      'irm.return_holds',
      'irm.site_updates',
      'irm.stage_overrides',
      'irm.template_milestones',
      'irm.template_phases',
      'irm.templates',
      'master.cabins',
      'master.categories',
      'master.holidays',
      'master.non_bookable_periods',
      'master.reference_options',
      'master.slots',
      'partner.growth_partners',
      'partner.kyc_documents',
      'partner.registration_details', // registration form V2 (2026-12)
      'platform.audit_events',
      'platform.job_runs',
      'platform.notification_attempts',
      'platform.notification_templates',
      'platform.notifications',
      'platform.system_settings',
      'prm.appointments', // PRM Layer 2 (2026-12)
      'prm.co_investors',
      'prm.commission_slabs',
      'prm.commissions',
      'prm.consent_codes',
      'prm.deal_events',
      'prm.deals',
      'prm.files',
      'prm.gpi_details',
      'prm.gpl_details',
      'prm.investment_returns',
      'prm.investment_stages',
      'prm.kyc_checks',
      'prm.landowner_payouts',
      'prm.legal_checks',
      'prm.milestones',
      'prm.money_events',
      'prm.offices',
      'prm.partner_bank',
      'prm.partner_nominee',
      'prm.partner_preferences',
      'prm.project_returns',
      'prm.project_stages',
      'prm.projects',
      'prm.stage_marks',
      'prm.suggestion_options',
      'public.schema_migrations',
      'reporting.booking_facts', // Phase 11 read-only reporting views (TS §41: reporting kept separate)
      'reporting.decision_facts',
      'reporting.exit_facts',
    ]);
  });

  it('has exactly one active-resource lock index, on Date + Cabin + Slot (single key)', async () => {
    const { rows } = await pool.query(
      `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'booking' AND indexdef ILIKE '%UNIQUE%' AND indexdef ILIKE '%booking_resources%' AND indexname NOT LIKE '%_pkey'`,
    );
    expect(rows.map((r) => r.indexname)).toEqual(['ux_booking_resources_active_key']);
    expect(rows[0].indexdef).toMatch(/\(booking_date, cabin_id, slot_id\) WHERE active/);
  });

  it('defines Date + Cabin + Slot as the one and only booking-resource key', () => {
    expect([...BOOKING_RESOURCE_KEY_FIELDS]).toEqual(['bookingDate', 'cabinCode', 'slotCode']);
  });

  it('re-running the migrations changes nothing', async () => {
    expect(await migrate(testDatabaseUrl(), () => undefined)).toEqual([]);
  });
});
