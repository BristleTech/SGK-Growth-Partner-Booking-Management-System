import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { NotificationDispatcher } from '../src/notifications/notification-dispatcher';
import { api } from './booking-helpers';
import { TestClock, createTestApp } from './helpers';
import { A, confirmed } from './ops-helpers';
import { R, ntfRows, ok, passLink, passes, put } from './reception-helpers';
import { testPool } from './test-db';
import { Staff, request, staffJars } from './workflow-helpers';

/** Phase 10 — Reception. Clock: Mon 22 Mar 2027 (IST). Dates used: 22 Mar – 3 Apr 2027. */
describe('Phase 10 — Reception: board, search, view, check-in, no-show, completion, alert, notifications, permissions', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  const clock = new TestClock(new Date('2027-03-22T08:00:00+05:30'));
  const today = (d: string, hm: string) => clock.setIst(`${d} ${hm}`);

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
  });
  beforeEach(() => clock.setIst('2027-03-22 08:00'));
  afterAll(async () => {
    await pool.query(`UPDATE platform.system_settings SET value = '15' WHERE key = 'late_arrival_grace_minutes'`);
    await app.close();
    await pool.end();
  });

  it('check-in by search (MANUAL_SEARCH): one transaction — record, CHECKED_IN, QR revoked, audit; old QR is QR_INVALID; alert scheduled; no CHECKED_IN message', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-03-22', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'NONE' }); // 11:00–12:00
    const link = await passLink(app, r.p.jar, r.ref);
    today('2027-03-22', '10:40');
    const details = await R(app, s.RECEPTION).get(`/api/v1/reception/bookings/${r.id}/check-in-details`);
    expect(details.body.guests[0].mobile).toMatch(/^\+91\d{10}$/); // full mobile only in the check-in pop-up (R8)
    expect((await R(app, s.RECEPTION).get(`/api/v1/reception/bookings/${r.id}`)).body.guests[0].mobile).toMatch(/••\d{3}$/);
    const c = await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, { ...ok, notes: 'Arrived with 1 guest' });
    expect(c.status).toBe(200);
    expect(c.body).toMatchObject({ status: 'CHECKED_IN', checkIn: { method: 'MANUAL_SEARCH', guestsPresent: 1 }, lane: 'IN_MEETING' });
    expect(await passes(pool, r.id)).toEqual([{ active: false, revoke_reason: 'CHECKED_IN' }]);
    expect((await api(app, s.RECEPTION).post('/api/v1/reception/qr/verify', { qrPayload: link })).body.error.code).toBe('QR_INVALID');
    const alert = await ntfRows(pool, r.id, 'SLOT_ENDING_10_MIN');
    expect(alert.map((x) => `${x.channel}:${x.status}`).sort()).toEqual(['EMAIL:SKIPPED', 'IN_APP:QUEUED', 'SMS:SKIPPED', 'WHATSAPP:SKIPPED']);
    expect(alert.find((x) => x.channel === 'IN_APP')!.scheduled_at.toISOString()).toBe(new Date('2027-03-22T11:50:00+05:30').toISOString());
    expect(Number((await pool.query(`SELECT count(*) FROM platform.notifications WHERE booking_id = $1 AND event_type IN ('CHECKED_IN', 'BOOKING_CHECKED_IN')`, [r.id])).rows[0].count)).toBe(0);
    expect(Number((await pool.query(`SELECT count(*) FROM platform.notifications WHERE booking_id = $1 AND recipient_type = 'STAFF' AND created_at >= now() - interval '1 minute' AND event_type = 'SLOT_ENDING_10_MIN'`, [r.id])).rows[0].count)).toBe(0);
    const audit = (await pool.query(`SELECT metadata FROM platform.audit_events WHERE entity_id = $1 AND action = 'BOOKING_CHECKED_IN'`, [r.id])).rows[0];
    expect(audit.metadata).toMatchObject({ method: 'MANUAL_SEARCH', guestsPresent: 1, cabinCode: 'CAB-LOTUS' });
    expect((await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, ok)).body.error.code).toBe('BOOKING_ALREADY_CHECKED_IN');
  });

  it('check-in after scanning (QR_SCAN) needs this booking’s valid pass; anything else is QR_INVALID; BOARD is not a method', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-03-22', cabinCode: 'CAB-NANDI', slotCode: 'SGK-02', dm: 'NONE' });
    const other = await confirmed(app, pool, s, { date: '2027-03-22', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-02', dm: 'NONE' });
    const link = await passLink(app, r.p.jar, r.ref);
    const otherLink = await passLink(app, other.p.jar, other.ref);
    today('2027-03-22', '10:55');
    expect((await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, { ...ok, method: 'BOARD' })).body.error.details.fields.method).toBeDefined();
    expect((await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, { ...ok, method: 'QR_SCAN' })).body.error.code).toBe('QR_INVALID');
    expect((await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, { ...ok, method: 'QR_SCAN', qrPayload: otherLink })).body.error.code).toBe('QR_INVALID');
    expect((await api(app, s.RECEPTION).post('/api/v1/reception/qr/verify', { qrPayload: link })).body.outcome).toBe('VALID'); // read-only (R5b)
    const c = await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, { ...ok, method: 'QR_SCAN', qrPayload: link });
    expect(c.body.checkIn.method).toBe('QR_SCAN');
    expect((await pool.query(`SELECT verification_method FROM booking.check_ins WHERE booking_id = $1`, [r.id])).rows[0].verification_method).toBe('QR_SCAN');
  });

  it('check-in is refused outside the meeting day / after the slot, for a wrong head-count, unticked boxes, pending bookings, and for leaders and partners', async () => {
    const fut = await confirmed(app, pool, s, { date: '2027-03-23', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });
    expect((await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${fut.id}/check-in`, ok)).body.error.code).toBe('CHECKIN_WINDOW_CLOSED');
    const r = await confirmed(app, pool, s, { date: '2027-03-22', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-02', dm: 'NONE', guests: [{ name: 'One Guest', mobile: '9876512001' }] });
    today('2027-03-22', '09:00'); // 2 h early: allowed (R6), the view flags it
    expect((await R(app, s.RECEPTION).get(`/api/v1/reception/bookings/${r.id}`)).body.arrivingEarly).toBe(true);
    for (const [b, field] of [[{ ...ok, guestsPresent: 0 }, 'guestsPresent'], [{ ...ok, guestsPresent: 2 }, 'guestsPresent'], [{ ...ok, photoIdVerified: false }, 'photoIdVerified'], [{ ...ok, cabinReady: undefined }, 'cabinReady']] as const) {
      expect((await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, b)).body.error.details.fields[field]).toBeDefined();
    }
    for (const jar of [s.MD, s.CEO, r.p.jar]) expect((await R(app, jar).post(`/api/v1/reception/bookings/${r.id}/check-in`, ok)).status).toBe(403);
    today('2027-03-22', '12:00');
    expect((await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, ok)).body.error.code).toBe('CHECKIN_WINDOW_CLOSED');
    today('2027-03-22', '08:00');
    const pend = await request(app, pool, { date: '2027-03-22', cabinCode: 'CAB-SURYA', slotCode: 'SGK-05', dm: 'NONE' });
    expect((await R(app, s.RECEPTION).get(`/api/v1/reception/bookings/${pend.id}`)).status).toBe(404);
    expect((await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${pend.id}/check-in`, ok)).status).toBe(404);
  });

  it('no-show: only after start + grace (15, Admin-editable); revokes the QR in the same step; partner told; old QR is QR_INVALID; later days allowed', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-03-22', cabinCode: 'CAB-SURYA', slotCode: 'SGK-03', dm: 'NONE' }); // 12:00
    const link = await passLink(app, r.p.jar, r.ref);
    today('2027-03-22', '12:14');
    expect((await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/no-show`)).body.error.code).toBe('GRACE_NOT_ELAPSED');
    expect((await put(app, s.admin, '/api/v1/admin/settings', { lateArrivalGraceMinutes: 25 })).body.error.details.fields.lateArrivalGraceMinutes).toBeDefined();
    expect((await put(app, s.admin, '/api/v1/admin/settings', { lateArrivalGraceMinutes: 10 })).body.reception).toMatchObject({ lateArrivalGraceMinutes: 10, noShowMode: 'MANUAL' });
    const n = await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/no-show`);
    expect(n.body.status).toBe('NO_SHOW');
    await put(app, s.admin, '/api/v1/admin/settings', { lateArrivalGraceMinutes: 15 });
    expect(await passes(pool, r.id)).toEqual([{ active: false, revoke_reason: 'NO_SHOW' }]);
    expect((await api(app, s.RECEPTION).post('/api/v1/reception/qr/verify', { qrPayload: link })).body.error.code).toBe('QR_INVALID');
    const ns = await ntfRows(pool, r.id, 'NO_SHOW');
    expect(ns.map((x) => `${x.recipient_type}:${x.channel}:${x.status}`).sort()).toEqual(['GROWTH_PARTNER:EMAIL:SKIPPED', 'GROWTH_PARTNER:IN_APP:SENT', 'GROWTH_PARTNER:SMS:SKIPPED', 'GROWTH_PARTNER:WHATSAPP:SKIPPED']);
    const mine = await api(app, r.p.jar).get('/api/v1/notifications');
    expect(mine.body.items[0]).toMatchObject({ title: 'Marked as no-show', body: 'We missed you for Surya, Mon 22 Mar, 12:00 PM–1:00 PM. Book a new slot any time.' });
    expect((await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/no-show`)).body.error.code).toBe('INVALID_STATE_TRANSITION');
    // an unhandled booking from an earlier day can still be marked
    const old = await confirmed(app, pool, s, { date: '2027-03-22', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-07', dm: 'NONE' });
    today('2027-03-23', '09:00');
    expect((await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${old.id}/no-show`)).body.status).toBe('NO_SHOW');
    for (const jar of [s.MD, old.p.jar]) expect((await R(app, jar).post(`/api/v1/reception/bookings/${old.id}/no-show`)).status).toBe(403);
  });

  it('completion: outcome list, "Other" needs a note, follow-up date (today or later) and owner; one outcome; partner told; Admin sees the outcome, partner does not', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-03-22', cabinCode: 'CAB-NANDI', slotCode: 'SGK-04', dm: 'NONE' }); // 15:00
    expect((await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/complete`, { outcomeCode: 'DEAL_PROGRESSED' })).body.error.code).toBe('INVALID_STATE_TRANSITION');
    today('2027-03-22', '14:55');
    await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/check-in`, ok);
    const opts = (await R(app, s.RECEPTION).get('/api/v1/reference-options/MEETING_OUTCOME')).body.map((o: { label: string }) => o.label);
    expect(opts).toEqual(['Positive – next step', 'Needs follow-up', 'Deal progressed', 'Not interested', 'Other']);
    expect((await R(app, s.RECEPTION).get('/api/v1/reference-options/FOLLOW_UP_OWNER')).body.map((o: { label: string }) => o.label)).toEqual(['Relationship manager', 'Business Development Manager', 'MD office', 'CEO office']);
    const bad = async (b: object) => (await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/complete`, b)).body.error.details.fields;
    expect((await bad({ outcomeCode: 'OTHER' })).notes).toBeDefined();
    expect((await bad({ outcomeCode: 'NEEDS_FOLLOW_UP', followUpRequired: true, followUpOwnerCode: 'MD_OFFICE' })).followUpDate).toBeDefined();
    expect((await bad({ outcomeCode: 'NEEDS_FOLLOW_UP', followUpRequired: true, followUpDate: '2027-03-21', followUpOwnerCode: 'MD_OFFICE' })).followUpDate).toBeDefined();
    expect((await bad({ outcomeCode: 'NEEDS_FOLLOW_UP', followUpRequired: true, followUpDate: '2027-03-29' })).followUpOwnerCode).toBeDefined();
    today('2027-03-22', '15:40');
    const c = await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/complete`, { outcomeCode: 'OTHER', notes: 'Wants revised plans', followUpRequired: true, followUpDate: '2027-03-22', followUpOwnerCode: 'CEO_OFFICE' });
    expect(c.body.status).toBe('COMPLETED');
    expect((await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${r.id}/complete`, { outcomeCode: 'DEAL_PROGRESSED' })).body.error.code).toBe('INVALID_STATE_TRANSITION');
    const mc = await ntfRows(pool, r.id, 'MEETING_COMPLETED');
    expect(mc.filter((x) => x.channel === 'IN_APP')).toHaveLength(1);
    expect((await A(app, s.admin).get(`/api/v1/admin/bookings/${r.id}`)).body.outcome).toMatchObject({ label: 'Other', notes: 'Wants revised plans', followUp: { date: '2027-03-22', owner: 'CEO office' } });
    const pv = await api(app, r.p.jar).get(`/api/v1/bookings/${r.ref}`);
    expect(pv.body.status).toBe('COMPLETED');
    expect(JSON.stringify(pv.body)).not.toMatch(/Wants revised plans|CEO_OFFICE|"outcome"/);
    expect((await api(app, r.p.jar).get(`/api/v1/bookings/${r.ref}/qr-pass`)).body.error.code).toBe('QR_NOT_ISSUED');
    expect(JSON.stringify((await R(app, s.RECEPTION).get(`/api/v1/reception/bookings/${r.id}`)).body)).not.toMatch(/Wants revised plans|agenda/i);
    // the 10-minute alert of a completed meeting is skipped when due
    today('2027-03-22', '15:50');
    await app.get(NotificationDispatcher).run();
    expect((await ntfRows(pool, r.id, 'SLOT_ENDING_10_MIN')).find((x) => x.channel === 'IN_APP')).toMatchObject({ status: 'SKIPPED', skip_reason: 'NO_LONGER_RELEVANT' });
  });

  it('10-minute alert: sent to the partner when due; none when checked in after end − 10 minutes; Reception gets no notification', async () => {
    const a = await confirmed(app, pool, s, { date: '2027-03-22', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-05', dm: 'NONE' }); // 16:00–17:00
    const b = await confirmed(app, pool, s, { date: '2027-03-22', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-05', dm: 'NONE' });
    today('2027-03-22', '16:05');
    await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${a.id}/check-in`, ok);
    today('2027-03-22', '16:52');
    await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${b.id}/check-in`, ok);
    expect(await ntfRows(pool, b.id, 'SLOT_ENDING_10_MIN')).toEqual([]);
    today('2027-03-22', '16:50');
    await app.get(NotificationDispatcher).run();
    expect((await ntfRows(pool, a.id, 'SLOT_ENDING_10_MIN')).find((x) => x.channel === 'IN_APP')!.status).toBe('SENT');
    const board = await R(app, s.RECEPTION).get('/api/v1/reception/today');
    expect(board.body.items.find((x: { id: string }) => x.id === a.id)).toMatchObject({ lane: 'IN_MEETING', badge: 'ALERT_10', partnerNotified: true });
    expect((await R(app, s.RECEPTION).get('/api/v1/notifications')).body.total).toBe(0);
  });

  it('board: lanes, badges and actions by time; outcome only in today’s Done lane', async () => {
    const e = await confirmed(app, pool, s, { date: '2027-03-24', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03', dm: 'NONE' }); // 12:00
    const l = await confirmed(app, pool, s, { date: '2027-03-24', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'NONE' }); // 10:00
    const ended = await confirmed(app, pool, s, { date: '2027-03-24', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-01', dm: 'NONE' });
    const m = await confirmed(app, pool, s, { date: '2027-03-24', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-02', dm: 'NONE' }); // 11:00
    today('2027-03-24', '10:58');
    await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${m.id}/check-in`, ok);
    today('2027-03-24', '11:30');
    const by = async () => Object.fromEntries((await R(app, s.RECEPTION).get('/api/v1/reception/today')).body.items.map((x: { id: string }) => [x.id, x]));
    let b = await by();
    expect(b[e.id]).toMatchObject({ lane: 'EXPECTED', badge: 'ARRIVING', actions: ['CHECK_IN', 'OPEN'] });
    expect(b[l.id]).toMatchObject({ lane: 'EXPECTED', badge: 'SLOT_ENDED', actions: ['NO_SHOW', 'OPEN'] });
    expect(b[m.id]).toMatchObject({ lane: 'IN_MEETING', badge: 'IN_MEETING', actions: ['COMPLETE', 'OPEN'] });
    today('2027-03-24', '10:20');
    b = await by();
    expect(b[l.id]).toMatchObject({ badge: 'LATE', detail: '20 min late', actions: ['CHECK_IN', 'NO_SHOW', 'OPEN'] });
    expect(b[e.id]).toMatchObject({ badge: 'EXPECTED', actions: ['CHECK_IN', 'OPEN'] });
    today('2027-03-24', '12:05');
    b = await by();
    expect(b[m.id]).toMatchObject({ badge: 'OVERRUN', detail: 'Overrun 5 min' });
    await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${m.id}/complete`, { outcomeCode: 'POSITIVE_NEXT_STEP' });
    await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${ended.id}/no-show`);
    b = await by();
    expect(b[m.id]).toMatchObject({ lane: 'DONE', outcome: { label: 'Positive – next step', followUp: null } });
    expect(b[ended.id]).toMatchObject({ lane: 'DONE', badge: 'NO_SHOW' });
    today('2027-03-25', '09:00');
    const yesterday = (await R(app, s.RECEPTION).get('/api/v1/reception/today?date=2027-03-24')).body.items.find((x: { id: string }) => x.id === m.id);
    expect(yesterday.outcome).toBeUndefined(); // R15: only that day's Done lane
  });

  it('search: six keys, only the four Reception statuses, masked mobiles, and one masked security record per submitted search', async () => {
    const mobile = '9876513579';
    const r = await confirmed(app, pool, s, { date: '2027-03-26', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE', guests: [{ name: 'Zubin Searchable', mobile }] });
    const pend = await request(app, pool, { date: '2027-03-26', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'NONE', guests: [{ name: 'Zubin Pending', mobile: '9876513580' }] });
    const p = (await pool.query(`SELECT p.gp_id, p.full_name, p.mobile_e164 FROM booking.bookings b JOIN partner.growth_partners p ON p.id = b.growth_partner_id WHERE b.id = $1`, [r.id])).rows[0];
    for (const q of [r.ref, p.gp_id, p.full_name, p.mobile_e164.slice(-10), 'Zubin Searchable', mobile]) {
      const res = await R(app, s.RECEPTION).get(`/api/v1/reception/bookings/search?q=${encodeURIComponent(q)}`);
      expect(res.body.items.map((x: { id: string }) => x.id)).toContain(r.id);
      expect(res.body.items.map((x: { id: string }) => x.id)).not.toContain(pend.id);
    }
    const res = await R(app, s.RECEPTION).get(`/api/v1/reception/bookings/search?q=Zubin`);
    expect(JSON.stringify(res.body)).not.toContain(mobile);
    expect(res.body.items[0].guests[0].mobile).toBe('+91 98765 ••579');
    const audits = (await pool.query(`SELECT category, metadata FROM platform.audit_events WHERE action = 'RECEPTION_SEARCH' ORDER BY id DESC LIMIT 2`)).rows;
    expect(audits[0]).toMatchObject({ category: 'SECURITY', metadata: { query: 'Z…(5)', results: 1 } });
    const mob = (await pool.query(`SELECT metadata FROM platform.audit_events WHERE action = 'RECEPTION_SEARCH' AND metadata->>'query' LIKE '%579'`)).rows;
    expect(mob.length).toBeGreaterThan(0);
    expect(JSON.stringify(mob)).not.toContain(mobile);
    for (const jar of [s.MD, r.p.jar]) expect((await R(app, jar).get('/api/v1/reception/bookings/search?q=Zubin')).status).toBe(403);
  });

  it('permissions and database rules: Reception has exactly the three; inconsistent rows are refused; no delete grants', async () => {
    expect((await R(app, s.RECEPTION).get('/api/v1/auth/me')).body.permissions).toEqual(['booking.no_show', 'checkin.create', 'meeting.complete']);
    for (const jar of [s.MD, s.CEO, s.BDM]) expect((await R(app, jar).get('/api/v1/reception/today')).status).toBe(403);
    const r = await confirmed(app, pool, s, { date: '2027-03-29', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });
    await pool.query(`UPDATE booking.qr_passes SET active = false, revoked_at = now(), revoke_reason = 'TEST' WHERE booking_id = $1`, [r.id]);
    await expect(pool.query(`UPDATE booking.bookings SET status = 'CHECKED_IN' WHERE id = $1`, [r.id])).rejects.toThrow(/without a check-in record/);
    const staffId = (await pool.query('SELECT id FROM identity.staff_users LIMIT 1')).rows[0].id;
    await expect(pool.query(`INSERT INTO booking.check_ins (booking_id, checked_in_at, checked_in_by, cabin_confirmed_id, guests_present, photo_id_verified, cabin_ready, verification_method)
      SELECT id, now(), $2, cabin_id, 1, true, true, 'MANUAL_SEARCH' FROM booking.bookings WHERE id = $1`, [r.id, staffId])).rejects.toThrow(/check-in record on booking/);
    await expect(pool.query(`INSERT INTO booking.check_ins (booking_id, checked_in_at, checked_in_by, cabin_confirmed_id, guests_present, photo_id_verified, cabin_ready, verification_method)
      SELECT id, now(), $2, cabin_id, 1, true, true, 'BOARD' FROM booking.bookings WHERE id = $1`, [r.id, staffId])).rejects.toThrow(/verification_method/);
    const grants = (await pool.query(`SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = 'sgk_app_role' AND table_name IN ('check_ins', 'meeting_outcomes') ORDER BY 1, 2`)).rows;
    expect(grants.map((g) => `${g.table_name}:${g.privilege_type}`)).toEqual(['check_ins:INSERT', 'check_ins:SELECT', 'meeting_outcomes:INSERT', 'meeting_outcomes:SELECT']);
  });
});
