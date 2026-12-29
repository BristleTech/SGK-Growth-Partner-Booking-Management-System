import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../src/audit/audit.service';
import { JobsService } from '../src/jobs/jobs.service';
import { api, guestList } from './booking-helpers';
import { register } from './fixtures';
import { TestClock, cookieHeader, createTestApp } from './helpers';
import { A, activePartner, confirmed, manual, patch } from './ops-helpers';
import { PARTNER_SET, STAFF_SET, activeIds, rowsFor, summarise } from './notif-helpers';
import { testPool } from './test-db';
import { Staff, request, staffJars } from './workflow-helpers';

/** The approved Phase 9 matrix (§1). Clock: Mon 15 Feb 2027, 09:00 IST. Dates used: 16 Feb – 5 Mar 2027. */
describe('Phase 9 — every approved event reaches exactly the approved recipients and channels', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  const clock = new TestClock(new Date('2027-02-15T09:00:00+05:30'));
  let admins: string[];

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
    admins = await activeIds(pool, 'ADMIN');
  });
  beforeEach(async () => {
    clock.setIst('2027-02-15 09:00');
    admins = await activeIds(pool, 'ADMIN');
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  const partnerOnly = (r: ReturnType<typeof summarise>) => expect(r).toMatchObject({ partnerChannels: PARTNER_SET, staffIds: [] });
  const partnerAndAdmins = (r: ReturnType<typeof summarise>) => {
    expect(r.partnerChannels).toEqual(PARTNER_SET);
    expect(r.staffIds).toEqual(admins);
    expect(r.staffChannels).toEqual(STAFF_SET);
  };

  it('registration, resubmission, activation and rejection (#1–#4)', async () => {
    const { res, jar, mobile } = await register(app);
    const pid = res.body.partner.id;
    partnerAndAdmins(summarise(await rowsFor(pool, { partnerId: pid }), 'GP_REGISTRATION_SUBMITTED'));
    await A(app, s.admin).post(`/api/v1/admin/growth-partners/${pid}/reject`, { reasonCode: 'DOCUMENT_UNCLEAR' });
    const rej = await rowsFor(pool, { partnerId: pid, event: 'GP_REJECTED' });
    partnerOnly(summarise(rej, 'GP_REJECTED'));
    expect(rej.find((x) => x.channel === 'IN_APP')!.rendered_body).toBe('Reason: Document unclear or unreadable. You can update your details and resubmit.');
    let r = require('supertest')(app.getHttpServer()).post('/api/v1/growth-partners/me/resubmit').set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf);
    // Phase 13: the verified email is kept (a verified address cannot be replaced at resubmission)
    for (const [k, v] of Object.entries({ fullName: 'Ravi Kumar', email: `ravi.${mobile}@example.test`, age: '43', gender: 'MALE', categoryId: '2', consent: 'true' })) r = r.field(k, v);
    expect((await r).status).toBe(200);
    partnerAndAdmins(summarise(await rowsFor(pool, { partnerId: pid }), 'GP_REGISTRATION_RESUBMITTED'));
    await A(app, s.admin).post(`/api/v1/admin/growth-partners/${pid}/activate`, { checked: true });
    partnerOnly(summarise(await rowsFor(pool, { partnerId: pid }), 'GP_ACTIVATED'));
  });

  it('submission, sending to the leader (that leader only), leader approval and Admin confirmation with the QR message (#5, #8, #10, #18)', async () => {
    const r = await request(app, pool, { date: '2027-02-16', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'CEO' });
    partnerAndAdmins(summarise(await rowsFor(pool, { bookingId: r.id }), 'BOOKING_SUBMITTED'));
    await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/route`);
    const routed = summarise(await rowsFor(pool, { bookingId: r.id }), 'BOOKING_SENT_TO_LEADER');
    expect(routed.partnerChannels).toEqual(PARTNER_SET);
    expect(routed.staffIds).toEqual(await activeIds(pool, 'CEO'));
    await A(app, s.CEO).post(`/api/v1/leadership/requests/${r.id}/approve`);
    partnerAndAdmins(summarise(await rowsFor(pool, { bookingId: r.id }), 'LEADERSHIP_APPROVED'));
    await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true });
    const all = await rowsFor(pool, { bookingId: r.id });
    partnerOnly(summarise(all, 'BOOKING_CONFIRMED'));
    expect(all.find((x) => x.event_type === 'BOOKING_CONFIRMED' && x.channel === 'IN_APP')!.rendered_body).toBe(`Lotus, Tue 16 Feb, 11:00 AM–12:00 PM is confirmed. Show your QR pass ${r.ref} at reception.`);
    expect(all.some((x) => x.event_type === 'QR_ISSUED' || x.event_type.startsWith('FOR_INFORMATION'))).toBe(false);
  });

  it('"No specific person" confirmation: partner only, no leader "For information" (#18, N6b)', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-02-16', cabinCode: 'CAB-NANDI', slotCode: 'SGK-02', dm: 'NONE' });
    const c = summarise(await rowsFor(pool, { bookingId: r.id }), 'BOOKING_CONFIRMED');
    partnerOnly(c);
  });

  it('leader rejection, Admin rejection (#11, #12)', async () => {
    const a = await request(app, pool, { date: '2027-02-17', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'BDM' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${a.id}/route`);
    await A(app, s.BDM).post(`/api/v1/leadership/requests/${a.id}/reject`, { reasonCode: 'SCHEDULE_CONFLICT', message: 'Travelling' });
    const lr = await rowsFor(pool, { bookingId: a.id });
    partnerAndAdmins(summarise(lr, 'LEADERSHIP_REJECTED'));
    expect(lr.find((x) => x.event_type === 'LEADERSHIP_REJECTED' && x.recipient_type === 'GROWTH_PARTNER' && x.channel === 'IN_APP')!.rendered_body).toContain('Reason: Schedule conflict — Travelling');
    const b = await request(app, pool, { date: '2027-02-17', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'NONE' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${b.id}/reject`, { reasonCode: 'NOT_RELEVANT_NOW' });
    partnerOnly(summarise(await rowsFor(pool, { bookingId: b.id }), 'BOOKING_REJECTED_BY_ADMIN'));
  });

  it('suggested slot, accept and decline — the suggesting leader is told (#13–#15, N6a)', async () => {
    const a = await request(app, pool, { date: '2027-02-18', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'MD' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${a.id}/route`);
    await A(app, s.MD).post(`/api/v1/leadership/requests/${a.id}/suggest-slot`, { date: '2027-02-18', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03' });
    partnerAndAdmins(summarise(await rowsFor(pool, { bookingId: a.id }), 'ALTERNATIVE_SLOT_SUGGESTED'));
    await api(app, a.p.jar).post(`/api/v1/bookings/${a.ref}/alternative/accept`);
    const acc = summarise(await rowsFor(pool, { bookingId: a.id }), 'ALTERNATIVE_SLOT_ACCEPTED');
    const mdUser = (await pool.query(`SELECT decision_by FROM booking.booking_decisions WHERE booking_id = $1 AND decision = 'NEW_SLOT_SUGGESTED'`, [a.id])).rows[0].decision_by;
    expect(acc.partnerChannels).toEqual(PARTNER_SET);
    expect(acc.staffIds).toEqual([...admins, mdUser].sort());
    const b = await request(app, pool, { date: '2027-02-18', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'MD' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${b.id}/route`);
    await A(app, s.MD).post(`/api/v1/leadership/requests/${b.id}/suggest-slot`, { date: '2027-02-18', cabinCode: 'CAB-NANDI', slotCode: 'SGK-04' });
    await api(app, b.p.jar).post(`/api/v1/bookings/${b.ref}/alternative/decline`);
    const dec = summarise(await rowsFor(pool, { bookingId: b.id }), 'ALTERNATIVE_SLOT_DECLINED');
    expect(dec.partnerChannels).toEqual([]);
    expect(dec.staffIds).toEqual([...admins, mdUser].sort());
  });

  it('expiry (job) and cancellations by partner and by SGK (#17, #20, #21)', async () => {
    const jobs = new JobsService(pool, clock, app.get(AuditService));
    const e = await request(app, pool, { date: '2027-02-15', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-07', dm: 'NONE' });
    clock.setIst('2027-02-15 18:00');
    await jobs.expirePendingBookings();
    partnerAndAdmins(summarise(await rowsFor(pool, { bookingId: e.id }), 'BOOKING_EXPIRED'));
    clock.setIst('2027-02-15 09:00');
    const c = await request(app, pool, { date: '2027-02-19', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });
    await api(app, c.p.jar).post(`/api/v1/bookings/${c.ref}/cancel`);
    partnerAndAdmins(summarise(await rowsFor(pool, { bookingId: c.id }), 'BOOKING_CANCELLED'));
    const d = await confirmed(app, pool, s, { date: '2027-02-19', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'NONE' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${d.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' });
    const sg = await rowsFor(pool, { bookingId: d.id });
    partnerOnly(summarise(sg, 'BOOKING_CANCELLED_BY_SGK'));
    expect(sg.find((x) => x.event_type === 'BOOKING_CANCELLED_BY_SGK' && x.channel === 'IN_APP')!.rendered_body).toContain('was cancelled: Office closure.');
  });

  it('Phase 7 operations: edit, cabin move, move back to the leader, manual booking, reschedules (#5, #6, #7, #9, #19, #22, #23)', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-02-22', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'CEO' });
    await patch(app, s.admin, `/api/v1/admin/bookings/${r.id}`, { agenda: 'Updated agenda for the land title review and the payment schedule.' });
    partnerOnly(summarise(await rowsFor(pool, { bookingId: r.id }), 'BOOKING_UPDATED_BY_SGK'));
    await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/change-slot`, { date: '2027-02-22', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-01' });
    partnerOnly(summarise(await rowsFor(pool, { bookingId: r.id }), 'BOOKING_MOVED_BY_SGK'));
    await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/change-slot`, { date: '2027-02-23', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-01' });
    const back = summarise(await rowsFor(pool, { bookingId: r.id }), 'BOOKING_SENT_BACK_TO_LEADER');
    expect(back.partnerChannels).toEqual(PARTNER_SET);
    expect(back.staffIds).toEqual(await activeIds(pool, 'CEO'));
    const p = await activePartner(app, pool);
    const m = await manual(app, s, p.id, '2027-02-24', 'CAB-SURYA', 'SGK-02');
    partnerOnly(summarise(await rowsFor(pool, { bookingId: m.booking.body.id }), 'BOOKING_CREATED_BY_SGK'));
    expect((await rowsFor(pool, { bookingId: m.booking.body.id })).some((x) => x.event_type === 'BOOKING_SUBMITTED')).toBe(false);
    // partner reschedule → RESCHEDULE_REQUESTED to partner + Admins; confirmation → ONE BOOKING_RESCHEDULED, no BOOKING_CONFIRMED for the new booking
    const o = await confirmed(app, pool, s, { date: '2027-02-25', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03', dm: 'NONE' });
    const h = await api(app, o.p.jar).post('/api/v1/booking-holds', { date: '2027-02-26', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03' });
    const n = await api(app, o.p.jar).post(`/api/v1/bookings/${o.ref}/reschedule`, { holdId: h.body.holdId });
    const childId = (await pool.query('SELECT id FROM booking.bookings WHERE reference_id = $1', [n.body.referenceId])).rows[0].id;
    partnerAndAdmins(summarise(await rowsFor(pool, { bookingId: childId }), 'RESCHEDULE_REQUESTED'));
    await A(app, s.admin).post(`/api/v1/admin/bookings/${childId}/confirm`, { verified: true });
    const child = await rowsFor(pool, { bookingId: childId });
    partnerOnly(summarise(child, 'BOOKING_RESCHEDULED'));
    expect(child.some((x) => x.event_type === 'BOOKING_CONFIRMED')).toBe(false);
    // Admin-started reschedule → partner only
    const o2 = await confirmed(app, pool, s, { date: '2027-03-01', cabinCode: 'CAB-NANDI', slotCode: 'SGK-03', dm: 'NONE' });
    const pid = (await pool.query('SELECT growth_partner_id FROM booking.bookings WHERE id = $1', [o2.id])).rows[0].growth_partner_id;
    const ah = await A(app, s.admin).post('/api/v1/admin/booking-holds', { partnerId: pid, date: '2027-03-02', cabinCode: 'CAB-NANDI', slotCode: 'SGK-03' });
    const an = await A(app, s.admin).post(`/api/v1/admin/bookings/${o2.id}/reschedule`, { holdId: ah.body.holdId });
    partnerOnly(summarise(await rowsFor(pool, { bookingId: an.body.id }), 'RESCHEDULE_CREATED_BY_SGK'));
    void guestList;
  });

  it('external rows are always SKIPPED · Channel inactive with no provider id; no guest or Reception rows; no sensitive content', async () => {
    const ext = await pool.query(`SELECT status, skip_reason, provider_message_id, attempts FROM platform.notifications WHERE channel <> 'IN_APP' AND source_audit_id IS NOT NULL`);
    expect(ext.rows.length).toBeGreaterThan(0);
    expect(ext.rows.every((x) => x.status === 'SKIPPED' && x.skip_reason === 'CHANNEL_INACTIVE' && x.provider_message_id === null && x.attempts === 0)).toBe(true);
    const staffExternal = await pool.query(`SELECT DISTINCT channel FROM platform.notifications WHERE recipient_type = 'STAFF' AND channel <> 'IN_APP'`);
    expect(staffExternal.rows.map((x) => x.channel)).toEqual(['EMAIL']);
    const reception = await activeIds(pool, 'RECEPTION');
    expect(Number((await pool.query(`SELECT count(*) FROM platform.notifications WHERE recipient_id = ANY($1::uuid[])`, [reception])).rows[0].count)).toBe(0);
    expect(Number((await pool.query(`SELECT count(*) FROM platform.notifications WHERE recipient_type::text NOT IN ('GROWTH_PARTNER', 'STAFF', 'INVESTOR')`)).rows[0].count)).toBe(0);
    // GP PRM in-app notices show SGK's own comment to the partner (e.g. "upload a clear PAN card") by design; their
    // email / WhatsApp rows carry only a fixed line and stay checked here. Other suites share this database.
    const bodies = (await pool.query(`SELECT rendered_title || ' ' || rendered_body || ' ' || coalesce(rendered_subject, '') || ' ' || payload::text AS t, recipient_type FROM platform.notifications
       WHERE NOT (prm_deal_id IS NOT NULL AND channel = 'IN_APP')`)).rows;
    for (const b of bodies) {
      expect(b.t).not.toMatch(/\+91\d|\/p\/\d\.|\botp\b|aadhaar|pan card|\.pdf|\.jpe?g/i);
      if (b.recipient_type === 'GROWTH_PARTNER') expect(b.t).not.toContain('"partnerName"');
    }
  });
});
