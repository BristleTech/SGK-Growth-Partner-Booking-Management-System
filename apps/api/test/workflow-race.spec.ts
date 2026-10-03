import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../src/audit/audit.service';
import { JobsService } from '../src/jobs/jobs.service';
import { activePartner, api } from './booking-helpers';
import { TestClock, createTestApp } from './helpers';
import { testPool } from './test-db';
import { Staff, activeResources, request, staffJars, statusOf } from './workflow-helpers';

/** Phase 6 races. Clock: Mon 5 Oct 2026, 09:00 IST. Dates used: 20 Oct 2026 and 5 Oct 2026 (slot-start race). */
describe('Phase 6 — concurrency: one outcome for every simultaneous action', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  let jobs: JobsService;
  const clock = new TestClock(new Date('2026-10-05T09:00:00+05:30'));
  const A = (jar: Record<string, string>) => api(app, jar);
  const D = '2026-10-20';
  const routed = async (o: Parameters<typeof request>[2]) => {
    const r = await request(app, pool, o);
    await A(s.admin).post(`/api/v1/admin/bookings/${r.id}/route`);
    return r;
  };
  const ok = (rs: Array<{ status: number }>) => rs.filter((r) => r.status === 200 || r.status === 201).length;

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
    jobs = new JobsService(pool, clock, app.get(AuditService));
  });
  beforeEach(() => clock.setIst('2026-10-05 09:00'));
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('the same leader approving twice at once: exactly one decision', async () => {
    const r = await routed({ date: D, cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'CEO' });
    const res = await Promise.all([1, 2, 3].map(() => A(s.CEO).post(`/api/v1/leadership/requests/${r.id}/approve`)));
    expect(ok(res)).toBe(1);
    expect((await pool.query(`SELECT count(*)::int AS n FROM booking.booking_decisions WHERE booking_id = $1 AND decision = 'APPROVED'`, [r.id])).rows[0].n).toBe(1);
  });

  it('two leaders acting on one MD request at once: only the MD can', async () => {
    const r = await routed({ date: D, cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'MD' });
    const [md, ceo, bdm] = await Promise.all([s.MD, s.CEO, s.BDM].map((j) => A(j).post(`/api/v1/leadership/requests/${r.id}/approve`)));
    expect([md.status, ceo.status, bdm.status]).toEqual([200, 403, 403]);
  });

  it('Admin confirming twice at once: exactly one confirmation and one audit record', async () => {
    const r = await request(app, pool, { date: D, cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'NONE' });
    const res = await Promise.all([1, 2].map(() => A(s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true })));
    expect(ok(res)).toBe(1);
    expect((await pool.query(`SELECT count(*)::int AS n FROM platform.audit_events WHERE entity_id = $1 AND action = 'BOOKING_CONFIRMED'`, [r.id])).rows[0].n).toBe(1);
  });

  it('Admin confirms while the partner withdraws: exactly one wins and the cell state matches', async () => {
    const r = await request(app, pool, { date: D, cabinCode: 'CAB-NANDI', slotCode: 'SGK-02', dm: 'NONE' });
    const [c, w] = await Promise.all([
      A(s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true }),
      A(r.p.jar).post(`/api/v1/bookings/${r.ref}/cancel`),
    ]);
    const st = (await statusOf(pool, r.id)).status;
    if (c.status === 200 && w.status === 200) {
      // confirmation first, then the partner cancelled the confirmed booking (allowed until the slot starts)
      expect(st).toBe('CANCELLED');
    } else {
      expect(ok([c, w])).toBe(1);
    }
    expect((await activeResources(pool, r.id)).length).toBe(st === 'CANCELLED' ? 0 : 1);
  });

  it('accept and decline at the same moment: exactly one answer counts', async () => {
    const r = await routed({ date: D, cabinCode: 'CAB-VAJRA', slotCode: 'SGK-01', dm: 'BDM' });
    await A(s.BDM).post(`/api/v1/leadership/requests/${r.id}/suggest-slot`, { date: D, cabinCode: 'CAB-VAJRA', slotCode: 'SGK-05' });
    const [a, d] = await Promise.all([
      A(r.p.jar).post(`/api/v1/bookings/${r.ref}/alternative/accept`),
      A(r.p.jar).post(`/api/v1/bookings/${r.ref}/alternative/decline`),
    ]);
    expect(ok([a, d])).toBe(1);
    const st = (await statusOf(pool, r.id)).status;
    expect(st).toBe(a.status === 200 ? 'AWAITING_CONFIRMATION' : 'DECLINED');
    expect((await activeResources(pool, r.id)).length).toBe(st === 'DECLINED' ? 0 : 1);
  });

  it('partner accepts while the expiry job runs at the deadline: one consistent outcome', async () => {
    const r = await routed({ date: D, cabinCode: 'CAB-VAJRA', slotCode: 'SGK-02', dm: 'CEO' });
    await A(s.CEO).post(`/api/v1/leadership/requests/${r.id}/suggest-slot`, { date: D, cabinCode: 'CAB-VAJRA', slotCode: 'SGK-06' });
    clock.setIst('2026-10-06 09:00'); // exactly the 24-hour expiry
    const [acc] = await Promise.all([A(r.p.jar).post(`/api/v1/bookings/${r.ref}/alternative/accept`), jobs.expireSuggestedSlots()]);
    expect(acc.body.error.code).toBe('ALTERNATIVE_HOLD_EXPIRED');
    expect((await statusOf(pool, r.id)).status).toBe('EXPIRED');
    expect(await activeResources(pool, r.id)).toEqual([]);
  });

  it('leader approves while the pending-expiry job runs at slot start: one consistent outcome', async () => {
    const r = await routed({ date: '2026-10-05', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-07', dm: 'MD' });
    clock.setIst('2026-10-05 18:00');
    const [ap] = await Promise.all([A(s.MD).post(`/api/v1/leadership/requests/${r.id}/approve`), jobs.expirePendingBookings()]);
    const st = (await statusOf(pool, r.id)).status;
    if (ap.status === 200) {
      // approved first; the job then expires the request still Awaiting confirmation at slot start
      expect(['AWAITING_CONFIRMATION', 'EXPIRED']).toContain(st);
    } else {
      expect(st).toBe('EXPIRED');
    }
    await jobs.expirePendingBookings();
    expect((await statusOf(pool, r.id)).status).toBe('EXPIRED');
    expect(await activeResources(pool, r.id)).toEqual([]);
  });

  it('a leader suggestion and another partner\'s hold racing for one cell: exactly one wins', async () => {
    const r = await routed({ date: D, cabinCode: 'CAB-AAKASH', slotCode: 'SGK-01', dm: 'MD' });
    const other = await activePartner(app, pool);
    const [sg, h] = await Promise.all([
      A(s.MD).post(`/api/v1/leadership/requests/${r.id}/suggest-slot`, { date: D, cabinCode: 'CAB-SURYA', slotCode: 'SGK-07' }),
      A(other.jar).post('/api/v1/booking-holds', { date: D, cabinCode: 'CAB-SURYA', slotCode: 'SGK-07' }),
    ]);
    expect(ok([sg, h])).toBe(1);
  });

  it('keeps the routing and integrity rules at zero (DI-04–07, DI-11, DI-12, DI-13, DI-20)', async () => {
    const q = async (sql: string) => Number((await pool.query(sql)).rows[0].n);
    expect(await q(`SELECT count(*) AS n FROM booking.bookings WHERE requested_decision_maker = 'NONE' AND leadership_decision <> 'NOT_REQUIRED'`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.booking_decisions d JOIN booking.bookings b ON b.id = d.booking_id WHERE d.requested_role <> b.requested_decision_maker`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.booking_decisions d JOIN identity.staff_users u ON u.id = d.decision_by
                     JOIN identity.staff_user_roles ur ON ur.staff_user_id = u.id JOIN identity.roles r ON r.id = ur.role_id WHERE r.code::text <> d.requested_role::text`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.bookings b WHERE b.status = 'CONFIRMED' AND b.requested_decision_maker <> 'NONE' AND b.leadership_decision <> 'APPROVED'`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.bookings b WHERE b.status = 'CONFIRMED' AND NOT EXISTS (SELECT 1 FROM platform.audit_events a WHERE a.entity_id = b.id AND a.action = 'BOOKING_CONFIRMED')`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.booking_resources r JOIN booking.bookings b ON b.id = r.booking_id WHERE r.active AND b.status IN ('REJECTED', 'CANCELLED', 'DECLINED', 'EXPIRED', 'RESCHEDULED')`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id WHERE 1 + b.guest_count > c.capacity_total`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM (SELECT 1 FROM booking.booking_resources WHERE active GROUP BY booking_date, cabin_id, slot_id HAVING count(*) > 1) x`)).toBe(0);
  });
});
