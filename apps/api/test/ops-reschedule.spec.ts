import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../src/audit/audit.service';
import { JobsService } from '../src/jobs/jobs.service';
import { TestClock, createTestApp } from './helpers';
import { testPool } from './test-db';
import { Staff, activeResources, staffJars, statusOf } from './workflow-helpers';
import { A, confirmed } from './ops-helpers';

/** Clock: Mon 16 Nov 2026, 09:00 IST. Dates used: 30 Nov – 8 Dec 2026 (+ Dec/Jan for the cross-year case). */
describe('Phase 7 — reschedule (C32, C33, T17–T19, P7-9, P7-10b, P7-12, P7-13)', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  let jobs: JobsService;
  const clock = new TestClock(new Date('2026-11-16T09:00:00+05:30'));
  const P = (jar: Record<string, string>) => A(app, jar);
  async function partnerReschedule(p: { jar: Record<string, string> }, ref: string, date: string, cabinCode: string, slotCode: string) {
    const h = await P(p.jar).post('/api/v1/booking-holds', { date, cabinCode, slotCode });
    if (h.status !== 201) return h;
    return P(p.jar).post(`/api/v1/bookings/${ref}/reschedule`, { holdId: h.body.holdId });
  }
  const idOf = async (ref: string) => (await pool.query('SELECT id FROM booking.bookings WHERE reference_id = $1', [ref])).rows[0].id as string;

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
    jobs = new JobsService(pool, clock, app.get(AuditService));
  });
  beforeEach(() => clock.setIst('2026-11-16 09:00'));
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('partner reschedules a CEO booking: new reference linked to the original, details copied, both cells held; same leader approves; Admin confirms → original Rescheduled', async () => {
    const o = await confirmed(app, pool, s, { date: '2026-11-30', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'CEO', specialRequirements: ['WATER'] });
    const r = await partnerReschedule(o.p, o.ref, '2026-12-01', 'CAB-NANDI', 'SGK-03');
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'UNDER_REVIEW', decisionMaker: 'CEO', rescheduleOf: { referenceId: o.ref }, date: '2026-12-01' });
    expect(r.body.referenceId).not.toBe(o.ref);
    expect(r.body.specialRequirements.map((x: { code: string }) => x.code)).toEqual(['WATER']);
    const childId = await idOf(r.body.referenceId);
    const child = (await pool.query('SELECT parent_booking_id, reschedule_sequence, agenda FROM booking.bookings WHERE id = $1', [childId])).rows[0];
    expect(child.parent_booking_id).toBe(o.id);
    expect(child.reschedule_sequence).toBe(1);
    expect(await activeResources(pool, o.id)).toEqual([{ resource_type: 'RESCHEDULE_ORIGINAL', date: '2026-11-30' }]);
    expect(await activeResources(pool, childId)).toEqual([{ resource_type: 'RESCHEDULE_TARGET', date: '2026-12-01' }]);
    expect((await P(o.p.jar).get(`/api/v1/bookings/${o.ref}`)).body).toMatchObject({ status: 'CONFIRMED', pendingReschedule: { referenceId: r.body.referenceId }, canReschedule: false });
    await P(s.admin).post(`/api/v1/admin/bookings/${childId}/route`);
    expect((await P(s.MD).post(`/api/v1/leadership/requests/${childId}/approve`)).status).toBe(403);
    await P(s.CEO).post(`/api/v1/leadership/requests/${childId}/approve`);
    const c = await P(s.admin).post(`/api/v1/admin/bookings/${childId}/confirm`, { verified: true });
    expect(c.body.status).toBe('CONFIRMED');
    expect(await statusOf(pool, o.id)).toMatchObject({ status: 'RESCHEDULED' });
    expect(await activeResources(pool, o.id)).toEqual([]);
    expect(await activeResources(pool, childId)).toEqual([{ resource_type: 'PRIMARY', date: '2026-12-01' }]);
    expect((await P(o.p.jar).get(`/api/v1/bookings/${o.ref}`)).body).toMatchObject({ status: 'RESCHEDULED', rescheduledTo: r.body.referenceId });
  });

  it('only Confirmed, upcoming bookings; one booking per day counts the original; only one pending reschedule (C32, C45 b and c)', async () => {
    const o = await confirmed(app, pool, s, { date: '2026-12-02', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'NONE' });
    expect((await partnerReschedule(o.p, o.ref, '2026-12-02', 'CAB-NANDI', 'SGK-05')).body.error.code).toBe('ONE_BOOKING_PER_DAY');
    expect((await partnerReschedule(o.p, o.ref, '2026-12-03', 'CAB-NANDI', 'SGK-05')).status).toBe(201);
    expect((await partnerReschedule(o.p, o.ref, '2026-12-04', 'CAB-NANDI', 'SGK-05')).body.error.code).toBe('RESCHEDULE_ALREADY_PENDING');
    const pend = await require('./workflow-helpers').request(app, pool, { date: '2026-12-02', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-01', dm: 'NONE' });
    expect((await partnerReschedule(pend.p, pend.ref, '2026-12-04', 'CAB-VAJRA', 'SGK-01')).body.error.code).toBe('RESCHEDULE_NOT_ALLOWED');
    const late = await confirmed(app, pool, s, { date: '2026-12-02', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-01', dm: 'NONE' });
    clock.setIst('2026-12-02 10:00');
    expect((await P(late.p.jar).post(`/api/v1/bookings/${late.ref}/reschedule`, { holdId: '00000000-0000-4000-8000-000000000000' })).body.error.code).toBe('RESCHEDULE_NOT_ALLOWED');
  });

  it('if the new booking is rejected, withdrawn or expires, the original stays Confirmed with its slot (T19)', async () => {
    const o1 = await confirmed(app, pool, s, { date: '2026-12-03', cabinCode: 'CAB-SURYA', slotCode: 'SGK-01', dm: 'MD' });
    const n1 = await partnerReschedule(o1.p, o1.ref, '2026-12-04', 'CAB-SURYA', 'SGK-01');
    const c1 = await idOf(n1.body.referenceId);
    await P(s.admin).post(`/api/v1/admin/bookings/${c1}/route`);
    await P(s.MD).post(`/api/v1/leadership/requests/${c1}/reject`, { reasonCode: 'SCHEDULE_CONFLICT' });
    expect(await statusOf(pool, o1.id)).toMatchObject({ status: 'CONFIRMED' });
    expect(await activeResources(pool, o1.id)).toEqual([{ resource_type: 'PRIMARY', date: '2026-12-03' }]);
    expect((await pool.query(`SELECT 1 FROM platform.audit_events WHERE entity_id = $1 AND action = 'RESCHEDULE_ABANDONED'`, [o1.id])).rows).toHaveLength(1);

    const n2 = await partnerReschedule(o1.p, o1.ref, '2026-12-05', 'CAB-SURYA', 'SGK-02');
    expect((await P(o1.p.jar).post(`/api/v1/bookings/${n2.body.referenceId}/cancel`)).body).toEqual({ status: 'CANCELLED' });
    expect(await activeResources(pool, o1.id)).toEqual([{ resource_type: 'PRIMARY', date: '2026-12-03' }]);

    const n3 = await partnerReschedule(o1.p, o1.ref, '2026-12-03', 'CAB-SURYA', 'SGK-02');
    expect(n3.body.error.code).toBe('ONE_BOOKING_PER_DAY');
    const n4 = await partnerReschedule(o1.p, o1.ref, '2026-12-07', 'CAB-SURYA', 'SGK-03');
    clock.setIst('2026-12-07 12:00'); // the new request's slot started while still pending
    await jobs.expirePendingBookings();
    expect((await statusOf(pool, await idOf(n4.body.referenceId))).status).toBe('EXPIRED');
    expect(await statusOf(pool, o1.id)).toMatchObject({ status: 'CONFIRMED' });
  });

  it('the new booking cannot be confirmed once the original slot has started (C45 interim a)', async () => {
    const o = await confirmed(app, pool, s, { date: '2026-12-04', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'NONE' });
    const n = await partnerReschedule(o.p, o.ref, '2026-12-08', 'CAB-NANDI', 'SGK-01');
    clock.setIst('2026-12-04 10:30');
    const c = await P(s.admin).post(`/api/v1/admin/bookings/${await idOf(n.body.referenceId)}/confirm`, { verified: true });
    expect(c.body.error.code).toBe('RESCHEDULE_ORIGINAL_NOT_CONFIRMED');
  });

  it('cancelling the ORIGINAL while a reschedule is pending cancels both and releases both cells (P7-13)', async () => {
    const o = await confirmed(app, pool, s, { date: '2026-12-04', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-02', dm: 'NONE' });
    const n = await partnerReschedule(o.p, o.ref, '2026-12-05', 'CAB-VAJRA', 'SGK-02');
    const childId = await idOf(n.body.referenceId);
    expect((await P(o.p.jar).post(`/api/v1/bookings/${o.ref}/cancel`)).body).toEqual({ status: 'CANCELLED' });
    expect((await statusOf(pool, childId)).status).toBe('CANCELLED');
    expect(await activeResources(pool, o.id)).toEqual([]);
    expect(await activeResources(pool, childId)).toEqual([]);
    const a = await pool.query(`SELECT entity_id FROM platform.audit_events WHERE action = 'BOOKING_CANCELLED' AND entity_id = ANY($1::uuid[])`, [[o.id, childId]]);
    expect(a.rows).toHaveLength(2);
  });

  it('Admin reschedules on behalf of the partner; details cannot change; Surya-only requirements still apply (P7-9, P7-10b)', async () => {
    const o = await confirmed(app, pool, s, { date: '2026-12-05', cabinCode: 'CAB-SURYA', slotCode: 'SGK-03', dm: 'NONE', specialRequirements: ['DISPLAY'] });
    const partnerId = (await pool.query('SELECT growth_partner_id FROM booking.bookings WHERE id = $1', [o.id])).rows[0].growth_partner_id;
    const h1 = await P(s.admin).post('/api/v1/admin/booking-holds', { partnerId, date: '2026-12-07', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-04' });
    expect((await P(s.admin).post(`/api/v1/admin/bookings/${o.id}/reschedule`, { holdId: h1.body.holdId })).body.error.code).toBe('SPECIAL_REQUIREMENT_NOT_AVAILABLE_IN_CABIN');
    const h2 = await P(s.admin).post('/api/v1/admin/booking-holds', { partnerId, date: '2026-12-07', cabinCode: 'CAB-SURYA', slotCode: 'SGK-04' });
    const r = await P(s.admin).post(`/api/v1/admin/bookings/${o.id}/reschedule`, { holdId: h2.body.holdId, agenda: 'ignored', guests: [] });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'UNDER_REVIEW', createdBySgk: true, rescheduleOf: { referenceId: o.ref }, guestCount: 1 });
    expect(r.body.agenda).toBe((await P(s.admin).get(`/api/v1/admin/bookings/${o.id}`)).body.agenda);
    expect((await P(s.RECEPTION).post(`/api/v1/admin/bookings/${o.id}/reschedule`, { holdId: h2.body.holdId })).status).toBe(403);
    expect((await P(s.admin).post(`/api/v1/admin/bookings/${r.body.id}/confirm`, { verified: true })).body.status).toBe('CONFIRMED');
    expect((await statusOf(pool, o.id)).status).toBe('RESCHEDULED');
  });

  it('a leader-suggested slot accepted on a reschedule keeps it a reschedule target until Admin confirms', async () => {
    const o = await confirmed(app, pool, s, { date: '2026-12-08', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-05', dm: 'CEO' });
    const n = await partnerReschedule(o.p, o.ref, '2026-12-08', 'CAB-LOTUS', 'SGK-06');
    expect(n.body.error.code).toBe('ONE_BOOKING_PER_DAY');
    const n2 = await partnerReschedule(o.p, o.ref, '2026-12-01', 'CAB-AAKASH', 'SGK-06');
    const c = await idOf(n2.body.referenceId);
    await P(s.admin).post(`/api/v1/admin/bookings/${c}/route`);
    await P(s.CEO).post(`/api/v1/leadership/requests/${c}/suggest-slot`, { date: '2026-12-01', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-07' });
    await P(o.p.jar).post(`/api/v1/bookings/${n2.body.referenceId}/alternative/accept`);
    expect(await activeResources(pool, c)).toEqual([{ resource_type: 'RESCHEDULE_TARGET', date: '2026-12-01' }]);
    expect((await P(s.admin).post(`/api/v1/admin/bookings/${c}/confirm`, { verified: true })).body.status).toBe('CONFIRMED');
    expect((await statusOf(pool, o.id)).status).toBe('RESCHEDULED');
  });

  it('a reschedule into the next year gets a reference with the new year (C20, C49)', async () => {
    clock.setIst('2026-12-28 09:00');
    const o = await confirmed(app, pool, s, { date: '2026-12-30', cabinCode: 'CAB-NANDI', slotCode: 'SGK-02', dm: 'NONE' });
    const n = await partnerReschedule(o.p, o.ref, '2027-01-04', 'CAB-NANDI', 'SGK-02');
    expect(n.body.referenceId).toMatch(/^SGK-GP-2027-\d{6}$/);
    expect(o.ref).toMatch(/^SGK-GP-2026-/);
  });

  it('keeps DI-18: every Rescheduled booking links to a Confirmed-or-later booking', async () => {
    const n = Number((await pool.query(`SELECT count(*) AS n FROM booking.bookings o LEFT JOIN booking.bookings c ON c.id = o.rescheduled_to_booking_id
      WHERE o.status = 'RESCHEDULED' AND (c.id IS NULL OR c.status NOT IN ('CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'NO_SHOW', 'RESCHEDULED'))`)).rows[0].n);
    expect(n).toBe(0);
  });
});
