import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { TestClock, createStaff, createTestApp, loginStaff } from './helpers';
import { testPool } from './test-db';
import { Staff, activeResources, request, staffJars, statusOf } from './workflow-helpers';
import { A, activePartner, confirmed, manual, patch, version } from './ops-helpers';

/** Phase 7 races. Clock: Mon 16 Nov 2026, 09:00 IST. Dates used: 9–16 Dec 2026. */
describe('Phase 7 — concurrency: one outcome for every simultaneous Admin operation', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  let admin2: Record<string, string>;
  const clock = new TestClock(new Date('2026-11-16T09:00:00+05:30'));
  const ok = (rs: Array<{ status: number }>) => rs.filter((r) => r.status === 200 || r.status === 201).length;
  const P = (jar: Record<string, string>) => A(app, jar);

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
    admin2 = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('Admin cancel vs leader approve: one consistent outcome', async () => {
    const r = await request(app, pool, { date: '2026-12-09', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'CEO' });
    await P(s.admin).post(`/api/v1/admin/bookings/${r.id}/route`);
    const [c, a] = await Promise.all([
      P(s.admin).post(`/api/v1/admin/bookings/${r.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' }),
      P(s.CEO).post(`/api/v1/leadership/requests/${r.id}/approve`),
    ]);
    const st = (await statusOf(pool, r.id)).status;
    expect(c.status).toBe(200); // cancel is allowed from Awaiting leadership and from Awaiting confirmation
    expect(st).toBe('CANCELLED');
    expect([200, 409]).toContain(a.status);
    expect(await activeResources(pool, r.id)).toEqual([]);
  });

  it('Admin cancel vs partner accepting a suggested slot: one consistent outcome', async () => {
    const r = await request(app, pool, { date: '2026-12-09', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'MD' });
    await P(s.admin).post(`/api/v1/admin/bookings/${r.id}/route`);
    await P(s.MD).post(`/api/v1/leadership/requests/${r.id}/suggest-slot`, { date: '2026-12-09', cabinCode: 'CAB-NANDI', slotCode: 'SGK-02' });
    const [c, a] = await Promise.all([
      P(s.admin).post(`/api/v1/admin/bookings/${r.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' }),
      P(r.p.jar).post(`/api/v1/bookings/${r.ref}/alternative/accept`),
    ]);
    const st = (await statusOf(pool, r.id)).status;
    expect(c.status).toBe(200);
    expect(st).toBe('CANCELLED');
    expect([200, 409, 410]).toContain(a.status);
    expect(await activeResources(pool, r.id)).toEqual([]);
  });

  it('Admin cancel vs Admin confirm: one consistent outcome', async () => {
    const r = await request(app, pool, { date: '2026-12-09', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-01', dm: 'NONE' });
    const [c, f] = await Promise.all([
      P(s.admin).post(`/api/v1/admin/bookings/${r.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' }),
      P(admin2).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true }),
    ]);
    const st = (await statusOf(pool, r.id)).status;
    expect(c.status).toBe(200);
    expect(st).toBe('CANCELLED');
    expect([200, 409]).toContain(f.status);
    expect(await activeResources(pool, r.id)).toEqual([]);
  });

  it('two Admins editing the same version: exactly one edit is saved', async () => {
    const r = await request(app, pool, { date: '2026-12-10', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });
    const v = await version(pool, r.id);
    const [x, y] = await Promise.all([
      patch(app, s.admin, `/api/v1/admin/bookings/${r.id}`, { version: v, agenda: 'First admin agenda text that is longer than fifty characters.' }),
      patch(app, admin2, `/api/v1/admin/bookings/${r.id}`, { version: v, agenda: 'Second admin agenda text that is longer than fifty characters.' }),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    expect((await version(pool, r.id))).toBe(v + 1);
  });

  it('cabin/slot move vs another partner\'s hold on the target cell: exactly one wins', async () => {
    const r = await confirmed(app, pool, s, { date: '2026-12-10', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'NONE' });
    const other = await activePartner(app, pool);
    const [m, h] = await Promise.all([
      P(s.admin).post(`/api/v1/admin/bookings/${r.id}/change-slot`, { date: '2026-12-10', cabinCode: 'CAB-SURYA', slotCode: 'SGK-06' }),
      P(other.jar).post('/api/v1/booking-holds', { date: '2026-12-10', cabinCode: 'CAB-SURYA', slotCode: 'SGK-06' }),
    ]);
    expect(ok([m, h])).toBe(1);
  });

  it('reschedule vs another booking for the target cell: exactly one wins', async () => {
    const o = await confirmed(app, pool, s, { date: '2026-12-11', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });
    const h1 = await P(o.p.jar).post('/api/v1/booking-holds', { date: '2026-12-14', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-02' });
    const other = await activePartner(app, pool);
    // the other partner can't hold a held cell; race the reschedule submission against an Admin manual hold for that cell
    const [r, m] = await Promise.all([
      P(o.p.jar).post(`/api/v1/bookings/${o.ref}/reschedule`, { holdId: h1.body.holdId }),
      P(s.admin).post('/api/v1/admin/booking-holds', { partnerId: other.id, date: '2026-12-14', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-02' }),
    ]);
    expect(r.status).toBe(201);
    expect(m.status).toBe(409);
  });

  it('confirming the new booking vs the partner cancelling the original: consistent end state', async () => {
    const o = await confirmed(app, pool, s, { date: '2026-12-11', cabinCode: 'CAB-NANDI', slotCode: 'SGK-03', dm: 'NONE' });
    const h = await P(o.p.jar).post('/api/v1/booking-holds', { date: '2026-12-15', cabinCode: 'CAB-NANDI', slotCode: 'SGK-03' });
    const n = await P(o.p.jar).post(`/api/v1/bookings/${o.ref}/reschedule`, { holdId: h.body.holdId });
    const childId = (await pool.query('SELECT id FROM booking.bookings WHERE reference_id = $1', [n.body.referenceId])).rows[0].id;
    await Promise.all([
      P(s.admin).post(`/api/v1/admin/bookings/${childId}/confirm`, { verified: true }),
      P(o.p.jar).post(`/api/v1/bookings/${o.ref}/cancel`),
    ]);
    const orig = (await statusOf(pool, o.id)).status;
    const child = (await statusOf(pool, childId)).status;
    expect([['RESCHEDULED', 'CONFIRMED'], ['CANCELLED', 'CANCELLED']]).toContainEqual([orig, child]);
    expect((await activeResources(pool, o.id)).length).toBe(0);
    expect((await activeResources(pool, childId)).length).toBe(child === 'CONFIRMED' ? 1 : 0);
  });

  it('two reschedules of one original at the same moment: only one is created', async () => {
    const o = await confirmed(app, pool, s, { date: '2026-12-12', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-03', dm: 'NONE' });
    const partnerId = (await pool.query('SELECT growth_partner_id FROM booking.bookings WHERE id = $1', [o.id])).rows[0].growth_partner_id;
    const hp = await P(o.p.jar).post('/api/v1/booking-holds', { date: '2026-12-14', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-04' });
    const ha = await P(s.admin).post('/api/v1/admin/booking-holds', { partnerId, date: '2026-12-15', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-05' });
    const [x, y] = await Promise.all([
      P(o.p.jar).post(`/api/v1/bookings/${o.ref}/reschedule`, { holdId: hp.body.holdId }),
      P(s.admin).post(`/api/v1/admin/bookings/${o.id}/reschedule`, { holdId: ha.body.holdId }),
    ]);
    expect(ok([x, y])).toBe(1);
    const n = await pool.query(`SELECT count(*)::int AS n FROM booking.bookings WHERE parent_booking_id = $1`, [o.id]);
    expect(n.rows[0].n).toBe(1);
  });

  it('manual booking vs a partner hold on the same cell: exactly one wins', async () => {
    const p = await activePartner(app, pool);
    const q = await activePartner(app, pool);
    const [m, h] = await Promise.all([
      manual(app, s, p.id, '2026-12-16', 'CAB-SURYA', 'SGK-07'),
      P(q.jar).post('/api/v1/booking-holds', { date: '2026-12-16', cabinCode: 'CAB-SURYA', slotCode: 'SGK-07' }),
    ]);
    expect(ok([m.hold, h])).toBe(1);
  });

  it('keeps the integrity rules at zero (DI-01, DI-09, DI-12, DI-13, DI-18, DI-20)', async () => {
    const q = async (sql: string) => Number((await pool.query(sql)).rows[0].n);
    expect(await q(`SELECT count(*) AS n FROM (SELECT 1 FROM booking.booking_resources WHERE active GROUP BY booking_date, cabin_id, slot_id HAVING count(*) > 1) x`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.bookings WHERE reference_year <> extract(year FROM booking_date)`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.booking_resources r JOIN booking.bookings b ON b.id = r.booking_id WHERE r.active AND b.status IN ('REJECTED', 'CANCELLED', 'DECLINED', 'EXPIRED', 'RESCHEDULED')`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id WHERE 1 + b.guest_count > c.capacity_total`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.bookings b WHERE b.guest_count <> (SELECT count(*) FROM booking.booking_guests g WHERE g.booking_id = b.id)`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.bookings o LEFT JOIN booking.bookings c ON c.id = o.rescheduled_to_booking_id
      WHERE o.status = 'RESCHEDULED' AND (c.id IS NULL OR c.status NOT IN ('CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'NO_SHOW', 'RESCHEDULED'))`)).toBe(0);
  });
});
