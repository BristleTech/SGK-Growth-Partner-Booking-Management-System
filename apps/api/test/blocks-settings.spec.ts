import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { Jar, TestClock, cookieHeader, createPartner, createStaff, createTestApp, loginPartner, loginStaff, uniqueMobile } from './helpers';
import { testPool } from './test-db';

/** Clock: Monday 5 Oct 2026, 09:00 IST. Dates used here (21–31 Oct) are not used by other test files. */
describe('Phase 4 — Admin blocks, cabin calendar, settings and holidays', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  let adminName: string;
  const others: Record<string, Jar> = {};
  const clock = new TestClock(new Date('2026-10-05T09:00:00+05:30'));
  const http = () => request(app.getHttpServer());
  const as = (jar: Jar) => ({
    get: (u: string) => http().get(u).set('Cookie', cookieHeader(jar)),
    post: (u: string, b: object = {}) => http().post(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    put: (u: string, b: object = {}) => http().put(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    del: (u: string) => http().delete(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? ''),
  });
  const block = (date: string, cabinCode: string, slotCode: string, reasonCode = 'MAINTENANCE', note?: string) =>
    as(admin).post('/api/v1/admin/cabin-blocks', { date, cabinCode, slotCode, reasonCode, note });

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    const a = await createStaff(pool, 'ADMIN');
    adminName = 'Test ADMIN';
    admin = await loginStaff(app, a.email);
    for (const role of ['RECEPTION', 'MD', 'CEO', 'BDM']) others[role] = await loginStaff(app, (await createStaff(pool, role)).email);
    const m = uniqueMobile();
    await createPartner(pool, m, 'ACTIVE');
    others.GP = await loginPartner(app, m);
  });
  beforeEach(() => clock.setIst('2026-10-05 09:00'));
  afterAll(async () => {
    await pool.query(`UPDATE platform.system_settings SET value = '["MON", "TUE", "WED", "THU", "FRI", "SAT"]' WHERE key = 'working_days'`);
    await pool.query(`UPDATE platform.system_settings SET value = '30' WHERE key = 'booking_window_days'`);
    await pool.query(`UPDATE platform.system_settings SET value = '{"open": "09:30", "close": "19:00"}' WHERE key = 'office_hours'`);
    await app.close();
    await pool.end();
  });

  it('keeps the cabin calendar, blocks, settings and holidays for Admin only (P4-12)', async () => {
    const urls = ['/api/v1/admin/calendar?date=2026-10-21', '/api/v1/admin/settings', '/api/v1/admin/holidays'];
    for (const [who, jar] of Object.entries(others)) {
      for (const u of urls) expect([who, u, (await as(jar).get(u)).status]).toEqual([who, u, 403]);
      expect([who, (await as(jar).post('/api/v1/admin/cabin-blocks', {})).status]).toEqual([who, 403]);
    }
    expect((await http().get(urls[0])).status).toBe(401);
    for (const u of urls) expect((await as(admin).get(u)).status).toBe(200);
  });

  it('offers exactly the 7 approved block reasons (P4-3)', async () => {
    const res = await as(admin).get('/api/v1/reference-options/BLOCK_REASON');
    expect(res.body.map((r: { label: string }) => r.label)).toEqual([
      'Maintenance', 'Management requirement', 'Internal meeting', 'Cleaning', 'Private reservation', 'Office event', 'Other',
    ]);
    expect(res.body.filter((r: { requiresText: boolean }) => r.requiresText).map((r: { code: string }) => r.code)).toEqual(['OTHER']);
  });

  it('needs a reason, and a note when the reason is Other', async () => {
    expect((await as(admin).post('/api/v1/admin/cabin-blocks', { date: '2026-10-21', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01' })).body.error.code).toBe('REASON_REQUIRED');
    const noNote = await block('2026-10-21', 'CAB-LOTUS', 'SGK-01', 'OTHER');
    expect(noNote.body.error.details.fields.note).toBeDefined();
    const withNote = await block('2026-10-21', 'CAB-LOTUS', 'SGK-01', 'OTHER', 'Photo shoot for brochure');
    expect(withNote.status).toBe(201);
    const cab = (await pool.query(`SELECT id FROM master.cabins WHERE code = 'CAB-VAJRA'`)).rows[0].id;
    const slot = (await pool.query(`SELECT id FROM master.slots WHERE code = 'SGK-01'`)).rows[0].id;
    const staff = (await pool.query(`SELECT id FROM identity.staff_users LIMIT 1`)).rows[0].id;
    await expect(pool.query(`INSERT INTO booking.cabin_blocks (booking_date, cabin_id, slot_id, reason_code, created_by) VALUES ('2026-10-21', $1, $2, 'OTHER', $3)`, [cab, slot, staff]))
      .rejects.toThrow(/block_other_needs_note/);
  });

  it('refuses a second block on the same cell, even when two Admins click at once', async () => {
    expect((await block('2026-10-22', 'CAB-LOTUS', 'SGK-03')).status).toBe(201);
    expect((await block('2026-10-22', 'CAB-LOTUS', 'SGK-03', 'CLEANING')).body.error.code).toBe('SLOT_ALREADY_BLOCKED');
    const second = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
    const [a, b] = await Promise.all([
      block('2026-10-22', 'CAB-SURYA', 'SGK-05'),
      as(second).post('/api/v1/admin/cabin-blocks', { date: '2026-10-22', cabinCode: 'CAB-SURYA', slotCode: 'SGK-05', reasonCode: 'CLEANING' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const n = await pool.query(`SELECT count(*)::int AS n FROM booking.cabin_blocks b JOIN master.cabins c ON c.id = b.cabin_id WHERE booking_date = '2026-10-22' AND c.code = 'CAB-SURYA' AND released_at IS NULL`);
    expect(n.rows[0].n).toBe(1);
  });

  it('refuses blocks on started slots, Sundays and holidays', async () => {
    clock.setIst('2026-10-05 10:30');
    expect((await block('2026-10-05', 'CAB-LOTUS', 'SGK-01')).body.error.code).toBe('SLOT_IN_PAST');
    expect((await block('2026-10-05', 'CAB-LOTUS', 'SGK-02')).status).toBe(201);
    expect((await block('2026-10-25', 'CAB-LOTUS', 'SGK-02')).body.error.code).toBe('DAY_CLOSED'); // Sunday
    const h = await as(admin).post('/api/v1/admin/holidays', { date: '2026-10-23', name: 'Dussehra (test)' });
    expect((await block('2026-10-23', 'CAB-LOTUS', 'SGK-02')).body.error.code).toBe('DAY_CLOSED');
    await as(admin).del(`/api/v1/admin/holidays/${h.body.id}`);
  });

  it('unblocks, making the cell available again; both actions are audited', async () => {
    const b = await block('2026-10-24', 'CAB-AAKASH', 'SGK-06', 'INTERNAL_MEETING');
    const del = await as(admin).del(`/api/v1/admin/cabin-blocks/${b.body.id}`);
    expect(del.status).toBe(204);
    expect((await as(admin).del(`/api/v1/admin/cabin-blocks/${b.body.id}`)).status).toBe(404);
    const avail = await as(others.GP).get('/api/v1/availability/2026-10-24/CAB-AAKASH');
    expect(avail.body.cabin.slots.find((s: { code: string }) => s.code === 'SGK-06').state).toBe('AVAILABLE');
    const audit = await pool.query(`SELECT action, category FROM platform.audit_events WHERE entity_id = $1 ORDER BY id`, [b.body.id]);
    expect(audit.rows).toEqual([{ action: 'CABIN_BLOCKED', category: 'BUSINESS' }, { action: 'CABIN_UNBLOCKED', category: 'BUSINESS' }]);
  });

  it('shows the Admin cabin calendar: available, blocked (with reason and who) and past cells; closed days have no grid', async () => {
    await block('2026-10-26', 'CAB-VAJRA', 'SGK-04', 'OTHER', 'Board visit');
    const cal = await as(admin).get('/api/v1/admin/calendar?date=2026-10-26');
    expect(cal.body.closed).toBeNull();
    expect(cal.body.rows).toHaveLength(7);
    expect(cal.body.rows[0].cells).toHaveLength(5);
    const cell = cal.body.rows[3].cells.find((c: { cabinCode: string }) => c.cabinCode === 'CAB-VAJRA');
    expect(cell).toMatchObject({ state: 'BLOCKED', block: { reasonLabel: 'Other', note: 'Board visit', createdByName: adminName } });
    expect(cal.body.summary).toEqual({ total: 35, available: 34, blocked: 1, past: 0 });
    clock.setIst('2026-10-26 15:30');
    const later = await as(admin).get('/api/v1/admin/calendar?date=2026-10-26');
    expect(later.body.summary).toEqual({ total: 35, available: 15, blocked: 1, past: 19 });
    const sunday = await as(admin).get('/api/v1/admin/calendar?date=2026-10-25');
    expect(sunday.body).toMatchObject({ closed: 'NON_WORKING', rows: [] });
  });

  it('reads and validates booking settings with the approved defaults and choices (P4-5 to P4-9)', async () => {
    const s = await as(admin).get('/api/v1/admin/settings');
    expect(s.body).toMatchObject({
      bookingWindowDays: 30, minimumNoticeMinutes: 0, workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
      officeHours: { open: '09:30', close: '19:00' }, lastBookableDate: '2026-11-04',
    });
    expect(s.body.noticeOptions.map((o: { label: string }) => o.label)).toEqual(['Until the slot starts', '1 hour before', '2 hours before', '4 hours before', '24 hours before']);
    expect(Object.keys(s.body).some((k) => /expiry|grace|noShow/i.test(k))).toBe(false);
    const bad = await as(admin).put('/api/v1/admin/settings', { bookingWindowDays: 0, minimumNoticeMinutes: 30, workingDays: [], officeHours: { open: '08:00', close: '19:00' } });
    expect(Object.keys(bad.body.error.details.fields).sort()).toEqual(['bookingWindowDays', 'minimumNoticeMinutes', 'officeHours', 'workingDays']);
  });

  it('applies setting changes at once and audits them (P4-15)', async () => {
    const before = await as(others.GP).get('/api/v1/availability?date=2026-10-25');
    expect(before.body.state).toBe('NON_WORKING');
    const put = await as(admin).put('/api/v1/admin/settings', { workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'], bookingWindowDays: 60 });
    expect(put.body.lastBookableDate).toBe('2026-12-04');
    expect((await as(others.GP).get('/api/v1/availability?date=2026-10-25')).body.state).toBe('AVAILABLE');
    expect((await as(others.GP).get('/api/v1/availability?date=2026-11-20')).status).toBe(200);
    const audit = await pool.query(`SELECT before_state, after_state FROM platform.audit_events WHERE action = 'SETTINGS_CHANGED' ORDER BY id DESC LIMIT 1`);
    expect(audit.rows[0].after_state.booking_window_days).toBe(60);
    expect(audit.rows[0].before_state.booking_window_days).toBe(30);
    const row = await pool.query(`SELECT updated_by FROM platform.system_settings WHERE key = 'booking_window_days'`);
    expect(row.rows[0].updated_by).not.toBeNull();
    await as(admin).put('/api/v1/admin/settings', { workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'], bookingWindowDays: 30 });
  });

  it('manages holidays: no past dates, no duplicates, removable, audited', async () => {
    expect((await as(admin).post('/api/v1/admin/holidays', { date: '2026-10-01', name: 'Past' })).body.error.details.fields.date).toBeDefined();
    const h = await as(admin).post('/api/v1/admin/holidays', { date: '2026-10-28', name: 'Founders day (test)' });
    expect(h.status).toBe(201);
    expect((await as(admin).post('/api/v1/admin/holidays', { date: '2026-10-28', name: 'Again' })).body.error.code).toBe('DUPLICATE_HOLIDAY');
    const cal = await as(admin).get('/api/v1/admin/calendar?date=2026-10-28');
    expect(cal.body).toMatchObject({ closed: 'HOLIDAY', holidayName: 'Founders day (test)' });
    expect((await as(admin).del(`/api/v1/admin/holidays/${h.body.id}`)).status).toBe(204);
    const audit = await pool.query(`SELECT action FROM platform.audit_events WHERE entity_id = $1 ORDER BY id`, [h.body.id]);
    expect(audit.rows.map((r) => r.action)).toEqual(['HOLIDAY_ADDED', 'HOLIDAY_REMOVED']);
  });

  it('keeps the slot template fixed: 5 cabins × 7 slots = 35, breaks never bookable (P4-11)', async () => {
    const s = await as(admin).get('/api/v1/admin/settings');
    expect(s.body.slotTemplate.cabins).toHaveLength(5);
    expect(s.body.slotTemplate.slots).toHaveLength(7);
    expect(s.body.slotTemplate.nonBookable).toHaveLength(3);
    expect((await as(admin).put('/api/v1/admin/settings', { slots: [] })).body).not.toHaveProperty('slots');
  });
});
