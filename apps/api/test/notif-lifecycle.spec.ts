import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { loadConfig } from '../src/config/app-config';
import { NotificationDispatcher } from '../src/notifications/notification-dispatcher';
import { TestDriverSender } from '../src/notifications/senders';
import { ALLOWED_VARS, templateVariables } from '../src/notifications/templates';
import { api } from './booking-helpers';
import { TestClock, createTestApp } from './helpers';
import { A, confirmed } from './ops-helpers';
import { rowsFor } from './notif-helpers';
import { testPool } from './test-db';
import { Staff, request, staffJars } from './workflow-helpers';

/** Clock: Mon 15 Feb 2027, 09:00 IST. Dates used: 8–17 Mar 2027. The email test driver is on for THIS file only. */
describe('Phase 9 — outbox lifecycle: rollback, dedupe, SKIPPED, retries, scheduling, isolation, log, templates, config', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  let dispatcher: NotificationDispatcher;
  const clock = new TestClock(new Date('2027-02-15T09:00:00+05:30'));
  const setting = (key: string, value: unknown) => pool.query('UPDATE platform.system_settings SET value = $2 WHERE key = $1', [key, JSON.stringify(value)]);

  beforeAll(async () => {
    process.env.NOTIFY_EMAIL_DRIVER = 'test';
    app = await createTestApp(clock);
    delete process.env.NOTIFY_EMAIL_DRIVER;
    pool = testPool();
    s = await staffJars(app, pool);
    dispatcher = app.get(NotificationDispatcher);
  });
  beforeEach(() => {
    clock.setIst('2027-02-15 09:00');
    TestDriverSender.planned = [];
    TestDriverSender.sent = [];
  });
  afterAll(async () => {
    await setting('meeting_reminder_enabled', false);
    await setting('alternative_expiry_warning_enabled', false);
    await app.close();
    await pool.end();
  });

  /** A QUEUED external row for the dispatcher tests (cloned from a SKIPPED one; only possible in tests). */
  async function queuedEmail(): Promise<string> {
    // A partner's row: partners may get SMS, so the copy turned into SMS below cannot break the "staff never get SMS" check
    // in notif-matrix when the suites share one database.
    const src = (await pool.query(`SELECT * FROM platform.notifications WHERE channel = 'EMAIL' AND status = 'SKIPPED' AND recipient_type = 'GROWTH_PARTNER' ORDER BY created_at LIMIT 1`)).rows[0];
    const { rows } = await pool.query(
      `INSERT INTO platform.notifications (recipient_type, recipient_id, booking_id, partner_id, event_type, channel, template_id, payload, rendered_title, rendered_subject, rendered_body,
         dedupe_key, status, next_attempt_at) SELECT recipient_type, recipient_id, booking_id, partner_id, event_type, channel, template_id, payload, rendered_title, rendered_subject, rendered_body,
         'test:' || gen_random_uuid(), 'QUEUED', $2 FROM platform.notifications WHERE id = $1 RETURNING id`, [src.id, clock.now()]);
    return rows[0].id;
  }
  const row = async (id: string) => (await pool.query('SELECT * FROM platform.notifications WHERE id = $1', [id])).rows[0];

  it('rollback: a business action that fails writes no notification; a rolled-back transaction leaves none', async () => {
    const r = await request(app, pool, { date: '2027-03-08', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });
    await pool.query(`UPDATE partner.growth_partners SET kyc_status = 'RESUBMITTED_AWAITING_REVIEW' WHERE id = (SELECT growth_partner_id FROM booking.bookings WHERE id = $1)`, [r.id]);
    expect((await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true })).body.error.code).toBe('CONFIRMATION_CHECK_FAILED');
    expect(await rowsFor(pool, { bookingId: r.id, event: 'BOOKING_CONFIRMED' })).toEqual([]);
    await pool.query(`UPDATE partner.growth_partners SET kyc_status = 'VERIFIED' WHERE id = (SELECT growth_partner_id FROM booking.bookings WHERE id = $1)`, [r.id]);
    const audit = app.get(require('../src/audit/audit.service').AuditService);
    const client = await pool.connect();
    await client.query('BEGIN');
    await audit.record({ category: 'BUSINESS', actorType: 'STAFF', action: 'BOOKING_MODIFIED', entityType: 'booking', entityId: r.id, metadata: {} }, client);
    expect(Number((await client.query(`SELECT count(*) FROM platform.notifications WHERE booking_id = $1 AND event_type = 'BOOKING_UPDATED_BY_SGK'`, [r.id])).rows[0].count)).toBe(4);
    await client.query('ROLLBACK');
    client.release();
    expect(await rowsFor(pool, { bookingId: r.id, event: 'BOOKING_UPDATED_BY_SGK' })).toEqual([]);
  });

  it('dedupe_key is a hard database boundary', async () => {
    const src = (await pool.query(`SELECT * FROM platform.notifications LIMIT 1`)).rows[0];
    await expect(pool.query(
      `INSERT INTO platform.notifications (recipient_type, recipient_id, event_type, channel, template_id, rendered_title, rendered_body, dedupe_key, status)
       VALUES ($1, $2, $3, $4, $5, 'x', 'x', $6, 'SENT')`, [src.recipient_type, src.recipient_id, src.event_type, src.channel, src.template_id, src.dedupe_key]))
      .rejects.toThrow(/ux_notifications_dedupe/);
  });

  it('SKIPPED inactive channels never reach a sender — at creation or in the dispatcher', async () => {
    await confirmed(app, pool, s, { date: '2027-03-08', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'NONE' });
    const before = Number((await pool.query(`SELECT count(*) FROM platform.notifications WHERE status = 'SKIPPED'`)).rows[0].count);
    await dispatcher.run();
    expect(TestDriverSender.sent).toEqual([]);
    expect(Number((await pool.query(`SELECT count(*) FROM platform.notifications WHERE status = 'SKIPPED'`)).rows[0].count)).toBe(before);
    // an SMS row reaching the dispatcher (driver "none") is SKIPPED without any call
    const id = await queuedEmail();
    await pool.query(`UPDATE platform.notifications SET channel = 'SMS' WHERE id = $1`, [id]);
    await dispatcher.run();
    expect(await row(id)).toMatchObject({ status: 'SKIPPED', skip_reason: 'CHANNEL_INACTIVE', attempts: 0, provider_message_id: null });
    expect(TestDriverSender.sent).toEqual([]);
  });

  it('retry lifecycle: immediate, +1, +5, +15, +60, +240 minutes — 6 attempts — then FAILED', async () => {
    const id = await queuedEmail();
    TestDriverSender.planned = Array(6).fill('TEMPORARY');
    const t0 = clock.now().getTime();
    const at = (min: number) => { clock.t = new Date(t0 + min * 60_000); };
    const expected = [0, 1, 6, 21, 81, 321]; // minutes after the first attempt
    for (let i = 0; i < 6; i++) {
      if (i > 0) {
        at(expected[i] - 0.1);
        await dispatcher.run();
        expect((await row(id)).attempts).toBe(i); // not yet due
      }
      at(expected[i]);
      await dispatcher.run();
      const r = await row(id);
      expect(r.attempts).toBe(i + 1);
      expect(r.status).toBe(i < 5 ? 'QUEUED' : 'FAILED');
    }
    const attempts = (await pool.query(`SELECT attempt_no, outcome FROM platform.notification_attempts WHERE notification_id = $1 ORDER BY attempt_no`, [id])).rows;
    expect(attempts.map((a) => a.attempt_no)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(attempts.every((a) => a.outcome === 'TEMPORARY_ERROR')).toBe(true);
    expect((await row(id)).provider_message_id).toBeNull();
    expect((await pool.query(`SELECT 1 FROM platform.audit_events WHERE action = 'NOTIFICATION_DELIVERY_FAILED' AND entity_id = $1`, [id])).rows).toHaveLength(1);
  });

  it('a permanent error fails at once; success records no provider id; a stuck claim is recovered', async () => {
    const p = await queuedEmail();
    TestDriverSender.planned = ['PERMANENT'];
    await dispatcher.run();
    expect(await row(p)).toMatchObject({ status: 'FAILED', attempts: 1 });
    const ok = await queuedEmail();
    await dispatcher.run();
    expect(await row(ok)).toMatchObject({ status: 'SENT', attempts: 1, provider_message_id: null });
    expect(TestDriverSender.sent).toHaveLength(1);
    expect(TestDriverSender.sent[0].idempotencyKey).toBe(ok);
    const stuck = await queuedEmail();
    await pool.query(`UPDATE platform.notifications SET status = 'SENDING', claimed_until = $2 WHERE id = $1`, [stuck, new Date(clock.now().getTime() - 1000)]);
    await dispatcher.run();
    expect((await row(stuck)).status).toBe('SENT');
  });

  it('two dispatchers at once send each message exactly once', async () => {
    const ids = [await queuedEmail(), await queuedEmail(), await queuedEmail()];
    await Promise.all([dispatcher.run(), dispatcher.run(), dispatcher.run()]);
    expect(TestDriverSender.sent.filter((m) => ids.includes(m.idempotencyKey))).toHaveLength(3);
    for (const id of ids) expect((await row(id)).attempts).toBe(1);
  });

  it('reminder (24 h) and expiring warning (2 h) are OFF by default', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-03-09', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'NONE' });
    expect(await rowsFor(pool, { bookingId: r.id, event: 'MEETING_REMINDER' })).toEqual([]);
    const a = await request(app, pool, { date: '2027-03-09', cabinCode: 'CAB-NANDI', slotCode: 'SGK-02', dm: 'MD' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${a.id}/route`);
    await A(app, s.MD).post(`/api/v1/leadership/requests/${a.id}/suggest-slot`, { date: '2027-03-09', cabinCode: 'CAB-NANDI', slotCode: 'SGK-03' });
    expect(await rowsFor(pool, { bookingId: a.id, event: 'ALTERNATIVE_SLOT_EXPIRING' })).toEqual([]);
  });

  it('when enabled: the reminder is sent 24 h before; cancellation or a move makes the old one SKIPPED (no longer relevant)', async () => {
    await setting('meeting_reminder_enabled', true);
    const r = await confirmed(app, pool, s, { date: '2027-03-10', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-04', dm: 'NONE' }); // 15:00
    const rem = (await rowsFor(pool, { bookingId: r.id, event: 'MEETING_REMINDER' }));
    const inApp = rem.find((x) => x.channel === 'IN_APP')!;
    expect(inApp.status).toBe('QUEUED');
    expect(rem.filter((x) => x.channel !== 'IN_APP').every((x) => x.status === 'SKIPPED')).toBe(true);
    clock.setIst('2027-03-09 14:59');
    await dispatcher.run();
    expect((await rowsFor(pool, { bookingId: r.id, event: 'MEETING_REMINDER' })).find((x) => x.channel === 'IN_APP')!.status).toBe('QUEUED');
    clock.setIst('2027-03-09 15:00');
    await dispatcher.run();
    expect((await rowsFor(pool, { bookingId: r.id, event: 'MEETING_REMINDER' })).find((x) => x.channel === 'IN_APP')!.status).toBe('SENT');
    clock.setIst('2027-02-15 09:00');
    const c = await confirmed(app, pool, s, { date: '2027-03-11', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-04', dm: 'NONE' });
    await api(app, c.p.jar).post(`/api/v1/bookings/${c.ref}/cancel`);
    const m = await confirmed(app, pool, s, { date: '2027-03-12', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-04', dm: 'NONE' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${m.id}/change-slot`, { date: '2027-03-15', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-04' });
    clock.setIst('2027-03-14 15:00');
    await dispatcher.run();
    expect((await rowsFor(pool, { bookingId: c.id, event: 'MEETING_REMINDER' })).find((x) => x.channel === 'IN_APP')).toMatchObject({ status: 'SKIPPED', skip_reason: 'NO_LONGER_RELEVANT' });
    const mr = (await rowsFor(pool, { bookingId: m.id, event: 'MEETING_REMINDER' })).filter((x) => x.channel === 'IN_APP');
    expect(mr.map((x) => [x.status, x.skip_reason]).sort()).toEqual([['SENT', null], ['SKIPPED', 'NO_LONGER_RELEVANT']]);
    // confirmed inside the 24-hour window: no reminder
    clock.setIst('2027-03-16 11:00'); // meeting 17 Mar 10:00 → 23 h away
    const late = await confirmed(app, pool, s, { date: '2027-03-17', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });
    expect(await rowsFor(pool, { bookingId: late.id, event: 'MEETING_REMINDER' })).toEqual([]);
    await setting('meeting_reminder_enabled', false);
  });

  it('when enabled: the expiring warning is sent 2 h before expiry, and skipped once the partner has answered', async () => {
    await setting('alternative_expiry_warning_enabled', true);
    const a = await request(app, pool, { date: '2027-03-12', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-05', dm: 'MD' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${a.id}/route`);
    await A(app, s.MD).post(`/api/v1/leadership/requests/${a.id}/suggest-slot`, { date: '2027-03-12', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-06' });
    const b = await request(app, pool, { date: '2027-03-12', cabinCode: 'CAB-NANDI', slotCode: 'SGK-05', dm: 'MD' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${b.id}/route`);
    await A(app, s.MD).post(`/api/v1/leadership/requests/${b.id}/suggest-slot`, { date: '2027-03-12', cabinCode: 'CAB-NANDI', slotCode: 'SGK-06' });
    await api(app, b.p.jar).post(`/api/v1/bookings/${b.ref}/alternative/accept`);
    clock.setIst('2027-02-16 07:00'); // 24 h hold from 09:00 → expires 16 Feb 09:00; warning at 07:00
    await dispatcher.run();
    expect((await rowsFor(pool, { bookingId: a.id, event: 'ALTERNATIVE_SLOT_EXPIRING' })).find((x) => x.channel === 'IN_APP')!.status).toBe('SENT');
    expect((await rowsFor(pool, { bookingId: b.id, event: 'ALTERNATIVE_SLOT_EXPIRING' })).find((x) => x.channel === 'IN_APP')).toMatchObject({ status: 'SKIPPED', skip_reason: 'NO_LONGER_RELEVANT' });
    await setting('alternative_expiry_warning_enabled', false);
  });

  it('access isolation: own notifications only; open marks read and returns only a path; destinations keep their own rules', async () => {
    const r = await request(app, pool, { date: '2027-03-13', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'CEO' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/route`);
    const mine = await api(app, r.p.jar).get('/api/v1/notifications');
    const sent = mine.body.items.find((x: { event: string }) => x.event === 'BOOKING_SENT_TO_LEADER');
    expect(sent.title).toBe('Sent to the Chief Executive Officer');
    const other = await require('./booking-helpers').activePartner(app, pool);
    expect((await api(app, other.jar).post(`/api/v1/notifications/${sent.id}/open`)).status).toBe(404);
    expect((await api(app, other.jar).get('/api/v1/notifications')).body.items.some((x: { id: string }) => x.id === sent.id)).toBe(false);
    const o = await api(app, r.p.jar).post(`/api/v1/notifications/${sent.id}/open`);
    expect(o.body).toEqual({ to: `/bookings/${r.ref}` });
    expect((await api(app, other.jar).get(o.body.to.replace('/bookings', '/api/v1/bookings'))).status).toBe(404); // the path grants nothing
    // leaders: only the routed leader
    const ceoItems = (await A(app, s.CEO).get('/api/v1/notifications')).body.items.filter((x: { event: string }) => x.event === 'BOOKING_SENT_TO_LEADER');
    const ceoOpen = await A(app, s.CEO).post(`/api/v1/notifications/${ceoItems[0].id}/open`);
    expect(ceoOpen.body.to).toMatch(/^\/leader\/requests\/[0-9a-f-]{36}$/);
    expect((await A(app, s.MD).post(`/api/v1/notifications/${ceoItems[0].id}/open`)).status).toBe(404);
    expect([403, 404]).toContain((await A(app, s.MD).get(`/api/v1/leadership/requests/${r.id}`)).status); // destination rules unchanged
    expect((await A(app, s.RECEPTION).get('/api/v1/notifications')).body).toMatchObject({ items: [], total: 0, unreadCount: 0 });
    // admins each get their own row
    const adminItems = (await A(app, s.admin).get('/api/v1/notifications?unread=true')).body;
    expect(adminItems.unreadCount).toBeGreaterThan(0);
    const before = adminItems.unreadCount;
    clock.setIst('2027-03-31 09:00'); // earlier tests in this file moved the clock forward; read-all marks what exists "now"
    await A(app, s.admin).post('/api/v1/notifications/read-all');
    expect((await A(app, s.admin).get('/api/v1/notifications/unread-count')).body.unread).toBe(0);
    expect(before).toBeGreaterThan(0);
    expect((await api(app, r.p.jar).get('/api/v1/notifications/unread-count')).body.unread).toBeGreaterThan(0); // other people's unread untouched
  });

  it('Admin notification log: audit.view only, read-only, never shows mobiles or emails', async () => {
    for (const jar of [s.MD, s.RECEPTION]) expect((await A(app, jar).get('/api/v1/admin/notifications')).status).toBe(403);
    const l = await A(app, s.admin).get('/api/v1/admin/notifications?channel=SMS&status=SKIPPED');
    expect(l.status).toBe(200);
    expect(l.body.items.every((x: { channel: string; status: string; skipReason: string }) => x.channel === 'SMS' && x.status === 'SKIPPED' && x.skipReason === 'CHANNEL_INACTIVE')).toBe(true);
    expect(Object.keys(l.body.counts).sort()).toEqual(['failed', 'queued', 'retrying', 'sent', 'skipped']);
    const d = await A(app, s.admin).get(`/api/v1/admin/notifications/${l.body.items[0].id}`);
    expect(d.body.message.body.length).toBeGreaterThan(0);
    expect(JSON.stringify(d.body)).not.toMatch(/\+91\d{10}|@example\.test|mobile|email"/);
    for (const m of ['post', 'put', 'patch', 'delete'] as const) {
      const res = await (require('supertest')(app.getHttpServer())[m](`/api/v1/admin/notifications/${l.body.items[0].id}`));
      expect([401, 403, 404]).toContain(res.status);
    }
  });

  it('templates: allow-listed variables only; external drafts inactive and not production-approved (the database refuses activating them); read-only API', async () => {
    const t = (await A(app, s.admin).get('/api/v1/admin/notification-templates')).body;
    const PHASE_10 = ['NO_SHOW', 'MEETING_COMPLETED', 'SLOT_ENDING_10_MIN']; // added by migration 0039 (Phase 10)
    expect(t.filter((x: { event: string }) => !PHASE_10.includes(x.event)).length).toBe(139); // + 5 GP PRM templates (migration 0054: PRM_UPDATE ×3, PRM_STAFF_UPDATE ×2); + 7 IRM (0064: IRM_WELCOME ×3, IRM_UPDATE ×3, IRM_STAFF_UPDATE); + 1 IRM (0068: IRM_STAFF_UPDATE email)
    expect(t.filter((x: { event: string }) => PHASE_10.includes(x.event)).length).toBe(12);
    for (const x of t) for (const v of templateVariables(`${x.title} ${x.subject ?? ''} ${x.body}`)) expect(ALLOWED_VARS).toContain(v);
    expect(t.filter((x: { channel: string }) => x.channel !== 'IN_APP').every((x: { active: boolean; approvedForProduction: boolean }) => !x.active && !x.approvedForProduction)).toBe(true);
    await expect(pool.query(`UPDATE platform.notification_templates SET is_active = true WHERE channel = 'SMS'`)).rejects.toThrow(/tpl_external_inactive_in_phase9/);
    expect((await A(app, s.MD).get('/api/v1/admin/notification-templates')).status).toBe(403);
    expect((await A(app, s.admin).post('/api/v1/admin/notification-templates', {})).status).toBe(404);
  });

  it('test drivers are refused in staging and production', () => {
    const keep = { ...process.env };
    try {
      for (const env of ['production', 'staging']) {
        Object.assign(process.env, { APP_ENV: env, NOTIFY_SMS_DRIVER: 'test', PUBLIC_WEB_URL: 'https://example.test', OTP_DELIVERY_MODE: 'test' });
        expect(() => loadConfig()).toThrow(/NOTIFY_SMS_DRIVER=test is not allowed|SMS provider|OTP/);
      }
      // Phase 13: staging needs email OTP, so give it a valid (fake) SMTP configuration to reach the notification check
      Object.assign(process.env, { APP_ENV: 'staging', NOTIFY_SMS_DRIVER: 'test', PUBLIC_WEB_URL: 'https://example.test', OTP_DELIVERY_MODE: 'email',
        SMTP_HOST: 'smtp.example.test', SMTP_PORT: '465', SMTP_USER: 'otp@example.test', SMTP_PASSWORD: 'not-a-real-password', OTP_EMAIL_FROM: 'otp@example.test' });
      expect(() => loadConfig()).toThrow(/NOTIFY_SMS_DRIVER=test is not allowed in staging/);
      Object.assign(process.env, { APP_ENV: 'development', NOTIFY_SMS_DRIVER: 'twilio' });
      expect(() => loadConfig()).toThrow(/must be "none" or "test"/);
    } finally {
      process.env = keep;
    }
  });
});
