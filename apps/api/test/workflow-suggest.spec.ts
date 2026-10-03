import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../src/audit/audit.service';
import { JobsService } from '../src/jobs/jobs.service';
import { activePartner, api, guestList, holdAndBook } from './booking-helpers';
import { TestClock, createTestApp } from './helpers';
import { testPool } from './test-db';
import { Staff, activeResources, request, staffJars, statusOf } from './workflow-helpers';

/** Clock: Mon 5 Oct 2026, 09:00 IST. Dates used: 15, 16, 17, 19 Oct 2026 (+ 31 Dec 2026 / 2 Jan 2027 for C49). */
describe('Phase 6 — suggested slot, 24-hour hold, accept / decline, expiry, cross-year reference', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  let jobs: JobsService;
  const clock = new TestClock(new Date('2026-10-05T09:00:00+05:30'));
  const A = (jar: Record<string, string>) => api(app, jar);
  const routed = async (o: Parameters<typeof request>[2]) => {
    const r = await request(app, pool, o);
    await A(s.admin).post(`/api/v1/admin/bookings/${r.id}/route`);
    return r;
  };
  const leaderOf = (dm: string) => (s as unknown as Record<string, Record<string, string>>)[dm];
  const suggest = (dm: string, id: string, b: object) => A(leaderOf(dm)).post(`/api/v1/leadership/requests/${id}/suggest-slot`, b);

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
    jobs = new JobsService(pool, clock, app.get(AuditService));
  });
  beforeEach(() => clock.setIst('2026-10-05 09:00'));
  afterAll(async () => {
    await pool.query(`UPDATE platform.system_settings SET value = 'true' WHERE key = 'one_booking_per_gp_per_day'`);
    await app.close();
    await pool.end();
  });

  it('suggestion options include only bookable cells that fit head-count, the Surya rule and one-per-day (P6-4)', async () => {
    const big = await routed({ date: '2026-10-15', cabinCode: 'CAB-SURYA', slotCode: 'SGK-01', dm: 'MD', guests: guestList(6) });
    const opts = await A(s.MD).get(`/api/v1/leadership/requests/${big.id}/suggestion-options?date=2026-10-16`);
    expect(new Set(opts.body.options.map((o: { cabinCode: string }) => o.cabinCode))).toEqual(new Set(['CAB-SURYA'])); // 6 guests fit only Surya
    const screen = await routed({ date: '2026-10-15', cabinCode: 'CAB-SURYA', slotCode: 'SGK-02', dm: 'CEO', specialRequirements: ['DISPLAY'] });
    const so = await A(s.CEO).get(`/api/v1/leadership/requests/${screen.id}/suggestion-options?date=2026-10-16`);
    expect(new Set(so.body.options.map((o: { cabinCode: string }) => o.cabinCode))).toEqual(new Set(['CAB-SURYA']));
    expect(so.body.needsPresentationScreen).toBe(true);
    const small = await routed({ date: '2026-10-15', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03', dm: 'BDM' });
    const lo = await A(s.BDM).get(`/api/v1/leadership/requests/${small.id}/suggestion-options?date=2026-10-15`);
    expect(lo.body.options.find((o: { cabinCode: string; slotCode: string }) => o.cabinCode === 'CAB-LOTUS' && o.slotCode === 'SGK-03')).toBeUndefined(); // its own cell
    expect(lo.body.options.find((o: { cabinCode: string; slotCode: string }) => o.cabinCode === 'CAB-SURYA' && o.slotCode === 'SGK-01')).toBeUndefined(); // taken
    expect((await A(s.BDM).get(`/api/v1/leadership/requests/${small.id}/suggestion-options?date=2026-10-18`)).body.options).toEqual([]); // Sunday
    expect((await A(s.BDM).get(`/api/v1/leadership/requests/${small.id}/suggestion-options?date=2026-11-05`)).body.options).toEqual([]); // beyond window
    const dates = await A(s.BDM).get(`/api/v1/leadership/requests/${small.id}/suggestion-options`);
    expect(dates.body.dates.length).toBeGreaterThan(0);
    expect(dates.body.dates.length).toBeLessThanOrEqual(12);
    expect((await A(s.MD).get(`/api/v1/leadership/requests/${small.id}/suggestion-options?date=2026-10-16`)).status).toBe(403);
  });

  it('suggesting holds both cells; the suggested date counts for one-per-day at once (P6-5); the note reaches the partner', async () => {
    const r = await routed({ date: '2026-10-15', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'CEO' });
    const res = await suggest('CEO', r.id, { date: '2026-10-16', cabinCode: 'CAB-NANDI', slotCode: 'SGK-05', note: 'I am free on Friday' });
    expect(res.status).toBe(200);
    expect(await statusOf(pool, r.id)).toEqual({ status: 'NEW_SLOT_SUGGESTED', leadership_decision: 'NEW_SLOT_SUGGESTED' });
    expect(await activeResources(pool, r.id)).toEqual([{ resource_type: 'PRIMARY', date: '2026-10-15' }, { resource_type: 'ALTERNATIVE', date: '2026-10-16' }]);
    const other = await activePartner(app, pool);
    expect((await A(other.jar).post('/api/v1/booking-holds', { date: '2026-10-16', cabinCode: 'CAB-NANDI', slotCode: 'SGK-05' })).body.error.code).toBe('SLOT_NOT_AVAILABLE');
    expect((await A(r.p.jar).post('/api/v1/booking-holds', { date: '2026-10-16', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-07' })).body.error.code).toBe('ONE_BOOKING_PER_DAY');
    const mine = await A(r.p.jar).get(`/api/v1/bookings/${r.ref}`);
    expect(mine.body.suggestedSlot).toMatchObject({ date: '2026-10-16', cabin: { code: 'CAB-NANDI' }, slot: { code: 'SGK-05' }, note: 'I am free on Friday', suggestedBy: 'CEO' });
    expect(new Date(mine.body.suggestedSlot.expiresAt).getTime() - clock.t.getTime()).toBe(24 * 3_600_000);
    const cal = await A(s.admin).get('/api/v1/admin/calendar?date=2026-10-16');
    expect(cal.body.rows[4].cells.find((c: { cabinCode: string }) => c.cabinCode === 'CAB-NANDI')).toMatchObject({ state: 'PENDING', booking: { referenceId: r.ref, suggestedSlot: true } });
  });

  it('expires at the earliest of 24 hours, the original slot start and the suggested slot start (C43)', async () => {
    clock.setIst('2026-10-14 20:00');
    const r = await routed({ date: '2026-10-15', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-01', dm: 'MD' }); // original starts 15 Oct 10:00
    await suggest('MD', r.id, { date: '2026-10-16', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-07' });
    expect((await A(r.p.jar).get(`/api/v1/bookings/${r.ref}`)).body.suggestedSlot.expiresAt).toBe(new Date('2026-10-15T10:00:00+05:30').toISOString());
    const r2 = await routed({ date: '2026-10-16', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-07', dm: 'BDM' });
    await suggest('BDM', r2.id, { date: '2026-10-15', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-02' }); // suggested starts 15 Oct 11:00, earlier than 24 h
    expect((await A(r2.p.jar).get(`/api/v1/bookings/${r2.ref}`)).body.suggestedSlot.expiresAt).toBe(new Date('2026-10-15T11:00:00+05:30').toISOString());
  });

  it('refuses suggestions that break the rules: taken cell, head-count, Surya-only, one-per-day, wrong leader', async () => {
    const r = await routed({ date: '2026-10-17', cabinCode: 'CAB-SURYA', slotCode: 'SGK-01', dm: 'CEO', guests: guestList(6), specialRequirements: ['VIDEO_PRESENTATION'] });
    await request(app, pool, { date: '2026-10-17', cabinCode: 'CAB-SURYA', slotCode: 'SGK-02', dm: 'NONE' });
    expect((await suggest('CEO', r.id, { date: '2026-10-17', cabinCode: 'CAB-SURYA', slotCode: 'SGK-02' })).body.error.code).toBe('SLOT_NOT_AVAILABLE');
    expect((await suggest('CEO', r.id, { date: '2026-10-17', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03' })).body.error.code).toBe('CABIN_CAPACITY_EXCEEDED');
    const sc = await routed({ date: '2026-10-17', cabinCode: 'CAB-SURYA', slotCode: 'SGK-03', dm: 'CEO', specialRequirements: ['PROJECT_PRESENTATION'] });
    expect((await suggest('CEO', sc.id, { date: '2026-10-17', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-04' })).body.error.code).toBe('SPECIAL_REQUIREMENT_NOT_AVAILABLE_IN_CABIN');
    const p = await activePartner(app, pool);
    const first = await holdAndBook(app, p.jar, { date: '2026-10-19', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });
    expect(first.booking.status).toBe(201);
    const second = await holdAndBook(app, p.jar, { date: '2026-10-17', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-05', dm: 'MD' });
    const id2 = (await pool.query('SELECT id FROM booking.bookings WHERE reference_id = $1', [second.booking.body.referenceId])).rows[0].id;
    await A(s.admin).post(`/api/v1/admin/bookings/${id2}/route`);
    expect((await suggest('MD', id2, { date: '2026-10-19', cabinCode: 'CAB-NANDI', slotCode: 'SGK-03' })).body.error.code).toBe('ONE_BOOKING_PER_DAY');
    expect((await suggest('CEO', id2, { date: '2026-10-17', cabinCode: 'CAB-NANDI', slotCode: 'SGK-03' })).body.error.code).toBe('UNAUTHORIZED_LEADERSHIP_ACTION');
  });

  it('accepting releases the original, moves the booking, keeps the same-year reference; Admin can then confirm', async () => {
    const r = await routed({ date: '2026-10-15', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-04', dm: 'CEO' });
    await suggest('CEO', r.id, { date: '2026-10-16', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-04' });
    const acc = await A(r.p.jar).post(`/api/v1/bookings/${r.ref}/alternative/accept`);
    expect(acc.body).toEqual({ status: 'AWAITING_CONFIRMATION', referenceId: r.ref, previousReferenceId: null });
    expect(await activeResources(pool, r.id)).toEqual([{ resource_type: 'PRIMARY', date: '2026-10-16' }]);
    expect(await statusOf(pool, r.id)).toEqual({ status: 'AWAITING_CONFIRMATION', leadership_decision: 'APPROVED' });
    const other = await activePartner(app, pool);
    expect((await A(other.jar).post('/api/v1/booking-holds', { date: '2026-10-15', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-04' })).status).toBe(201);
    const conf = await A(s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true });
    expect(conf.body).toMatchObject({ status: 'CONFIRMED', date: '2026-10-16' });
  });

  it('declining → Declined, both cells released, audited (C13)', async () => {
    const r = await routed({ date: '2026-10-15', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-05', dm: 'MD' });
    await suggest('MD', r.id, { date: '2026-10-16', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-06' });
    const d = await A(r.p.jar).post(`/api/v1/bookings/${r.ref}/alternative/decline`);
    expect(d.body).toEqual({ status: 'DECLINED' });
    expect(await activeResources(pool, r.id)).toEqual([]);
    const audit = await pool.query(`SELECT action FROM platform.audit_events WHERE entity_id = $1 AND action = 'ALTERNATIVE_SLOT_DECLINED'`, [r.id]);
    expect(audit.rows).toHaveLength(1);
    expect((await A(r.p.jar).post(`/api/v1/bookings/${r.ref}/alternative/accept`)).body.error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('no answer by the expiry → Expired, both released, "no response" recorded; late answers refused; job safe to repeat', async () => {
    const r = await routed({ date: '2026-10-19', cabinCode: 'CAB-SURYA', slotCode: 'SGK-06', dm: 'BDM' });
    await suggest('BDM', r.id, { date: '2026-10-19', cabinCode: 'CAB-SURYA', slotCode: 'SGK-07' });
    clock.setIst('2026-10-06 08:59');
    expect(await jobs.expireSuggestedSlots()).toBe(0);
    clock.setIst('2026-10-06 09:00');
    expect((await A(r.p.jar).post(`/api/v1/bookings/${r.ref}/alternative/accept`)).body.error.code).toBe('ALTERNATIVE_HOLD_EXPIRED'); // even before the job runs
    expect(await jobs.expireSuggestedSlots()).toBeGreaterThanOrEqual(1);
    expect(await statusOf(pool, r.id)).toEqual({ status: 'EXPIRED', leadership_decision: 'NEW_SLOT_SUGGESTED' });
    expect(await activeResources(pool, r.id)).toEqual([]);
    expect((await pool.query(`SELECT partner_response FROM booking.booking_decisions WHERE booking_id = $1 AND decision = 'NEW_SLOT_SUGGESTED'`, [r.id])).rows[0].partner_response).toBe('NO_RESPONSE');
    expect(await jobs.expireSuggestedSlots()).toBe(0);
  });

  it('acceptance re-checks one-per-day', async () => {
    const r = await routed({ date: '2026-10-19', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'CEO' });
    await suggest('CEO', r.id, { date: '2026-10-17', cabinCode: 'CAB-NANDI', slotCode: 'SGK-06' });
    await pool.query(`UPDATE platform.system_settings SET value = 'false' WHERE key = 'one_booking_per_gp_per_day'`);
    const extra = await holdAndBook(app, r.p.jar, { date: '2026-10-17', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-07', dm: 'NONE' });
    expect(extra.booking.status).toBe(201);
    await pool.query(`UPDATE platform.system_settings SET value = 'true' WHERE key = 'one_booking_per_gp_per_day'`);
    expect((await A(r.p.jar).post(`/api/v1/bookings/${r.ref}/alternative/accept`)).body.error.code).toBe('ONE_BOOKING_PER_DAY');
  });

  it('withdrawing while a slot is suggested → Cancelled, both cells released', async () => {
    const r = await routed({ date: '2026-10-19', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-02', dm: 'MD' });
    await suggest('MD', r.id, { date: '2026-10-19', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-03' });
    expect((await A(r.p.jar).post(`/api/v1/bookings/${r.ref}/cancel`)).body).toEqual({ status: 'CANCELLED' });
    expect(await activeResources(pool, r.id)).toEqual([]);
  });

  it('a suggested slot in the next year gives a NEW reference with the new year; the old one is kept and still finds the booking (C49)', async () => {
    clock.setIst('2026-12-28 09:00');
    const r = await routed({ date: '2026-12-31', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03', dm: 'CEO' });
    expect(r.ref).toMatch(/^SGK-GP-2026-/);
    await suggest('CEO', r.id, { date: '2027-01-02', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03' });
    const acc = await A(r.p.jar).post(`/api/v1/bookings/${r.ref}/alternative/accept`);
    expect(acc.body.referenceId).toMatch(/^SGK-GP-2027-\d{6}$/);
    expect(acc.body.previousReferenceId).toBe(r.ref);
    const refs = await pool.query(`SELECT reference_id, is_current, superseded_by, superseded_reason FROM booking.booking_references WHERE booking_id = $1 ORDER BY issued_at, is_current`, [r.id]);
    expect(refs.rows).toEqual([
      { reference_id: r.ref, is_current: false, superseded_by: acc.body.referenceId, superseded_reason: 'ALTERNATIVE_ACCEPTED_NEW_YEAR' },
      { reference_id: acc.body.referenceId, is_current: true, superseded_by: null, superseded_reason: null },
    ]);
    const viaOld = await A(r.p.jar).get(`/api/v1/bookings/${r.ref}`);
    expect(viaOld.body).toMatchObject({ referenceId: acc.body.referenceId, date: '2027-01-02' });
    const b = (await pool.query('SELECT reference_year, booking_date::text AS d FROM booking.bookings WHERE id = $1', [r.id])).rows[0];
    expect(b).toEqual({ reference_year: 2027, d: '2027-01-02' });
  });
});
