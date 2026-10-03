import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { Jar, TestClock, cookieHeader, createPartner, createStaff, createTestApp, loginPartner, loginStaff, uniqueMobile } from './helpers';
import { testPool } from './test-db';

/** Clock: Monday 5 Oct 2026, 09:00 IST unless a test moves it. Booking window 30 days → last bookable day 4 Nov 2026. */
describe('Phase 4 — availability engine (partner APIs)', () => {
  let app: INestApplication;
  let pool: Pool;
  let gp: Jar;
  let admin: Jar;
  const clock = new TestClock(new Date('2026-10-05T09:00:00+05:30'));
  const http = () => request(app.getHttpServer());
  const day = (date: string) => http().get(`/api/v1/availability?date=${date}`).set('Cookie', cookieHeader(gp));
  const admin$ = (method: 'post' | 'put' | 'delete', url: string, body: object = {}) =>
    http()[method](url).set('Cookie', cookieHeader(admin)).set('X-CSRF-Token', admin.sgk_csrf).send(body);
  const available = (b: { cabins: Array<{ code: string; slots: Array<{ code: string; state: string }> }> }, cabin = 'CAB-LOTUS') =>
    b.cabins.find((c) => c.code === cabin)!.slots.filter((s) => s.state === 'AVAILABLE').map((s) => s.code);

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    const m = uniqueMobile();
    await createPartner(pool, m, 'ACTIVE');
    gp = await loginPartner(app, m);
    admin = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
  });
  beforeEach(() => clock.setIst('2026-10-05 09:00'));
  afterAll(async () => {
    await pool.query(`UPDATE platform.system_settings SET value = '0' WHERE key = 'minimum_notice_minutes'`);
    await app.close();
    await pool.end();
  });

  it('shows all 35 cabin-slots free on a normal future working day, with the fixed cabin details', async () => {
    const res = await day('2026-10-12');
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('AVAILABLE');
    expect(res.body.cabins).toHaveLength(5);
    expect(res.body.cabins.reduce((n: number, c: { availableSlotCount: number }) => n + c.availableSlotCount, 0)).toBe(35);
    const lotus = res.body.cabins[0];
    expect(lotus).toMatchObject({ code: 'CAB-LOTUS', descriptor: 'Private Meeting Cabin', capacityTotal: 5, maxGuests: 4, facilities: ['Meeting table', 'Wi-Fi', 'Refreshments'] });
    expect(res.body.cabins[4]).toMatchObject({ code: 'CAB-SURYA', maxGuests: 9, hasPresentationScreen: true, facilities: ['Presentation Screen', 'Conference table', 'Refreshments'] });
    expect(lotus.slots.map((s: { code: string }) => s.code)).toEqual(['SGK-01', 'SGK-02', 'SGK-03', 'SGK-04', 'SGK-05', 'SGK-06', 'SGK-07']);
    expect(res.body.nonBookable.map((p: { label: string }) => p.label)).toEqual(['BUFFER', 'LUNCH', 'BUFFER']);
  });

  it('treats Sunday as non-working (P4-8)', async () => {
    const res = await day('2026-10-11');
    expect(res.body.state).toBe('NON_WORKING');
    expect(available(res.body)).toEqual([]);
  });

  it('closes a holiday for the whole day', async () => {
    const h = await admin$('post', '/api/v1/admin/holidays', { date: '2026-10-20', name: 'Test festival' });
    expect(h.status).toBe(201);
    const res = await day('2026-10-20');
    expect(res.body.state).toBe('HOLIDAY');
    expect(available(res.body)).toEqual([]);
    await admin$('delete', `/api/v1/admin/holidays/${h.body.id}`);
    expect((await day('2026-10-20')).body.state).toBe('AVAILABLE');
  });

  it('opens bookings up to today + 30 days, including that day (P4-6)', async () => {
    expect((await day('2026-11-04')).body.state).toBe('AVAILABLE');
    const beyond = await day('2026-11-05');
    expect(beyond.status).toBe(422);
    expect(beyond.body.error.code).toBe('BOOKING_WINDOW_CLOSED');
    expect((await day('2026-10-04')).body.error.code).toBe('BOOKING_WINDOW_CLOSED');
  });

  it('gives each date of a month its state', async () => {
    const res = await http().get('/api/v1/availability/calendar?month=2026-10').set('Cookie', cookieHeader(gp));
    const by = Object.fromEntries(res.body.map((d: { date: string; state: string }) => [d.date, d.state]));
    expect(res.body).toHaveLength(31);
    expect(by['2026-10-04']).toBe('OUTSIDE_WINDOW');
    expect(by['2026-10-05']).toBe('AVAILABLE');
    expect(by['2026-10-11']).toBe('NON_WORKING');
    const nov = await http().get('/api/v1/availability/calendar?month=2026-11').set('Cookie', cookieHeader(gp));
    expect(nov.body.find((d: { date: string }) => d.date === '2026-11-05').state).toBe('OUTSIDE_WINDOW');
  });

  it('closes slots that have started today', async () => {
    clock.setIst('2026-10-05 11:30');
    expect(available((await day('2026-10-05')).body)).toEqual(['SGK-03', 'SGK-04', 'SGK-05', 'SGK-06', 'SGK-07']);
    clock.setIst('2026-10-05 12:00');
    expect(available((await day('2026-10-05')).body)).toEqual(['SGK-04', 'SGK-05', 'SGK-06', 'SGK-07']);
    clock.setIst('2026-10-05 18:30');
    expect((await day('2026-10-05')).body.state).toBe('FULLY_BOOKED');
  });

  it('applies the minimum notice: 1 hour and 24 hours (P4-7)', async () => {
    clock.setIst('2026-10-05 11:30');
    await admin$('put', '/api/v1/admin/settings', { minimumNoticeMinutes: 60 });
    expect(available((await day('2026-10-05')).body)).toEqual(['SGK-04', 'SGK-05', 'SGK-06', 'SGK-07']);
    await admin$('put', '/api/v1/admin/settings', { minimumNoticeMinutes: 1440 });
    expect(available((await day('2026-10-05')).body)).toEqual([]);
    expect(available((await day('2026-10-06')).body)).toEqual(['SGK-03', 'SGK-04', 'SGK-05', 'SGK-06', 'SGK-07']);
    await admin$('put', '/api/v1/admin/settings', { minimumNoticeMinutes: 0 });
  });

  it('changes day at midnight IST, not UTC (C12)', async () => {
    clock.t = new Date('2026-10-05T18:45:00Z'); // 00:15 IST on Tue 6 Oct; still 5 Oct in UTC
    expect((await day('2026-10-05')).body.error.code).toBe('BOOKING_WINDOW_CLOSED');
    const tue = await day('2026-10-06');
    expect(tue.body.state).toBe('AVAILABLE');
    expect(available(tue.body)).toHaveLength(7);
  });

  it('marks a blocked cell Unavailable without revealing why; all 35 blocked = Fully booked', async () => {
    const date = '2026-10-14';
    const b = await admin$('post', '/api/v1/admin/cabin-blocks', { date, cabinCode: 'CAB-NANDI', slotCode: 'SGK-02', reasonCode: 'MAINTENANCE' });
    expect(b.status).toBe(201);
    const res = await day(date);
    expect(available(res.body, 'CAB-NANDI')).not.toContain('SGK-02');
    expect(JSON.stringify(res.body)).not.toMatch(/MAINTENANCE|Maintenance|reason|BLOCKED/);
    const cabins = ['CAB-LOTUS', 'CAB-NANDI', 'CAB-VAJRA', 'CAB-AAKASH', 'CAB-SURYA'];
    const slots = ['SGK-01', 'SGK-02', 'SGK-03', 'SGK-04', 'SGK-05', 'SGK-06', 'SGK-07'];
    for (const c of cabins) for (const s of slots) {
      if (!(c === 'CAB-NANDI' && s === 'SGK-02')) await admin$('post', '/api/v1/admin/cabin-blocks', { date, cabinCode: c, slotCode: s, reasonCode: 'OFFICE_EVENT' });
    }
    expect((await day(date)).body.state).toBe('FULLY_BOOKED');
    const cal = await http().get('/api/v1/availability/calendar?month=2026-10').set('Cookie', cookieHeader(gp));
    expect(cal.body.find((d: { date: string }) => d.date === date).state).toBe('FULLY_BOOKED');
  });

  it('serves one cabin, and refuses bad input', async () => {
    const one = await http().get('/api/v1/availability/2026-10-12/CAB-SURYA').set('Cookie', cookieHeader(gp));
    expect(one.body.cabin).toMatchObject({ code: 'CAB-SURYA', availableSlotCount: 7 });
    expect((await http().get('/api/v1/availability/2026-10-12/CAB-NOPE').set('Cookie', cookieHeader(gp))).status).toBe(404);
    expect((await day('2026-02-30')).body.error.code).toBe('INVALID_DATE');
    expect((await http().get('/api/v1/availability/calendar?month=2026-13').set('Cookie', cookieHeader(gp))).body.error.code).toBe('INVALID_DATE');
  });

  it('is only for ACTIVE partners', async () => {
    const m = uniqueMobile();
    await createPartner(pool, m, 'PENDING_ACTIVATION');
    const pending = await loginPartner(app, m);
    const res = await http().get('/api/v1/availability?date=2026-10-12').set('Cookie', cookieHeader(pending));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('GP_NOT_ACTIVE');
    expect((await http().get('/api/v1/availability?date=2026-10-12').set('Cookie', cookieHeader(admin))).status).toBe(403);
    expect((await http().get('/api/v1/availability?date=2026-10-12')).status).toBe(401);
  });
});
