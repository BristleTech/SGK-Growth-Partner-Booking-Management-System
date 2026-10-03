import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { api } from './booking-helpers';
import { TestClock, createTestApp } from './helpers';
import { testPool } from './test-db';
import { Staff, activeResources, request, staffJars, statusOf } from './workflow-helpers';

/** Clock: Mon 5 Oct 2026, 09:00 IST. Dates used: 9, 10, 13 Oct 2026. */
describe('Phase 6 — routing, leader decisions, Admin 8-point confirmation and Admin rejection', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  const clock = new TestClock(new Date('2026-10-05T09:00:00+05:30'));
  const A = (jar: Record<string, string>) => api(app, jar);

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
  });
  beforeEach(() => clock.setIst('2026-10-05 09:00'));
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('offers exactly the 4 approved rejection reasons to staff only (P6-2)', async () => {
    const r = await A(s.admin).get('/api/v1/reference-options/REJECTION_REASON');
    expect(r.body.map((x: { label: string }) => x.label)).toEqual(['Not relevant now', 'Needs more information', 'Schedule conflict', 'Other']);
    expect(r.body.filter((x: { requiresText: boolean }) => x.requiresText).map((x: { code: string }) => x.code)).toEqual(['OTHER']);
    const { p } = await request(app, pool, { date: '2026-10-09', slotCode: 'SGK-01', dm: 'NONE' });
    expect((await A(p.jar).get('/api/v1/reference-options/REJECTION_REASON')).status).toBe(403);
  });

  it('routes MD / CEO / BDM requests only to that leader; Admin cannot choose the approver (C30)', async () => {
    const md = await request(app, pool, { date: '2026-10-09', slotCode: 'SGK-02', dm: 'MD' });
    const ceo = await request(app, pool, { date: '2026-10-09', slotCode: 'SGK-03', dm: 'CEO' });
    const bdm = await request(app, pool, { date: '2026-10-09', slotCode: 'SGK-04', dm: 'BDM' });
    for (const r of [md, ceo, bdm]) expect((await A(s.admin).post(`/api/v1/admin/bookings/${r.id}/route`, { approver: 'MD', note: 'Partner verified' })).status).toBe(200);
    expect(await statusOf(pool, ceo.id)).toEqual({ status: 'AWAITING_LEADERSHIP', leadership_decision: 'PENDING' });
    const ids = async (jar: Record<string, string>) => (await A(jar).get('/api/v1/leadership/requests')).body.waiting.map((x: { id: string }) => x.id);
    expect(await ids(s.MD)).toContain(md.id);
    expect(await ids(s.MD)).not.toEqual(expect.arrayContaining([ceo.id]));
    expect(await ids(s.CEO)).toContain(ceo.id);
    expect(await ids(s.BDM)).toContain(bdm.id);
    for (const jar of [s.MD, s.CEO]) {
      expect((await A(jar).get(`/api/v1/leadership/requests/${bdm.id}`)).body.error.code).toBe('UNAUTHORIZED_LEADERSHIP_ACTION'); // BDM never goes to MD or CEO
      expect((await A(jar).post(`/api/v1/leadership/requests/${bdm.id}/approve`)).body.error.code).toBe('UNAUTHORIZED_LEADERSHIP_ACTION');
    }
    const forLeader = await A(s.CEO).get(`/api/v1/leadership/requests/${ceo.id}`);
    expect(forLeader.body.routingNote).toBe('Partner verified');
    expect((await A(ceo.p.jar).get(`/api/v1/bookings/${ceo.ref}`)).body.routingNote).toBeUndefined();
    expect((await A(s.admin).post(`/api/v1/admin/bookings/${ceo.id}/route`)).body.error.code).toBe('INVALID_STATE_TRANSITION');
    const none = await request(app, pool, { date: '2026-10-09', slotCode: 'SGK-05', dm: 'NONE' });
    expect((await A(s.admin).post(`/api/v1/admin/bookings/${none.id}/route`)).body.error.code).toBe('NOT_APPLICABLE_FOR_NONE');
    for (const jar of [s.RECEPTION, s.MD]) expect((await A(jar).post(`/api/v1/admin/bookings/${none.id}/route`)).status).toBe(403);
  });

  it('a leader approves: Awaiting confirmation, decision recorded with the note (visible to Admin, not the partner)', async () => {
    const r = await request(app, pool, { date: '2026-10-09', slotCode: 'SGK-06', dm: 'CEO' });
    expect((await A(s.CEO).post(`/api/v1/leadership/requests/${r.id}/approve`)).body.error.code).toBe('INVALID_STATE_TRANSITION'); // not routed yet
    await A(s.admin).post(`/api/v1/admin/bookings/${r.id}/route`);
    const ok = await A(s.CEO).post(`/api/v1/leadership/requests/${r.id}/approve`, { note: 'Happy to meet' });
    expect(ok.status).toBe(200);
    expect(await statusOf(pool, r.id)).toEqual({ status: 'AWAITING_CONFIRMATION', leadership_decision: 'APPROVED' });
    expect((await A(s.admin).get(`/api/v1/admin/bookings/${r.id}`)).body.approvalNote).toBe('Happy to meet');
    expect((await A(r.p.jar).get(`/api/v1/bookings/${r.ref}`)).body.approvalNote).toBeUndefined();
    expect((await A(s.CEO).post(`/api/v1/leadership/requests/${r.id}/approve`)).body.error.code).toBe('INVALID_STATE_TRANSITION');
    const dec = await pool.query(`SELECT decision, note FROM booking.booking_decisions WHERE booking_id = $1 ORDER BY decision_at`, [r.id]);
    expect(dec.rows).toEqual([{ decision: 'PENDING', note: null }, { decision: 'APPROVED', note: 'Happy to meet' }]);
  });

  it('a leader rejects with a reason ("Other" needs a message); the cell is released; the partner sees why', async () => {
    const r = await request(app, pool, { date: '2026-10-09', slotCode: 'SGK-07', dm: 'BDM' });
    await A(s.admin).post(`/api/v1/admin/bookings/${r.id}/route`);
    expect((await A(s.BDM).post(`/api/v1/leadership/requests/${r.id}/reject`, {})).body.error.code).toBe('REASON_REQUIRED');
    expect((await A(s.BDM).post(`/api/v1/leadership/requests/${r.id}/reject`, { reasonCode: 'OTHER' })).body.error.details.fields.message).toBeDefined();
    const ok = await A(s.BDM).post(`/api/v1/leadership/requests/${r.id}/reject`, { reasonCode: 'SCHEDULE_CONFLICT', message: 'Travelling that week' });
    expect(ok.status).toBe(200);
    expect(await statusOf(pool, r.id)).toEqual({ status: 'REJECTED', leadership_decision: 'REJECTED' });
    expect(await activeResources(pool, r.id)).toEqual([]);
    const mine = await A(r.p.jar).get(`/api/v1/bookings/${r.ref}`);
    expect(mine.body).toMatchObject({ status: 'REJECTED', rejectionReason: 'Schedule conflict — Travelling that week', rejectedBy: 'BDM' });
  });

  it('Admin confirms only after approval, with all 8 checks evaluated by the server', async () => {
    const r = await request(app, pool, { date: '2026-10-10', slotCode: 'SGK-01', dm: 'MD' });
    expect((await A(s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true })).body.error.code).toBe('LEADERSHIP_APPROVAL_REQUIRED');
    await A(s.admin).post(`/api/v1/admin/bookings/${r.id}/route`);
    expect((await A(s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true })).body.error.code).toBe('INVALID_STATE_TRANSITION');
    await A(s.MD).post(`/api/v1/leadership/requests/${r.id}/approve`);
    const check = await A(s.admin).get(`/api/v1/admin/bookings/${r.id}/confirmation-check`);
    expect(check.body.checks.map((c: { label: string }) => c.label)).toEqual([
      'Growth Partner verified', 'Guest details', 'Date and slot', 'Cabin', 'Requested decision maker', 'Approval status', 'Requirements', 'Final availability',
    ]);
    expect(check.body.checks.every((c: { passed: boolean }) => c.passed)).toBe(true);
    expect((await A(s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, {})).body.error.details.fields.verified).toBeDefined();
    const ok = await A(s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true });
    expect(ok.body.status).toBe('CONFIRMED');
    expect(ok.body.confirmationChecklist.checks).toHaveLength(8);
    expect((await A(s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true })).body.error.code).toBe('INVALID_STATE_TRANSITION');
    const cal = await A(s.admin).get('/api/v1/admin/calendar?date=2026-10-10');
    expect(cal.body.rows[0].cells.find((c: { cabinCode: string }) => c.cabinCode === 'CAB-LOTUS')).toMatchObject({ state: 'CONFIRMED', booking: { referenceId: r.ref } });
    expect((await A(r.p.jar).get(`/api/v1/bookings/${r.ref}`)).body.status).toBe('CONFIRMED');
  });

  it('"No specific person": Admin approves & confirms directly; leaders see it under For information, read-only', async () => {
    const r = await request(app, pool, { date: '2026-10-10', slotCode: 'SGK-02', dm: 'NONE' });
    const ok = await A(s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true });
    expect(ok.body).toMatchObject({ status: 'CONFIRMED', leadershipDecision: 'NOT_REQUIRED' });
    for (const jar of [s.MD, s.CEO, s.BDM]) {
      const info = await A(jar).get('/api/v1/leadership/for-information');
      expect(info.body.items.map((x: { id: string }) => x.id)).toContain(r.id);
      const d = await A(jar).get(`/api/v1/leadership/requests/${r.id}`);
      expect(d.body).toMatchObject({ readOnly: true, canDecide: false });
      expect((await A(jar).post(`/api/v1/leadership/requests/${r.id}/approve`)).status).toBe(403);
    }
  });

  it('refuses confirmation when any single check fails, even if the browser says "verified"', async () => {
    const make = async (slotCode: string) => {
      const r = await request(app, pool, { date: '2026-10-13', slotCode, dm: 'NONE' });
      return r;
    };
    const failing = async (id: string) => {
      const res = await A(s.admin).post(`/api/v1/admin/bookings/${id}/confirm`, { verified: true });
      expect(res.body.error.code).toBe('CONFIRMATION_CHECK_FAILED');
      return res.body.error.details.checks.filter((c: { passed: boolean }) => !c.passed).map((c: { key: string }) => c.key);
    };
    const a = await make('SGK-01');
    await pool.query(`UPDATE partner.growth_partners SET kyc_status = 'RESUBMITTED_AWAITING_REVIEW' WHERE id = (SELECT growth_partner_id FROM booking.bookings WHERE id = $1)`, [a.id]);
    expect(await failing(a.id)).toEqual(['PARTNER_VERIFIED']);
    await pool.query(`UPDATE partner.growth_partners SET kyc_status = 'VERIFIED' WHERE id = (SELECT growth_partner_id FROM booking.bookings WHERE id = $1)`, [a.id]); // restore
    const b = await make('SGK-02');
    await pool.query(`INSERT INTO booking.booking_special_requirements (booking_id, requirement_code) VALUES ($1, 'DISPLAY')`, [b.id]);
    expect(await failing(b.id)).toEqual(['REQUIREMENTS']);
    await pool.query(`DELETE FROM booking.booking_special_requirements WHERE booking_id = $1 AND requirement_code = 'DISPLAY'`, [b.id]); // restore
    const c = await make('SGK-03');
    await pool.query(`UPDATE booking.booking_resources SET active = false, released_at = now(), release_reason = 'RECONCILED' WHERE booking_id = $1`, [c.id]);
    expect(await failing(c.id)).toEqual(['FINAL_AVAILABILITY']);
    const d = await make('SGK-04');
    const staff = (await pool.query(`SELECT id FROM identity.staff_users LIMIT 1`)).rows[0].id;
    await pool.query(`INSERT INTO booking.cabin_blocks (booking_date, cabin_id, slot_id, reason_code, created_by)
      SELECT booking_date, cabin_id, slot_id, 'CLEANING', $2 FROM booking.bookings WHERE id = $1`, [d.id, staff]);
    expect(await failing(d.id)).toEqual(['CABIN', 'FINAL_AVAILABILITY']);
    await pool.query(`UPDATE booking.cabin_blocks SET released_at = now(), released_by = $2 WHERE booking_date = '2026-10-13' AND released_at IS NULL AND reason_code = 'CLEANING'
      AND slot_id = (SELECT slot_id FROM booking.bookings WHERE id = $1)`, [d.id, staff]); // restore
    const e = await make('SGK-05');
    clock.setIst('2026-10-13 16:00');
    expect(await failing(e.id)).toEqual(['DATE_AND_SLOT']);
  });

  it('Admin rejects only at Under review and Awaiting confirmation, with a reason (C44)', async () => {
    const r1 = await request(app, pool, { date: '2026-10-10', slotCode: 'SGK-03', dm: 'NONE' });
    expect((await A(s.admin).post(`/api/v1/admin/bookings/${r1.id}/reject`, {})).body.error.code).toBe('REASON_REQUIRED');
    const ok = await A(s.admin).post(`/api/v1/admin/bookings/${r1.id}/reject`, { reasonCode: 'NEEDS_MORE_INFORMATION' });
    expect(ok.body).toMatchObject({ status: 'REJECTED', rejectionReason: 'Needs more information', rejectedBy: 'ADMIN' });
    expect(await activeResources(pool, r1.id)).toEqual([]);
    const r2 = await request(app, pool, { date: '2026-10-10', slotCode: 'SGK-04', dm: 'CEO' });
    await A(s.admin).post(`/api/v1/admin/bookings/${r2.id}/route`);
    expect((await A(s.admin).post(`/api/v1/admin/bookings/${r2.id}/reject`, { reasonCode: 'NOT_RELEVANT_NOW' })).body.error.code).toBe('INVALID_STATE_TRANSITION');
    await A(s.CEO).post(`/api/v1/leadership/requests/${r2.id}/approve`);
    expect((await A(s.admin).post(`/api/v1/admin/bookings/${r2.id}/reject`, { reasonCode: 'OTHER', message: 'Cabin needed for an audit' })).body.status).toBe('REJECTED');
    expect((await A(s.MD).post(`/api/v1/admin/bookings/${r2.id}/reject`, { reasonCode: 'OTHER', message: 'x' })).status).toBe(403);
  });
});
