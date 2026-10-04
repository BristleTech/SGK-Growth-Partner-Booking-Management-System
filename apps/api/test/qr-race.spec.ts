import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { QrPassService } from '../src/qr/qr-pass.service';
import { api } from './booking-helpers';
import { TestClock, createStaff, createTestApp, loginStaff } from './helpers';
import { A, confirmed } from './ops-helpers';
import { activePasses, doubleActive, passOf, strayPasses, verify } from './qr-helpers';
import { testPool } from './test-db';
import { Staff, request, staffJars, statusOf } from './workflow-helpers';

/** Phase 8 races. Clock: Tue 5 Jan 2027, 09:00 IST. Dates used: 1–3 Feb 2027. */
describe('Phase 8 — QR pass concurrency: never an active pass on a non-Confirmed booking, never two', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  let admin2: Record<string, string>;
  const clock = new TestClock(new Date('2027-01-05T09:00:00+05:30'));

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
    admin2 = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
  });
  afterEach(async () => {
    expect(await strayPasses(pool)).toBe(0);
    expect(await doubleActive(pool)).toBe(0);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('confirm vs partner cancel at the same moment', async () => {
    const r = await request(app, pool, { date: '2027-02-01', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });
    await Promise.all([A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true }), api(app, r.p.jar).post(`/api/v1/bookings/${r.ref}/cancel`)]);
    const st = (await statusOf(pool, r.id)).status;
    expect((await activePasses(pool, r.id)).filter((x) => x.active).length).toBe(st === 'CONFIRMED' ? 1 : 0);
  });

  it('confirm vs Admin cancel at the same moment', async () => {
    const r = await request(app, pool, { date: '2027-02-01', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'NONE' });
    await Promise.all([A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true }), A(app, admin2).post(`/api/v1/admin/bookings/${r.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' })]);
    const st = (await statusOf(pool, r.id)).status;
    expect((await activePasses(pool, r.id)).filter((x) => x.active).length).toBe(st === 'CONFIRMED' ? 1 : 0);
  });

  it('two confirmations at once give exactly one pass', async () => {
    const r = await request(app, pool, { date: '2027-02-01', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-01', dm: 'NONE' });
    await Promise.all([A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true }), A(app, admin2).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true })]);
    expect(await activePasses(pool, r.id)).toHaveLength(1);
  });

  it('reschedule confirmation vs the partner cancelling the original', async () => {
    const o = await confirmed(app, pool, s, { date: '2027-02-02', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'NONE' });
    const h = await api(app, o.p.jar).post('/api/v1/booking-holds', { date: '2027-02-03', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02' });
    const n = await api(app, o.p.jar).post(`/api/v1/bookings/${o.ref}/reschedule`, { holdId: h.body.holdId });
    const childId = (await pool.query('SELECT id FROM booking.bookings WHERE reference_id = $1', [n.body.referenceId])).rows[0].id;
    await Promise.all([A(app, s.admin).post(`/api/v1/admin/bookings/${childId}/confirm`, { verified: true }), api(app, o.p.jar).post(`/api/v1/bookings/${o.ref}/cancel`)]);
    expect((await activePasses(pool, o.id)).filter((x) => x.active)).toHaveLength(0);
    const child = (await statusOf(pool, childId)).status;
    expect((await activePasses(pool, childId)).filter((x) => x.active).length).toBe(child === 'CONFIRMED' ? 1 : 0);
  });

  it('a move back to the leader vs a scan of the same pass: the scan is VALID before or NOT_ISSUED after, never anything stray', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-02-02', cabinCode: 'CAB-NANDI', slotCode: 'SGK-02', dm: 'CEO' });
    const link = (await passOf(app, r.p.jar, r.ref)).body.link;
    clock.setIst('2027-02-02 10:00');
    const [, v] = await Promise.all([
      A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/change-slot`, { date: '2027-02-02', cabinCode: 'CAB-NANDI', slotCode: 'SGK-07' }),
      verify(app, s.RECEPTION, link),
    ]);
    expect(['VALID', 'QR_NOT_ISSUED']).toContain(v.body.outcome ?? v.body.error.code);
    expect((await verify(app, s.RECEPTION, link)).body.error.code).toBe('QR_NOT_ISSUED');
    clock.setIst('2027-01-05 09:00');
  });

  it('backfill running alongside a confirmation still leaves exactly one pass', async () => {
    const r = await request(app, pool, { date: '2027-02-03', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-03', dm: 'NONE' });
    const svc = app.get(QrPassService);
    await Promise.all([A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true }), svc.backfill(), svc.backfill()]);
    expect((await activePasses(pool, r.id)).filter((x) => x.active)).toHaveLength(1);
  });
});
