import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { TestClock, createPartner, createTestApp, loginPartner, uniqueMobile } from './helpers';
import { testPool } from './test-db';
import { Staff, activeResources, request, staffJars, statusOf } from './workflow-helpers';
import { A, activePartner, confirmed, guestList, manual, patch, version } from './ops-helpers';

/** Clock: Mon 16 Nov 2026, 09:00 IST (window to 16 Dec). Dates used: 17–28 Nov 2026. */
describe('Phase 7 — Admin cancel, edit, cabin/slot move, manual booking, guest directory, list tabs', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  const clock = new TestClock(new Date('2026-11-16T09:00:00+05:30'));

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
  });
  beforeEach(() => clock.setIst('2026-11-16 09:00'));
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  // ---------------------------------------------------------------- cancel
  it('offers exactly the 4 approved cancellation reasons, to staff only (P7-6)', async () => {
    const r = await A(app, s.admin).get('/api/v1/reference-options/CANCELLATION_REASON');
    expect(r.body.map((x: { label: string }) => x.label)).toEqual(['Partner asked by phone', 'Leadership unavailable', 'Office closure', 'Other']);
    expect(r.body.filter((x: { requiresText: boolean }) => x.requiresText).map((x: { code: string }) => x.code)).toEqual(['OTHER']);
    const p = await activePartner(app, pool);
    expect((await A(app, p.jar).get('/api/v1/reference-options/CANCELLATION_REASON')).status).toBe(403);
  });

  it('Admin cancels a Confirmed booking with a reason; the slot is released; the partner sees "cancelled by SGK" (P7-6, P7-7)', async () => {
    const r = await confirmed(app, pool, s, { date: '2026-11-17', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'CEO' });
    expect((await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/cancel`, {})).body.error.code).toBe('REASON_REQUIRED');
    expect((await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/cancel`, { reasonCode: 'OTHER' })).body.error.details.fields.message).toBeDefined();
    for (const jar of [s.MD, s.RECEPTION]) expect((await A(app, jar).post(`/api/v1/admin/bookings/${r.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' })).status).toBe(403);
    const ok = await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/cancel`, { reasonCode: 'LEADERSHIP_UNAVAILABLE', message: 'CEO travelling' });
    expect(ok.body).toMatchObject({ status: 'CANCELLED', cancelledBySgk: true, cancellationReason: 'Leadership unavailable — CEO travelling' });
    expect(await activeResources(pool, r.id)).toEqual([]);
    const mine = await A(app, r.p.jar).get(`/api/v1/bookings/${r.ref}`);
    expect(mine.body).toMatchObject({ status: 'CANCELLED', cancelledBySgk: true, cancellationReason: 'Leadership unavailable — CEO travelling' });
    expect((await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' })).body.error.code).toBe('INVALID_STATE_TRANSITION');
    const audit = await pool.query(`SELECT metadata->>'byAdmin' AS by FROM platform.audit_events WHERE entity_id = $1 AND action = 'BOOKING_CANCELLED'`, [r.id]);
    expect(audit.rows).toEqual([{ by: 'true' }]);
  });

  it('cancelling while a slot is suggested releases both cells; no cancellation once the slot has started', async () => {
    const r = await request(app, pool, { date: '2026-11-17', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'MD' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/route`);
    await A(app, s.MD).post(`/api/v1/leadership/requests/${r.id}/suggest-slot`, { date: '2026-11-17', cabinCode: 'CAB-NANDI', slotCode: 'SGK-02' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/cancel`, { reasonCode: 'PARTNER_ASKED_BY_PHONE' });
    expect(await activeResources(pool, r.id)).toEqual([]);
    const late = await request(app, pool, { date: '2026-11-17', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-01', dm: 'NONE' });
    clock.setIst('2026-11-17 10:00');
    expect((await A(app, s.admin).post(`/api/v1/admin/bookings/${late.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' })).body.error.code).toBe('CANCELLATION_NOT_ALLOWED');
  });

  // ---------------------------------------------------------------- edit
  it('Admin edits guests, purpose, agenda and requirements; re-validated; audited before/after; version-protected (P7-4)', async () => {
    const r = await request(app, pool, { date: '2026-11-18', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE', guests: [{ name: 'Ramesh Rao', mobile: uniqueMobile() }] });
    const v = await version(pool, r.id);
    const add = uniqueMobile();
    const cur = (await A(app, s.admin).get(`/api/v1/admin/bookings/${r.id}`)).body;
    const res = await patch(app, s.admin, `/api/v1/admin/bookings/${r.id}`, {
      version: v, guests: [{ name: 'Ramesh Rao', mobile: cur.guests[0].mobile }, { name: 'Anil Varma', mobile: add }], purposeCode: 'JD_JV',
      agenda: 'Discuss a joint development agreement for the plot, revenue share and timelines in detail.', specialRequirements: ['WATER'], specialInstructions: 'Two extra chairs',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ guestCount: 2, purpose: { code: 'JD_JV' }, specialInstructions: 'Two extra chairs', status: 'UNDER_REVIEW' });
    const audit = (await pool.query(`SELECT before_state, after_state, metadata FROM platform.audit_events WHERE entity_id = $1 AND action = 'BOOKING_MODIFIED'`, [r.id])).rows[0];
    expect(audit.metadata.fields.sort()).toEqual(['agenda', 'guests', 'purposeCode', 'specialInstructions', 'specialRequirements']);
    expect(audit.before_state.purposeCode).toBe('LAND_DEAL');
    expect(audit.after_state.purposeCode).toBe('JD_JV');
    expect((await patch(app, s.admin, `/api/v1/admin/bookings/${r.id}`, { version: v, agenda: 'x'.repeat(60) })).body.error.code).toBe('VERSION_CONFLICT');
  });

  it('refuses edits that break rules: capacity, own mobile, Surya-only, decision maker, non-Admin, started slot', async () => {
    const r = await request(app, pool, { date: '2026-11-18', cabinCode: 'CAB-NANDI', slotCode: 'SGK-02', dm: 'NONE' });
    const e = (b: object) => patch(app, s.admin, `/api/v1/admin/bookings/${r.id}`, b);
    expect((await e({ guests: guestList(5) })).body.error.code).toBe('CABIN_CAPACITY_EXCEEDED');
    expect((await e({ guests: [{ name: 'Me Self', mobile: r.p.mobile }] })).body.error.details.fields['guests.0.mobile']).toBeDefined();
    expect((await e({ specialRequirements: ['DISPLAY'] })).body.error.code).toBe('SPECIAL_REQUIREMENT_NOT_AVAILABLE_IN_CABIN');
    expect((await e({ requestedDecisionMaker: 'MD' })).body.error.details.fields.requestedDecisionMaker).toBe('This cannot be changed here');
    expect((await patch(app, s.MD, `/api/v1/admin/bookings/${r.id}`, { agenda: 'y'.repeat(60) })).status).toBe(403);
    clock.setIst('2026-11-18 11:00');
    expect((await e({ agenda: 'y'.repeat(60) })).body.error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('a Confirmed booking stays Confirmed after an edit only if the 8 checks still pass', async () => {
    const r = await confirmed(app, pool, s, { date: '2026-11-18', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-03', dm: 'NONE' });
    const ok = await patch(app, s.admin, `/api/v1/admin/bookings/${r.id}`, { agenda: 'Updated agenda covering the land title review and payment schedule.' });
    expect(ok.body.status).toBe('CONFIRMED');
    await pool.query(`UPDATE partner.growth_partners SET kyc_status = 'RESUBMITTED_AWAITING_REVIEW' WHERE id = (SELECT growth_partner_id FROM booking.bookings WHERE id = $1)`, [r.id]);
    const bad = await patch(app, s.admin, `/api/v1/admin/bookings/${r.id}`, { agenda: 'Another agenda text that is certainly longer than fifty characters.' });
    expect(bad.body.error.code).toBe('CONFIRMATION_CHECK_FAILED');
    expect((await A(app, s.admin).get(`/api/v1/admin/bookings/${r.id}`)).body.agenda).toBe('Updated agenda covering the land title review and payment schedule.');
    await pool.query(`UPDATE partner.growth_partners SET kyc_status = 'VERIFIED' WHERE id = (SELECT growth_partner_id FROM booking.bookings WHERE id = $1)`, [r.id]);
  });

  // ---------------------------------------------------------------- move
  it('cabin-only move on the same date and time: same reference, stays Confirmed, no leader approval (P7-8)', async () => {
    const r = await confirmed(app, pool, s, { date: '2026-11-19', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'CEO' });
    const m = await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/change-slot`, { date: '2026-11-19', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-01' });
    expect(m.body).toMatchObject({ status: 'CONFIRMED', referenceId: r.ref, cabin: { code: 'CAB-AAKASH' }, leaderApprovalRequired: false });
    const other = await activePartner(app, pool);
    expect((await A(app, other.jar).post('/api/v1/booking-holds', { date: '2026-11-19', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01' })).status).toBe(201);
    const audit = (await pool.query(`SELECT metadata FROM platform.audit_events WHERE entity_id = $1 AND action = 'BOOKING_SLOT_CHANGED'`, [r.id])).rows[0];
    expect(audit.metadata).toMatchObject({ sameDateAndTime: true, leaderApprovalRequired: false });
  });

  it('a date or time change on a leader booking goes back to the SAME leader, then Admin confirms again (P7-8)', async () => {
    const r = await confirmed(app, pool, s, { date: '2026-11-19', cabinCode: 'CAB-NANDI', slotCode: 'SGK-02', dm: 'BDM' });
    const m = await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/change-slot`, { date: '2026-11-20', cabinCode: 'CAB-NANDI', slotCode: 'SGK-04' });
    expect(m.body).toMatchObject({ status: 'AWAITING_LEADERSHIP', leadershipDecision: 'PENDING', referenceId: r.ref, date: '2026-11-20', leaderApprovalRequired: true });
    expect((await A(app, s.BDM).get('/api/v1/leadership/requests')).body.waiting.map((x: { id: string }) => x.id)).toContain(r.id);
    expect((await A(app, s.CEO).post(`/api/v1/leadership/requests/${r.id}/approve`)).status).toBe(403);
    await A(app, s.BDM).post(`/api/v1/leadership/requests/${r.id}/approve`);
    expect((await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true })).body.status).toBe('CONFIRMED');
  });

  it('a "No specific person" booking keeps its status when moved (8 checks re-run)', async () => {
    const r = await confirmed(app, pool, s, { date: '2026-11-19', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-03', dm: 'NONE' });
    const m = await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/change-slot`, { date: '2026-11-20', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-05' });
    expect(m.body).toMatchObject({ status: 'CONFIRMED', leaderApprovalRequired: false });
  });

  it('refuses moves that break rules; options only list valid cells', async () => {
    const big = await request(app, pool, { date: '2026-11-21', cabinCode: 'CAB-SURYA', slotCode: 'SGK-01', dm: 'NONE', guests: guestList(6), specialRequirements: ['DISPLAY'] });
    const opts = await A(app, s.admin).get(`/api/v1/admin/bookings/${big.id}/move-options?date=2026-11-21`);
    expect(new Set(opts.body.options.map((o: { cabinCode: string }) => o.cabinCode))).toEqual(new Set(['CAB-SURYA']));
    expect((await A(app, s.admin).post(`/api/v1/admin/bookings/${big.id}/change-slot`, { date: '2026-11-21', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02' })).body.error.code).toBe('CABIN_CAPACITY_EXCEEDED');
    const taken = await request(app, pool, { date: '2026-11-21', cabinCode: 'CAB-SURYA', slotCode: 'SGK-03', dm: 'NONE' });
    expect((await A(app, s.admin).post(`/api/v1/admin/bookings/${big.id}/change-slot`, { date: '2026-11-21', cabinCode: 'CAB-SURYA', slotCode: 'SGK-03' })).body.error.code).toBe('SLOT_NOT_AVAILABLE');
    const sc = await request(app, pool, { date: '2026-11-21', cabinCode: 'CAB-SURYA', slotCode: 'SGK-04', dm: 'NONE', specialRequirements: ['VIDEO_PRESENTATION'] });
    expect((await A(app, s.admin).post(`/api/v1/admin/bookings/${sc.id}/change-slot`, { date: '2026-11-21', cabinCode: 'CAB-NANDI', slotCode: 'SGK-04' })).body.error.code).toBe('SPECIAL_REQUIREMENT_NOT_AVAILABLE_IN_CABIN');
    const p2 = await request(app, pool, { date: '2026-11-23', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });
    const { booking } = await manual(app, s, (await pool.query('SELECT growth_partner_id FROM booking.bookings WHERE id = $1', [p2.id])).rows[0].growth_partner_id, '2026-11-24', 'CAB-LOTUS', 'SGK-01');
    expect(booking.status).toBe(201);
    expect((await A(app, s.admin).post(`/api/v1/admin/bookings/${p2.id}/change-slot`, { date: '2026-11-24', cabinCode: 'CAB-NANDI', slotCode: 'SGK-03' })).body.error.code).toBe('ONE_BOOKING_PER_DAY');
    expect((await A(app, s.admin).post(`/api/v1/admin/bookings/${taken.id}/change-slot`, { date: '2027-01-04', cabinCode: 'CAB-NANDI', slotCode: 'SGK-03' })).body.error.code).toBe('MOVE_ACROSS_YEAR_NOT_SUPPORTED');
    const sug = await request(app, pool, { date: '2026-11-23', cabinCode: 'CAB-NANDI', slotCode: 'SGK-05', dm: 'CEO' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${sug.id}/route`);
    await A(app, s.CEO).post(`/api/v1/leadership/requests/${sug.id}/suggest-slot`, { date: '2026-11-23', cabinCode: 'CAB-NANDI', slotCode: 'SGK-06' });
    expect((await A(app, s.admin).post(`/api/v1/admin/bookings/${sug.id}/change-slot`, { date: '2026-11-23', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-07' })).body.error.code).toBe('INVALID_STATE_TRANSITION');
  });

  // ---------------------------------------------------------------- manual booking
  it('manual booking: ACTIVE partner only, the partner rules, starts Under review, marked as booked by SGK (P7-1, P7-3)', async () => {
    const p = await activePartner(app, pool);
    const { hold, booking } = await manual(app, s, p.id, '2026-11-25', 'CAB-LOTUS', 'SGK-02', { requestedDecisionMaker: 'MD' });
    expect(hold.status).toBe(201);
    expect(booking.status).toBe(201);
    expect(booking.body).toMatchObject({ status: 'UNDER_REVIEW', leadershipDecision: 'PENDING', createdBySgk: true, decisionMaker: 'MD' });
    const row = (await pool.query(`SELECT created_by_type FROM booking.bookings WHERE id = $1`, [booking.body.id])).rows[0];
    expect(row.created_by_type).toBe('ADMIN');
    const mine = await A(app, p.jar).get('/api/v1/bookings');
    expect(mine.body.items.find((x: { referenceId: string }) => x.referenceId === booking.body.referenceId)).toMatchObject({ createdBySgk: true });
    expect((await A(app, s.admin).post(`/api/v1/admin/bookings/${booking.body.id}/route`)).body.status).toBe('AWAITING_LEADERSHIP');
    expect((await pool.query(`SELECT 1 FROM platform.audit_events WHERE entity_id = $1 AND action = 'BOOKING_CREATED_MANUAL'`, [booking.body.id])).rows).toHaveLength(1);
    // the same rules: one booking per day, window, capacity
    expect((await manual(app, s, p.id, '2026-11-25', 'CAB-NANDI', 'SGK-05')).booking.body.error.code).toBe('ONE_BOOKING_PER_DAY');
    expect((await manual(app, s, p.id, '2026-12-17', 'CAB-NANDI', 'SGK-05')).booking.body.error.code).toBe('SLOT_NOT_AVAILABLE');
    expect((await manual(app, s, p.id, '2026-11-26', 'CAB-NANDI', 'SGK-05', { guests: guestList(5) })).booking.body.error.code).toBe('CABIN_CAPACITY_EXCEEDED');
  });

  it('manual booking is refused for non-active partners, for non-Admin staff, and with someone else\'s hold', async () => {
    const m = uniqueMobile();
    const pending = await createPartner(pool, m, 'PENDING_ACTIVATION');
    expect((await A(app, s.admin).post('/api/v1/admin/booking-holds', { partnerId: pending, date: '2026-11-26', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03' })).body.error.code).toBe('GP_NOT_ACTIVE');
    const p = await activePartner(app, pool);
    for (const jar of [s.RECEPTION, s.MD]) expect((await A(app, jar).post('/api/v1/admin/booking-holds', { partnerId: p.id, date: '2026-11-26', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03' })).status).toBe(403);
    const h = await A(app, s.admin).post('/api/v1/admin/booking-holds', { partnerId: p.id, date: '2026-11-26', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03' });
    const other = await require('./helpers').loginStaff(app, (await require('./helpers').createStaff(pool, 'ADMIN')).email);
    const r = await A(app, other).post('/api/v1/admin/bookings/manual', { partnerId: p.id, holdId: h.body.holdId, guests: guestList(1), purposeCode: 'LAND_DEAL',
      agenda: 'Discuss joint development of a 2-acre plot near the ring road and next steps.', requestedDecisionMaker: 'NONE', specialRequirements: [] });
    expect(r.body.error.code).toBe('HOLD_NOT_OWNED');
    void loginPartner;
  });

  // ---------------------------------------------------------------- guests + tabs
  it('guest directory: Admin only, read-only, search by name or mobile, bookings and name history (P7-11)', async () => {
    const mobile = uniqueMobile();
    await request(app, pool, { date: '2026-11-27', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE', guests: [{ name: 'Gopal Krishna', mobile }] });
    await request(app, pool, { date: '2026-11-27', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'NONE', guests: [{ name: 'G. Krishna', mobile }] });
    const byName = await A(app, s.admin).get('/api/v1/admin/guests?q=Gopal');
    expect(byName.body.items[0]).toMatchObject({ name: 'Gopal Krishna', bookings: 2, partners: 2, nameDiffers: true });
    const byMobile = await A(app, s.admin).get(`/api/v1/admin/guests?q=${mobile.slice(-6)}`);
    const id = byMobile.body.items[0].id;
    const d = await A(app, s.admin).get(`/api/v1/admin/guests/${id}`);
    expect(d.body.nameHistory.map((h: { name: string }) => h.name)).toEqual(['G. Krishna']);
    expect(d.body.bookings).toHaveLength(2);
    for (const jar of [s.RECEPTION, s.MD]) expect((await A(app, jar).get('/api/v1/admin/guests')).status).toBe(403);
    expect((await patch(app, s.admin, `/api/v1/admin/guests/${id}`, { name: 'X' })).status).toBe(404); // no edit endpoint
  });

  it('Admin list has the PRD tabs plus Declined and Rescheduled (P7-10)', async () => {
    const l = await A(app, s.admin).get('/api/v1/admin/bookings?tab=all');
    expect(Object.keys(l.body.tabCounts)).toEqual(['all', 'review', 'leadership', 'confirm', 'confirmed', 'completed', 'cancelled', 'rejected', 'expired', 'noshow', 'declined', 'rescheduled']);
    const c = await A(app, s.admin).get('/api/v1/admin/bookings?tab=cancelled');
    expect(c.body.items.every((x: { status: string }) => x.status === 'CANCELLED')).toBe(true);
  });
});
