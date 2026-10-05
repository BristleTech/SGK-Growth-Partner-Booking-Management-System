import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { NotificationDispatcher } from '../src/notifications/notification-dispatcher';
import { api } from './booking-helpers';
import { TestClock, createStaff, createTestApp, loginStaff } from './helpers';
import { A, confirmed } from './ops-helpers';
import { strayPasses } from './qr-helpers';
import { R, ntfRows, ok, passLink } from './reception-helpers';
import { testPool } from './test-db';
import { Staff, staffJars, statusOf } from './workflow-helpers';

/** Phase 10 races. Clock: Tue 30 Mar 2027 (IST). Dates used: 30 Mar – 1 Apr 2027. */
describe('Phase 10 — Reception races: exactly one outcome, never a stray QR pass, never a duplicate message', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  let rec2: Record<string, string>;
  const clock = new TestClock(new Date('2027-03-30T08:00:00+05:30'));
  const ok2 = (rs: Array<{ status: number }>) => rs.filter((r) => r.status === 200).length;

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
    rec2 = await loginStaff(app, (await createStaff(pool, 'RECEPTION')).email);
  });
  beforeEach(() => clock.setIst('2027-03-30 08:00'));
  afterEach(async () => expect(await strayPasses(pool)).toBe(0));
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('two Reception users check in the same booking at once: exactly one check-in', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-03-30', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'NONE' });
    clock.setIst('2027-03-30 10:58');
    const res = await Promise.all([R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, ok), R(app, rec2).post(`/api/v1/reception/bookings/${r.id}/check-in`, ok)]);
    expect(ok2(res)).toBe(1);
    expect(res.map((x) => x.body.error?.code).filter(Boolean)).toEqual(['BOOKING_ALREADY_CHECKED_IN']);
    expect(Number((await pool.query('SELECT count(*) FROM booking.check_ins WHERE booking_id = $1', [r.id])).rows[0].count)).toBe(1);
  });

  it('check-in vs no-show at the same moment (after grace): exactly one', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-03-30', cabinCode: 'CAB-NANDI', slotCode: 'SGK-02', dm: 'NONE' });
    clock.setIst('2027-03-30 11:20');
    const res = await Promise.all([R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, ok), R(app, rec2).post(`/api/v1/reception/bookings/${r.id}/no-show`)]);
    expect(ok2(res)).toBe(1);
    expect(['CHECKED_IN', 'NO_SHOW']).toContain((await statusOf(pool, r.id)).status);
  });

  it('check-in vs Admin cancellation before the slot: one consistent outcome', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-03-30', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-03', dm: 'NONE' });
    clock.setIst('2027-03-30 11:40');
    const res = await Promise.all([R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, ok), A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' })]);
    expect(ok2(res)).toBe(1);
    expect(['CHECKED_IN', 'CANCELLED']).toContain((await statusOf(pool, r.id)).status);
  });

  it('check-in vs Admin cabin move before the slot: consistent, the check-in confirms the cabin the booking holds', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-03-30', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-04', dm: 'NONE' });
    clock.setIst('2027-03-30 14:40');
    await Promise.all([R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, ok), A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/change-slot`, { date: '2027-03-30', cabinCode: 'CAB-SURYA', slotCode: 'SGK-04' })]);
    const b = (await pool.query(`SELECT b.status, b.cabin_id, c.cabin_confirmed_id FROM booking.bookings b LEFT JOIN booking.check_ins c ON c.booking_id = b.id WHERE b.id = $1`, [r.id])).rows[0];
    if (b.status === 'CHECKED_IN') expect(b.cabin_confirmed_id).toBe(b.cabin_id);
    else expect(b.status).toBe('CONFIRMED');
  });

  it('two completions at once: exactly one outcome', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-03-31', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'NONE' });
    clock.setIst('2027-03-31 10:59');
    await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, ok);
    const res = await Promise.all([R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/complete`, { outcomeCode: 'DEAL_PROGRESSED' }), R(app, rec2).post(`/api/v1/reception/bookings/${r.id}/complete`, { outcomeCode: 'NOT_INTERESTED' })]);
    expect(ok2(res)).toBe(1);
    expect(Number((await pool.query('SELECT count(*) FROM booking.meeting_outcomes WHERE booking_id = $1', [r.id])).rows[0].count)).toBe(1);
    expect((await ntfRows(pool, r.id, 'MEETING_COMPLETED')).filter((x) => x.channel === 'IN_APP')).toHaveLength(1);
  });

  it('QR verify vs check-in: VALID before or QR_INVALID after — never anything else', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-03-31', cabinCode: 'CAB-NANDI', slotCode: 'SGK-03', dm: 'NONE' });
    const link = await passLink(app, r.p.jar, r.ref);
    clock.setIst('2027-03-31 11:50');
    const [v] = await Promise.all([api(app, rec2).post('/api/v1/reception/qr/verify', { qrPayload: link }), R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, ok)]);
    expect(['VALID', 'QR_INVALID']).toContain(v.body.outcome ?? v.body.error.code);
    expect((await api(app, rec2).post('/api/v1/reception/qr/verify', { qrPayload: link })).body.error.code).toBe('QR_INVALID');
  });

  it('10-minute alert vs completion at the due moment: sent once or skipped — never sent after completion', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-04-01', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'NONE' });
    clock.setIst('2027-04-01 10:58');
    await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, ok);
    clock.setIst('2027-04-01 11:50');
    await Promise.all([app.get(NotificationDispatcher).run(), R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/complete`, { outcomeCode: 'POSITIVE_NEXT_STEP' })]);
    const row = (await pool.query(`SELECT status, sent_at FROM platform.notifications WHERE booking_id = $1 AND event_type = 'SLOT_ENDING_10_MIN' AND channel = 'IN_APP'`, [r.id])).rows[0];
    expect(['SENT', 'SKIPPED']).toContain(row.status);
    const done = (await pool.query('SELECT completed_at FROM booking.bookings WHERE id = $1', [r.id])).rows[0].completed_at;
    if (row.status === 'SENT') expect(row.sent_at.getTime()).toBeLessThanOrEqual(done.getTime() + 1000);
  });

  it('two no-shows at once: one status change, one NO_SHOW message', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-04-01', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'NONE' });
    clock.setIst('2027-04-01 10:20');
    const res = await Promise.all([R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/no-show`), R(app, rec2).post(`/api/v1/reception/bookings/${r.id}/no-show`)]);
    expect(ok2(res)).toBe(1);
    expect((await ntfRows(pool, r.id, 'NO_SHOW')).filter((x) => x.channel === 'IN_APP')).toHaveLength(1);
  });
});
