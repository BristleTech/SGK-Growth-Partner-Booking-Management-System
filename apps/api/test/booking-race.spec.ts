import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { activePartner, api, bookingBody } from './booking-helpers';
import { TestClock, createStaff, createTestApp, loginStaff } from './helpers';
import { testPool } from './test-db';

/** "Two people booking the same slot at once: only one wins" (Control Sheet Phase 5, PRD §10, AC-14). Date used: 4 Nov 2026. */
describe('Phase 5 — concurrency: one Date + Cabin + Slot, one winner', () => {
  let app: INestApplication;
  let pool: Pool;
  const clock = new TestClock(new Date('2026-10-05T09:00:00+05:30'));
  const date = '2026-11-04';

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('ten partners holding the same cell at the same moment: exactly one hold succeeds', async () => {
    const partners = await Promise.all(Array.from({ length: 10 }, () => activePartner(app, pool)));
    const results = await Promise.all(partners.map((p) => api(app, p.jar).post('/api/v1/booking-holds', { date, cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01' })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'SLOT_NOT_AVAILABLE')).toBe(true);
  });

  it('the same hold submitted twice at once creates exactly one booking', async () => {
    const p = await activePartner(app, pool);
    const hold = await api(app, p.jar).post('/api/v1/booking-holds', { date, cabinCode: 'CAB-NANDI', slotCode: 'SGK-01' });
    const body = bookingBody(hold.body.holdId, { date });
    const [a, b] = await Promise.all([api(app, p.jar).post('/api/v1/bookings', body), api(app, p.jar).post('/api/v1/bookings', body)]);
    expect([a.status, b.status].filter((s) => s === 201)).toHaveLength(1);
    const n = await pool.query(`SELECT count(*)::int AS n FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id WHERE booking_date = $1 AND c.code = 'CAB-NANDI'`, [date]);
    expect(n.rows[0].n).toBe(1);
  });

  it('an Admin block and a partner hold racing for one cell: exactly one wins', async () => {
    const admin = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
    const p = await activePartner(app, pool);
    const [blk, hold] = await Promise.all([
      api(app, admin).post('/api/v1/admin/cabin-blocks', { date, cabinCode: 'CAB-VAJRA', slotCode: 'SGK-01', reasonCode: 'CLEANING' }),
      api(app, p.jar).post('/api/v1/booking-holds', { date, cabinCode: 'CAB-VAJRA', slotCode: 'SGK-01' }),
    ]);
    expect([blk.status, hold.status].filter((s) => s === 201)).toHaveLength(1);
  });

  it('the database itself refuses a second active resource on the same cell', async () => {
    const r = (await pool.query(
      `SELECT r.booking_date, r.cabin_id, r.slot_id, r.hold_owner_gp_id FROM booking.booking_resources r JOIN master.cabins c ON c.id = r.cabin_id
        WHERE r.active AND r.booking_date = $1 AND c.code = 'CAB-LOTUS' LIMIT 1`, [date],
    )).rows[0];
    await expect(pool.query(
      `INSERT INTO booking.booking_resources (hold_owner_gp_id, booking_date, cabin_id, slot_id, resource_type, hold_expires_at) VALUES ($1, $2, $3, $4, 'REVIEW_HOLD', now() + interval '1 hour')`,
      [r.hold_owner_gp_id, r.booking_date, r.cabin_id, r.slot_id],
    )).rejects.toThrow(/ux_booking_resources_active_key/);
  });
});
