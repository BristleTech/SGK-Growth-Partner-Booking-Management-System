import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { AGENDA, activePartner, api, bookingBody, guestList, holdAndBook } from './booking-helpers';
import { Jar, TestClock, cookieHeader, createPartner, createStaff, createTestApp, loginPartner, loginStaff, uniqueMobile } from './helpers';
import { testPool } from './test-db';

/** Clock: Mon 5 Oct 2026, 09:00 IST. Phase 5 uses dates 29 Oct – 3 Nov (not used by other test files). */
describe('Phase 5 — review hold, submission, guests, special requirements, one-per-day', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  const clock = new TestClock(new Date('2026-10-05T09:00:00+05:30'));

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    admin = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
  });
  beforeEach(() => clock.setIst('2026-10-05 09:00'));
  afterAll(async () => {
    await pool.query(`UPDATE platform.system_settings SET value = 'true' WHERE key = 'one_booking_per_gp_per_day'`);
    await app.close();
    await pool.end();
  });

  it('offers exactly the approved meeting purposes and special requirements (P5-1, C47, C51)', async () => {
    const p = await activePartner(app, pool);
    const purposes = await api(app, p.jar).get('/api/v1/reference-options/MEETING_PURPOSE');
    expect(purposes.body.map((x: { label: string }) => x.label)).toEqual(['Investment meet', 'Land deal', 'Idea / concept', 'JD / JV', 'Business partnership', 'Other']);
    expect(purposes.body.filter((x: { requiresText: boolean }) => x.requiresText).map((x: { code: string }) => x.code)).toEqual(['OTHER']);
    const reqs = await api(app, p.jar).get('/api/v1/reference-options/SPECIAL_REQUIREMENT');
    expect(reqs.body.map((x: { label: string }) => x.label)).toEqual([
      'Project presentation', 'Display', 'Video presentation', 'Project documents', 'Investment documents', 'Land documents', 'Tea / coffee', 'Water', 'Seating arrangement',
    ]);
    expect(reqs.body.filter((x: { requiresPresentationScreen: boolean }) => x.requiresPresentationScreen).map((x: { label: string }) => x.label)).toEqual(['Project presentation', 'Display', 'Video presentation']);
    expect((await api(app, p.jar).get('/api/v1/reference-options/BLOCK_REASON')).status).toBe(403);
  });

  it('holds a cell for 5 minutes; others see it Unavailable and cannot hold it; a new hold replaces the old one (PRD §13)', async () => {
    const a = await activePartner(app, pool);
    const b = await activePartner(app, pool);
    const date = '2026-10-29';
    const hold = await api(app, a.jar).post('/api/v1/booking-holds', { date, cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01' });
    expect(hold.status).toBe(201);
    expect(new Date(hold.body.holdExpiresAt).getTime() - clock.t.getTime()).toBe(5 * 60_000);
    const cellOf = async (jar: Jar) =>
      (await api(app, jar).get(`/api/v1/availability/${date}/CAB-LOTUS`)).body.cabin.slots.find((s: { code: string }) => s.code === 'SGK-01').state;
    expect(await cellOf(a.jar)).toBe('HELD_BY_YOU');
    expect(await cellOf(b.jar)).toBe('UNAVAILABLE');
    expect((await api(app, b.jar).post('/api/v1/booking-holds', { date, cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01' })).body.error.code).toBe('SLOT_NOT_AVAILABLE');
    expect((await api(app, b.jar).del(`/api/v1/booking-holds/${hold.body.holdId}`)).status).toBe(403);
    await api(app, a.jar).post('/api/v1/booking-holds', { date, cabinCode: 'CAB-NANDI', slotCode: 'SGK-01' });
    expect(await cellOf(b.jar)).toBe('AVAILABLE'); // the first hold was released
    const c = await api(app, b.jar).post('/api/v1/booking-holds', { date, cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01' });
    expect((await api(app, b.jar).del(`/api/v1/booking-holds/${c.body.holdId}`)).status).toBe(204);
    expect(await cellOf(a.jar)).toBe('AVAILABLE');
  });

  it('submits a request: Under review, reference with the meeting year, decision rows, reservation, audit', async () => {
    const p = await activePartner(app, pool);
    const { hold, booking } = await holdAndBook(app, p.jar, { date: '2026-10-29', slotCode: 'SGK-03', dm: 'CEO', specialRequirements: ['WATER', 'TEA_COFFEE'], specialInstructions: 'Please keep 2 extra chairs' });
    expect(hold.status).toBe(201);
    expect(booking.status).toBe(201);
    expect(booking.body).toMatchObject({ status: 'UNDER_REVIEW', leadershipDecision: 'PENDING', date: '2026-10-29', decisionMaker: 'CEO', canCancel: true });
    expect(booking.body.referenceId).toMatch(/^SGK-GP-2026-\d{6}$/);
    expect(booking.body.specialRequirements.map((r: { label: string }) => r.label)).toEqual(['Tea / coffee', 'Water']);
    expect(booking.body.guests[0].mobileMasked).toMatch(/^\+91 \d{5} •••\d{2}$/);
    const id = (await pool.query('SELECT id FROM booking.bookings WHERE reference_id = $1', [booking.body.referenceId])).rows[0].id;
    const res = (await pool.query('SELECT resource_type, active, hold_expires_at FROM booking.booking_resources WHERE booking_id = $1', [id])).rows;
    expect(res).toEqual([{ resource_type: 'PRIMARY', active: true, hold_expires_at: null }]);
    expect((await pool.query('SELECT decision, requested_role FROM booking.booking_decisions WHERE booking_id = $1', [id])).rows).toEqual([{ decision: 'PENDING', requested_role: 'CEO' }]);
    expect((await pool.query('SELECT reference_id, is_current FROM booking.booking_references WHERE booking_id = $1', [id])).rows).toEqual([{ reference_id: booking.body.referenceId, is_current: true }]);
    expect((await pool.query(`SELECT category FROM platform.audit_events WHERE action = 'BOOKING_SUBMITTED' AND entity_id = $1`, [id])).rows).toEqual([{ category: 'BUSINESS' }]);
    const none = await holdAndBook(app, (await activePartner(app, pool)).jar, { date: '2026-10-29', slotCode: 'SGK-04', dm: 'NONE' });
    expect(none.booking.body.leadershipDecision).toBe('NOT_REQUIRED');
    const list = await api(app, p.jar).get('/api/v1/bookings');
    expect(list.body.items.map((x: { referenceId: string }) => x.referenceId)).toContain(booking.body.referenceId);
  });

  it('numbers references sequentially and allows a skipped number (C10, C22)', async () => {
    const a = await holdAndBook(app, (await activePartner(app, pool)).jar, { date: '2026-10-30', slotCode: 'SGK-01' });
    await pool.query(`SELECT nextval('booking.booking_number_seq')`);
    const b = await holdAndBook(app, (await activePartner(app, pool)).jar, { date: '2026-10-30', slotCode: 'SGK-02' });
    expect(Number(b.booking.body.referenceId.slice(-6))).toBe(Number(a.booking.body.referenceId.slice(-6)) + 2);
  });

  it('validates guests, purpose, agenda and decision maker (P5-1, P5-2, P5-4, C27)', async () => {
    const p = await activePartner(app, pool);
    const hold = await api(app, p.jar).post('/api/v1/booking-holds', { date: '2026-10-30', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-01' });
    const send = (o: object) => api(app, p.jar).post('/api/v1/bookings', { ...bookingBody(hold.body.holdId, { date: '2026-10-30' }), ...o });
    const fields = async (o: object) => (await send(o)).body.error.details.fields;
    expect((await fields({ guests: [] })).guests).toBeDefined();
    expect((await fields({ agenda: 'x'.repeat(49) })).agenda).toBe('Write at least 50 characters');
    expect((await fields({ agenda: 'x'.repeat(1001) })).agenda).toBe('Use at most 1,000 characters');
    expect((await fields({ purposeCode: 'OTHER' })).purposeOtherText).toBeDefined();
    expect((await fields({ purposeCode: 'NOPE' })).purposeCode).toBeDefined();
    expect((await fields({ requestedDecisionMaker: 'COO' })).requestedDecisionMaker).toBeDefined();
    const dup = uniqueMobile();
    expect((await fields({ guests: [{ name: 'A B', mobile: dup }, { name: 'C D', mobile: dup }] }))['guests.1.mobile']).toBe('This guest is already added');
    expect((await fields({ guests: [{ name: 'Me Myself', mobile: p.mobile }] }))['guests.0.mobile']).toBe('A guest cannot use your own mobile number');
    expect((await fields({ guests: [{ name: 'A B', mobile: '12345' }] }))['guests.0.mobile']).toBeDefined();
    expect((await fields({ guests: [{ name: 'A B', mobile: uniqueMobile(), email: 'bad' }] }))['guests.0.email']).toBeDefined();
    expect((await fields({ specialRequirements: ['CHAMPAGNE'] })).specialRequirements).toBeDefined();
    const ok = await send({ agenda: 'y'.repeat(50), purposeCode: 'OTHER', purposeOtherText: 'Mandate signing' });
    expect(ok.status).toBe(201);
    expect(ok.body.purpose).toEqual({ code: 'OTHER', label: 'Other', otherText: 'Mandate signing' });
  });

  it('allows 1 + guests up to the cabin capacity: 4 guests in a standard cabin, 9 in Surya (C25, C28)', async () => {
    const five = await holdAndBook(app, (await activePartner(app, pool)).jar, { date: '2026-10-30', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-03', guests: guestList(5) });
    expect(five.booking.body.error).toMatchObject({ code: 'CABIN_CAPACITY_EXCEEDED', details: { maxGuests: 4 } });
    const four = await holdAndBook(app, (await activePartner(app, pool)).jar, { date: '2026-10-30', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-04', guests: guestList(4) });
    expect(four.booking.status).toBe(201);
    const ten = await holdAndBook(app, (await activePartner(app, pool)).jar, { date: '2026-10-30', cabinCode: 'CAB-SURYA', slotCode: 'SGK-05', guests: guestList(10) });
    expect(ten.booking.body.error.code).toBe('CABIN_CAPACITY_EXCEEDED');
    const nine = await holdAndBook(app, (await activePartner(app, pool)).jar, { date: '2026-10-30', cabinCode: 'CAB-SURYA', slotCode: 'SGK-06', guests: guestList(9) });
    expect(nine.booking.status).toBe(201);
    expect(nine.booking.body.guests).toHaveLength(9);
  });

  it('allows Project presentation, Display and Video presentation only in Surya (C47)', async () => {
    const lotus = await holdAndBook(app, (await activePartner(app, pool)).jar, { date: '2026-10-30', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-07', specialRequirements: ['DISPLAY'] });
    expect(lotus.booking.body.error.code).toBe('SPECIAL_REQUIREMENT_NOT_AVAILABLE_IN_CABIN');
    const surya = await holdAndBook(app, (await activePartner(app, pool)).jar, { date: '2026-10-30', cabinCode: 'CAB-SURYA', slotCode: 'SGK-07', specialRequirements: ['PROJECT_PRESENTATION', 'DISPLAY', 'VIDEO_PRESENTATION'] });
    expect(surya.booking.status).toBe(201);
    expect(surya.booking.body.specialRequirements.map((r: { label: string }) => r.label)).toEqual(['Project presentation', 'Display', 'Video presentation']);
  });

  it('reuses Guest records by mobile and never overwrites the stored name (C14, P5-5)', async () => {
    const mobile = uniqueMobile();
    await holdAndBook(app, (await activePartner(app, pool)).jar, { date: '2026-11-02', slotCode: 'SGK-01', guests: [{ name: 'Suresh Reddy', mobile }] });
    const second = await holdAndBook(app, (await activePartner(app, pool)).jar, { date: '2026-11-02', slotCode: 'SGK-02', guests: [{ name: 'S. Reddy', mobile }] });
    expect(second.booking.body.guests[0].name).toBe('S. Reddy');
    const g = (await pool.query(`SELECT id, full_name, name_history FROM guest.guests WHERE mobile_e164 = $1`, [`+91${mobile}`])).rows;
    expect(g).toHaveLength(1);
    expect(g[0].full_name).toBe('Suresh Reddy');
    expect(g[0].name_history.map((h: { name: string }) => h.name)).toEqual(['S. Reddy']);
    const links = (await pool.query(`SELECT name_as_entered, name_differs FROM booking.booking_guests WHERE guest_id = $1 ORDER BY name_differs`, [g[0].id])).rows;
    expect(links).toEqual([{ name_as_entered: 'Suresh Reddy', name_differs: false }, { name_as_entered: 'S. Reddy', name_differs: true }]);
  });

  it('refuses submission after the 5 minutes; the cell is free again for others (lazy release)', async () => {
    const a = await activePartner(app, pool);
    const hold = await api(app, a.jar).post('/api/v1/booking-holds', { date: '2026-11-02', cabinCode: 'CAB-SURYA', slotCode: 'SGK-03' });
    clock.setIst('2026-10-05 09:05');
    const late = await api(app, a.jar).post('/api/v1/bookings', bookingBody(hold.body.holdId, { date: '2026-11-02' }));
    expect(late.status).toBe(410);
    expect(late.body.error.code).toBe('REVIEW_HOLD_EXPIRED');
    const b = await activePartner(app, pool);
    expect((await api(app, b.jar).post('/api/v1/booking-holds', { date: '2026-11-02', cabinCode: 'CAB-SURYA', slotCode: 'SGK-03' })).status).toBe(201);
  });

  it('allows one booking per partner per day, including Completed / No-show; other days are fine (C48, P5-3)', async () => {
    const p = await activePartner(app, pool);
    const first = await holdAndBook(app, p.jar, { date: '2026-11-03', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01' });
    expect(first.booking.status).toBe(201);
    expect((await api(app, p.jar).post('/api/v1/booking-holds', { date: '2026-11-03', cabinCode: 'CAB-NANDI', slotCode: 'SGK-05' })).body.error.code).toBe('ONE_BOOKING_PER_DAY');
    expect((await api(app, p.jar).get('/api/v1/availability?date=2026-11-03')).body.state).toBe('ALREADY_BOOKED_BY_YOU');
    const nov = await api(app, p.jar).get('/api/v1/availability/calendar?month=2026-11');
    expect(nov.body.find((d: { date: string }) => d.date === '2026-11-03').state).toBe('ALREADY_BOOKED_BY_YOU');
    expect((await api(app, p.jar).post('/api/v1/booking-holds', { date: '2026-11-04', cabinCode: 'CAB-NANDI', slotCode: 'SGK-05' })).status).toBe(201);
    // Simulate a completed meeting. Phase 10 requires COMPLETED to carry its check-in and outcome records (database rule).
    const c = await pool.connect();
    await c.query('BEGIN');
    const bk = (await c.query(`UPDATE booking.bookings SET status = 'COMPLETED', checked_in_at = now(), completed_at = now() WHERE reference_id = $1 RETURNING id, cabin_id`, [first.booking.body.referenceId])).rows[0];
    const staffId = (await c.query('SELECT id FROM identity.staff_users LIMIT 1')).rows[0].id;
    await c.query(`INSERT INTO booking.check_ins (booking_id, checked_in_at, checked_in_by, cabin_confirmed_id, guests_present, photo_id_verified, cabin_ready, verification_method)
                   VALUES ($1, now(), $2, $3, 1, true, true, 'MANUAL_SEARCH')`, [bk.id, staffId, bk.cabin_id]);
    await c.query(`INSERT INTO booking.meeting_outcomes (booking_id, outcome_code, created_by) VALUES ($1, 'DEAL_PROGRESSED', $2)`, [bk.id, staffId]);
    await c.query('COMMIT');
    c.release();
    expect((await api(app, p.jar).post('/api/v1/booking-holds', { date: '2026-11-03', cabinCode: 'CAB-NANDI', slotCode: 'SGK-06' })).body.error.code).toBe('ONE_BOOKING_PER_DAY');
    await pool.query(`UPDATE platform.system_settings SET value = 'false' WHERE key = 'one_booking_per_gp_per_day'`);
    expect((await api(app, p.jar).post('/api/v1/booking-holds', { date: '2026-11-03', cabinCode: 'CAB-NANDI', slotCode: 'SGK-06' })).status).toBe(201);
    await pool.query(`UPDATE platform.system_settings SET value = 'true' WHERE key = 'one_booking_per_gp_per_day'`);
  });

  it('shows On hold and Pending (with reference and partner name) on the Admin calendar; such cells cannot be blocked (P5-10, P5-11)', async () => {
    const a = await activePartner(app, pool);
    const b = await activePartner(app, pool);
    const date = '2026-10-31';
    await api(app, a.jar).post('/api/v1/booking-holds', { date, cabinCode: 'CAB-VAJRA', slotCode: 'SGK-01' });
    const booked = await holdAndBook(app, b.jar, { date, cabinCode: 'CAB-VAJRA', slotCode: 'SGK-02' });
    const cal = await api(app, admin).get(`/api/v1/admin/calendar?date=${date}`);
    const vajra = (row: number) => cal.body.rows[row].cells.find((c: { cabinCode: string }) => c.cabinCode === 'CAB-VAJRA');
    expect(vajra(0)).toMatchObject({ state: 'ON_HOLD', booking: { referenceId: null, partnerName: 'Test Partner' } });
    expect(vajra(1)).toMatchObject({ state: 'PENDING', booking: { referenceId: booked.booking.body.referenceId, partnerName: 'Test Partner' } });
    expect(cal.body.bookingSummary).toEqual({ onHold: 1, pending: 1 });
    for (const slotCode of ['SGK-01', 'SGK-02']) {
      const r = await api(app, admin).post('/api/v1/admin/cabin-blocks', { date, cabinCode: 'CAB-VAJRA', slotCode, reasonCode: 'CLEANING' });
      expect(r.body.error.code).toBe('SLOT_HAS_ACTIVE_BOOKING');
    }
  });

  it('is only for ACTIVE partners, and each partner sees only their own bookings', async () => {
    const m = uniqueMobile();
    await createPartner(pool, m, 'PENDING_ACTIVATION');
    const pending = await loginPartner(app, m);
    expect((await api(app, pending).post('/api/v1/booking-holds', { date: '2026-11-02', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-07' })).body.error.code).toBe('GP_NOT_ACTIVE');
    expect((await api(app, admin).post('/api/v1/booking-holds', { date: '2026-11-02', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-07' })).status).toBe(403);
    const owner = await activePartner(app, pool);
    const other = await activePartner(app, pool);
    const r = await holdAndBook(app, owner.jar, { date: '2026-11-02', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-07' });
    expect((await api(app, other.jar).get(`/api/v1/bookings/${r.booking.body.referenceId}`)).status).toBe(404);
    expect((await api(app, other.jar).post(`/api/v1/bookings/${r.booking.body.referenceId}/cancel`)).status).toBe(404);
    expect(AGENDA.length).toBeGreaterThanOrEqual(50);
    void cookieHeader;
  });

  it('refuses closed days and dates outside the window when holding', async () => {
    const p = await activePartner(app, pool);
    expect((await api(app, p.jar).post('/api/v1/booking-holds', { date: '2026-11-01', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01' })).body.error.code).toBe('SLOT_NOT_AVAILABLE'); // Sunday
    expect((await api(app, p.jar).post('/api/v1/booking-holds', { date: '2026-11-05', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01' })).body.error.code).toBe('SLOT_NOT_AVAILABLE'); // beyond 30 days
  });
});
