import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { NotificationDispatcher } from '../src/notifications/notification-dispatcher';
import { api, guestList } from './booking-helpers';
import { TestClock, createStaff, createTestApp, loginStaff } from './helpers';
import { A, activePartner, confirmed } from './ops-helpers';
import { rowsFor } from './notif-helpers';
import { testPool } from './test-db';
import { Staff, request, staffJars } from './workflow-helpers';

/** Phase 9 races. Clock: Mon 15 Feb 2027, 09:00 IST. Dates used: 3–6 Mar 2027. */
describe('Phase 9 — notification races: one message set per committed action, never for a rolled-back one', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  let admin2: Record<string, string>;
  const clock = new TestClock(new Date('2027-02-15T09:00:00+05:30'));
  const partnerInApp = async (bookingId: string, event: string) =>
    (await rowsFor(pool, { bookingId, event })).filter((x) => x.recipient_type === 'GROWTH_PARTNER' && x.channel === 'IN_APP').length;

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
    admin2 = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
  });
  beforeEach(() => clock.setIst('2027-02-15 09:00'));
  afterAll(async () => {
    await pool.query(`UPDATE platform.system_settings SET value = 'false' WHERE key = 'meeting_reminder_enabled'`);
    await app.close();
    await pool.end();
  });

  it('two Admins confirming at once: exactly one confirmation message', async () => {
    const r = await request(app, pool, { date: '2027-03-03', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });
    await Promise.all([A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true }), A(app, admin2).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true })]);
    expect(await partnerInApp(r.id, 'BOOKING_CONFIRMED')).toBe(1);
  });

  it('partner cancel vs Admin cancel at once: exactly one cancellation message set', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-03-03', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'NONE' });
    await Promise.all([api(app, r.p.jar).post(`/api/v1/bookings/${r.ref}/cancel`), A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' })]);
    expect((await partnerInApp(r.id, 'BOOKING_CANCELLED')) + (await partnerInApp(r.id, 'BOOKING_CANCELLED_BY_SGK'))).toBe(1);
  });

  it('leader approval vs Admin cancel: messages exist only for the actions that committed', async () => {
    const r = await request(app, pool, { date: '2027-03-04', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'CEO' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/route`);
    await Promise.all([A(app, s.CEO).post(`/api/v1/leadership/requests/${r.id}/approve`), A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' })]);
    for (const [action, event] of [['LEADERSHIP_APPROVED', 'LEADERSHIP_APPROVED'], ['BOOKING_CANCELLED', 'BOOKING_CANCELLED_BY_SGK']]) {
      const committed = (await pool.query(`SELECT count(*)::int AS n FROM platform.audit_events WHERE entity_id = $1 AND action = $2`, [r.id, action])).rows[0].n;
      expect(await partnerInApp(r.id, event)).toBe(committed);
    }
  });

  it('the same hold submitted twice at once: one booking, one submission message set', async () => {
    const p = await activePartner(app, pool);
    const h = await api(app, p.jar).post('/api/v1/booking-holds', { date: '2027-03-05', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-02' });
    const body = { holdId: h.body.holdId, guests: guestList(1), purposeCode: 'LAND_DEAL', agenda: 'Discuss joint development of a 2-acre plot near the ring road and next steps.', requestedDecisionMaker: 'NONE', specialRequirements: [] };
    await Promise.all([api(app, p.jar).post('/api/v1/bookings', body), api(app, p.jar).post('/api/v1/bookings', body)]);
    const ids = (await pool.query(`SELECT id FROM booking.bookings WHERE growth_partner_id = $1 AND booking_date = '2027-03-05'`, [p.id])).rows;
    expect(ids).toHaveLength(1);
    expect(await partnerInApp(ids[0].id, 'BOOKING_SUBMITTED')).toBe(1);
  });

  it('several dispatchers on due reminders: each is sent exactly once', async () => {
    await pool.query(`UPDATE platform.system_settings SET value = 'true' WHERE key = 'meeting_reminder_enabled'`);
    const a = await confirmed(app, pool, s, { date: '2027-03-06', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03', dm: 'NONE' });
    const b = await confirmed(app, pool, s, { date: '2027-03-06', cabinCode: 'CAB-NANDI', slotCode: 'SGK-03', dm: 'NONE' });
    clock.setIst('2027-03-05 12:00');
    const d = app.get(NotificationDispatcher);
    await Promise.all([d.run(), d.run(), d.run(), d.run()]);
    for (const id of [a.id, b.id]) {
      const r = (await rowsFor(pool, { bookingId: id, event: 'MEETING_REMINDER' })).find((x) => x.channel === 'IN_APP') as unknown as { status: string; attempts: number };
      expect(r).toMatchObject({ status: 'SENT', attempts: 1 });
      expect(Number((await pool.query(`SELECT count(*) FROM platform.notification_attempts WHERE notification_id = (SELECT id FROM platform.notifications WHERE booking_id = $1 AND event_type = 'MEETING_REMINDER' AND channel = 'IN_APP')`, [id])).rows[0].count)).toBe(1);
    }
  });

  it('integrity: unique keys, external rows SKIPPED with no provider id, every action message traces to a committed audit record', async () => {
    const q = async (sql: string) => Number((await pool.query(sql)).rows[0].n);
    expect(await q(`SELECT count(*) AS n FROM (SELECT dedupe_key FROM platform.notifications GROUP BY 1 HAVING count(*) > 1) x`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM platform.notifications WHERE channel <> 'IN_APP' AND dedupe_key NOT LIKE 'test:%' AND status <> 'SKIPPED'`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM platform.notifications WHERE provider_message_id IS NOT NULL`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM platform.notifications n WHERE source_audit_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM platform.audit_events a WHERE a.id = n.source_audit_id)`)).toBe(0);
  });
});
