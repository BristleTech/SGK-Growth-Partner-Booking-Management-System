import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { NotificationDispatcher } from '../src/notifications/notification-dispatcher';
import { activePartner, api, guestList } from './booking-helpers';
import { TestClock, createStaff, createTestApp, loginStaff } from './helpers';
import { A, confirmed, patch } from './ops-helpers';
import { ok as okBody, R } from './reception-helpers';
import { testPool } from './test-db';
import { Staff, request, staffJars, statusOf } from './workflow-helpers';

/** Phase 12 — stress races (N parallel requests). Clock: 14 Dec 2026 IST. Dates used: 15–19 Dec 2026. */
jest.setTimeout(120_000);

describe('Phase 12 — stress concurrency', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  const clock = new TestClock(new Date('2026-12-14T09:00:00+05:30'));
  const okCount = (rs: Array<{ status: number }>) => rs.filter((r) => r.status === 200 || r.status === 201).length;
  const di = async () => {
    const q = async (sql: string) => Number((await pool.query(sql)).rows[0].n);
    return {
      di01: await q(`SELECT count(*) AS n FROM (SELECT 1 FROM booking.booking_resources WHERE active GROUP BY booking_date, cabin_id, slot_id HAVING count(*) > 1) x`),
      qr1: await q(`SELECT count(*) AS n FROM booking.qr_passes q JOIN booking.bookings b ON b.id = q.booking_id WHERE q.active AND b.status <> 'CONFIRMED'`),
      qr2: await q(`SELECT count(*) AS n FROM (SELECT 1 FROM booking.qr_passes WHERE active GROUP BY booking_id HAVING count(*) > 1) x`),
      di20: await q(`SELECT count(*) AS n FROM (SELECT 1 FROM booking.bookings WHERE status IN ('UNDER_REVIEW','AWAITING_LEADERSHIP','NEW_SLOT_SUGGESTED','AWAITING_CONFIRMATION','CONFIRMED','CHECKED_IN','COMPLETED','NO_SHOW') GROUP BY growth_partner_id, booking_date HAVING count(*) > 1) x`),
    };
  };

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
  });
  beforeEach(() => clock.setIst('2026-12-14 09:00'));
  afterEach(async () => expect(await di()).toEqual({ di01: 0, qr1: 0, qr2: 0, di20: 0 }));
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('50 partners hold the same cell at the same moment: exactly one succeeds', async () => {
    const ps = await Promise.all(Array.from({ length: 50 }, () => activePartner(app, pool)));
    const res = await Promise.all(ps.map((p) => api(app, p.jar).post('/api/v1/booking-holds', { date: '2026-12-15', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01' })));
    expect(okCount(res)).toBe(1);
    expect(res.filter((r) => r.status === 409).length).toBe(49);
  });

  it('one partner tries 10 different cells on the same day at once: at most one booking', async () => {
    const p = await activePartner(app, pool);
    const cells = [['CAB-LOTUS', 'SGK-02'], ['CAB-NANDI', 'SGK-02'], ['CAB-VAJRA', 'SGK-02'], ['CAB-AAKASH', 'SGK-02'], ['CAB-SURYA', 'SGK-02'],
      ['CAB-LOTUS', 'SGK-03'], ['CAB-NANDI', 'SGK-03'], ['CAB-VAJRA', 'SGK-03'], ['CAB-AAKASH', 'SGK-03'], ['CAB-SURYA', 'SGK-03']];
    const holds = await Promise.all(cells.map(([c, sl]) => api(app, p.jar).post('/api/v1/booking-holds', { date: '2026-12-16', cabinCode: c, slotCode: sl })));
    const body = (holdId: string) => ({ holdId, guests: guestList(1), purposeCode: 'LAND_DEAL', agenda: 'Discuss joint development of a 2-acre plot near the ring road and next steps.', requestedDecisionMaker: 'NONE', specialRequirements: [] });
    const subs = await Promise.all(holds.filter((h) => h.status === 201).map((h) => api(app, p.jar).post('/api/v1/bookings', body(h.body.holdId))));
    expect(okCount(subs)).toBeLessThanOrEqual(1);
  });

  it('20 mixed Admin actions on one booking at once (confirm, cancel, move, edit): one consistent outcome, one confirmation message at most', async () => {
    const admins = [s.admin, ...(await Promise.all(Array.from({ length: 4 }, async () => loginStaff(app, (await createStaff(pool, 'ADMIN')).email))))];
    const r = await request(app, pool, { date: '2026-12-17', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-04', dm: 'NONE' });
    const acts = admins.flatMap((jar) => [
      A(app, jar).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true }),
      A(app, jar).post(`/api/v1/admin/bookings/${r.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' }),
      A(app, jar).post(`/api/v1/admin/bookings/${r.id}/change-slot`, { date: '2026-12-17', cabinCode: 'CAB-NANDI', slotCode: 'SGK-04' }),
      patch(app, jar, `/api/v1/admin/bookings/${r.id}`, { agenda: 'Concurrent agenda edit that is certainly longer than fifty characters in total.' }),
    ]);
    const res = await Promise.all(acts);
    expect(res.every((x) => x.status < 500)).toBe(true);
    const st = (await statusOf(pool, r.id)).status;
    expect(['CONFIRMED', 'CANCELLED', 'UNDER_REVIEW']).toContain(st);
    const conf = Number((await pool.query(`SELECT count(*) FROM platform.notifications WHERE booking_id = $1 AND event_type = 'BOOKING_CONFIRMED' AND channel = 'IN_APP'`, [r.id])).rows[0].count);
    expect(conf).toBeLessThanOrEqual(1);
    const active = (await pool.query(`SELECT count(*)::int AS n FROM booking.booking_resources WHERE booking_id = $1 AND active`, [r.id])).rows[0].n;
    expect(active).toBe(st === 'CANCELLED' ? 0 : 1);
  });

  it('15 concurrent Admin edits of one booking all finish (D-05: no connection-pool starvation inside transactions)', async () => {
    const r = await request(app, pool, { date: '2026-12-17', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-06', dm: 'NONE' });
    const started = Date.now();
    const res = await Promise.all(Array.from({ length: 15 }, (_, i) => patch(app, s.admin, `/api/v1/admin/bookings/${r.id}`, { agenda: `Concurrent agenda edit number ${i} that is longer than fifty characters.` })));
    expect(res.every((x) => x.status === 200)).toBe(true);
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it('10 check-ins and 10 no-shows on one booking at once: exactly one wins', async () => {
    const r = await confirmed(app, pool, s, { date: '2026-12-14', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-05', dm: 'NONE' });
    clock.setIst('2026-12-14 16:20');
    const recs = [s.RECEPTION, ...(await Promise.all(Array.from({ length: 4 }, async () => loginStaff(app, (await createStaff(pool, 'RECEPTION')).email))))];
    const res = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 === 0
      ? R(app, recs[i % 5]).post(`/api/v1/reception/bookings/${r.id}/check-in`, okBody)
      : R(app, recs[i % 5]).post(`/api/v1/reception/bookings/${r.id}/no-show`))));
    expect(okCount(res)).toBe(1);
    expect(res.every((x) => x.status < 500)).toBe(true);
    const n = (await pool.query(`SELECT count(*)::int AS n FROM booking.check_ins WHERE booking_id = $1`, [r.id])).rows[0].n;
    expect(['CHECKED_IN', 'NO_SHOW']).toContain((await statusOf(pool, r.id)).status);
    expect(n).toBeLessThanOrEqual(1);
  });

  it('6 reschedules of one original submitted at once (partner + 5 Admins): exactly one pending reschedule', async () => {
    const o = await confirmed(app, pool, s, { date: '2026-12-18', cabinCode: 'CAB-SURYA', slotCode: 'SGK-04', dm: 'NONE' });
    const pid = (await pool.query('SELECT growth_partner_id FROM booking.bookings WHERE id = $1', [o.id])).rows[0].growth_partner_id;
    const admins = [s.admin, ...(await Promise.all(Array.from({ length: 4 }, async () => loginStaff(app, (await createStaff(pool, 'ADMIN')).email))))];
    const cells = [['CAB-LOTUS', 'SGK-05'], ['CAB-NANDI', 'SGK-05'], ['CAB-VAJRA', 'SGK-05'], ['CAB-AAKASH', 'SGK-05'], ['CAB-SURYA', 'SGK-05']];
    const hp = await api(app, o.p.jar).post('/api/v1/booking-holds', { date: '2026-12-19', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-06' });
    const ah = await Promise.all(admins.map((jar, i) => A(app, jar).post('/api/v1/admin/booking-holds', { partnerId: pid, date: '2026-12-19', cabinCode: cells[i][0], slotCode: cells[i][1] })));
    const res = await Promise.all([
      api(app, o.p.jar).post(`/api/v1/bookings/${o.ref}/reschedule`, { holdId: hp.body.holdId }),
      ...admins.map((jar, i) => A(app, jar).post(`/api/v1/admin/bookings/${o.id}/reschedule`, { holdId: ah[i].body.holdId })),
    ]);
    expect(okCount(res)).toBe(1);
    expect(Number((await pool.query(`SELECT count(*) FROM booking.bookings WHERE parent_booking_id = $1`, [o.id])).rows[0].count)).toBe(1);
  });

  it('D-07: confirm-reschedule vs cancel-original, 20 rounds: never a deadlock or 500, always a consistent result', async () => {
    const cabins = ['CAB-LOTUS', 'CAB-NANDI', 'CAB-VAJRA', 'CAB-AAKASH', 'CAB-SURYA'];
    const slots = ['SGK-01', 'SGK-02', 'SGK-03', 'SGK-04'];
    const statuses: string[] = [];
    for (let i = 0; i < 20; i++) {
      const cab = cabins[i % 5];
      const sl = slots[Math.floor(i / 5)];
      const o = await confirmed(app, pool, s, { date: '2026-12-21', cabinCode: cab, slotCode: sl, dm: 'NONE' });
      const h = await api(app, o.p.jar).post('/api/v1/booking-holds', { date: '2026-12-22', cabinCode: cab, slotCode: sl });
      const child = await api(app, o.p.jar).post(`/api/v1/bookings/${o.ref}/reschedule`, { holdId: h.body.holdId });
      const cid = (await pool.query('SELECT id FROM booking.bookings WHERE reference_id = $1', [child.body.referenceId])).rows[0].id;
      const [conf, canc] = await Promise.all([
        A(app, s.admin).post(`/api/v1/admin/bookings/${cid}/confirm`, { verified: true }),
        api(app, o.p.jar).post(`/api/v1/bookings/${o.ref}/cancel`),
      ]);
      expect([i, conf.status < 500, canc.status < 500]).toEqual([i, true, true]);
      const st = (await pool.query('SELECT (SELECT status FROM booking.bookings WHERE id = $1) AS o, (SELECT status FROM booking.bookings WHERE id = $2) AS c', [o.id, cid])).rows[0];
      // either the reschedule was confirmed first (original RESCHEDULED, then the cancel is refused)
      // or the original was cancelled first (both cancelled, then the confirm is refused)
      expect([['RESCHEDULED', 'CONFIRMED'], ['CANCELLED', 'CANCELLED']]).toContainEqual([st.o, st.c]);
      statuses.push(`${st.o}/${st.c}`);
    }
    expect(statuses).toHaveLength(20);
  });

  it('5 dispatchers clear 2,000 due notifications: each sent once, none failed', async () => {
    const src = (await pool.query(`SELECT * FROM platform.notifications WHERE channel = 'IN_APP' LIMIT 1`)).rows[0];
    await pool.query(
      `INSERT INTO platform.notifications (recipient_type, recipient_id, event_type, channel, template_id, rendered_title, rendered_body, dedupe_key, status, next_attempt_at, scheduled_at)
       SELECT $1, $2, $3, 'IN_APP', $4, 'Load', 'Load test', 'test:stress:' || g, 'QUEUED', now() - interval '1 minute', now() - interval '1 minute' FROM generate_series(1, 2000) g`,
      [src.recipient_type, src.recipient_id, src.event_type, src.template_id]);
    clock.t = new Date();
    const d = app.get(NotificationDispatcher);
    for (let round = 0; round < 10; round++) {
      await Promise.all(Array.from({ length: 5 }, () => d.run(500)));
      const left = Number((await pool.query(`SELECT count(*) FROM platform.notifications WHERE dedupe_key LIKE 'test:stress:%' AND status = 'QUEUED'`)).rows[0].count);
      if (!left) break;
    }
    const st = (await pool.query(`SELECT status, attempts, count(*)::int AS n FROM platform.notifications WHERE dedupe_key LIKE 'test:stress:%' GROUP BY 1, 2`)).rows;
    expect(st).toEqual([{ status: 'SENT', attempts: 1, n: 2000 }]);
    const att = (await pool.query(`SELECT count(*)::int AS n, count(DISTINCT notification_id)::int AS d FROM platform.notification_attempts a JOIN platform.notifications n ON n.id = a.notification_id WHERE n.dedupe_key LIKE 'test:stress:%'`)).rows[0];
    expect(att).toEqual({ n: 2000, d: 2000 });
  });
});
