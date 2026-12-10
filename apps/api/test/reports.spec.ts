import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../src/audit/audit.service';
import { JobsService } from '../src/jobs/jobs.service';
import { ReportsService } from '../src/reporting/reports.service';
import { api } from './booking-helpers';
import { TestClock, createTestApp } from './helpers';
import { A } from './ops-helpers';
import { R, ok, put } from './reception-helpers';
import { testPool } from './test-db';
import { Staff, request, staffJars } from './workflow-helpers';

/**
 * Phase 11 — M1–M17 on a hand-built week (meetings 8–11 Jun 2027; all requests submitted 7 Jun 2027 IST).
 * Range 7–12 Jun: Mon–Sat, 12 Jun is a holiday, Lotus SGK-07 on 11 Jun is blocked → 5 × 35 − 1 = 174 cabin-slots.
 */
describe('Phase 11 — reports M1–M17 (exact values), filters, limits, privacy, permissions, dashboard', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  const clock = new TestClock(new Date('2027-06-07T09:00:00+05:30'));
  const at = (d: string, hm: string) => clock.setIst(`2027-06-${d} ${hm}`);
  const b: Record<string, { id: string; ref: string; p: { jar: Record<string, string>; id?: string } }> = {};
  const guestNames: string[] = [];
  const rep = (key: string, extra = '') => A(app, s.admin).get(`/api/v1/admin/reports/${key}?from=2027-06-07&to=2027-06-12${extra}`);
  /** Staff accounts left active by earlier test files; switched off for this file only and restored afterwards. */
  let parkedStaff: string[] = [];

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    // Isolation: the shared test database keeps every staff account earlier test files created (20+ Admins by the
    // time this file runs). Each booking event notifies EVERY active Admin / role holder (in-app + email), so the setup
    // below would write ~3,500 notification rows and its time would depend on test-file order (measured 3 s alone,
    // 5–6 s late in the run: the intermittent timeout). Reports never read staff or notification data, so this file
    // runs with only its own five staff accounts active; product behaviour is unchanged.
    parkedStaff = (await pool.query<{ id: string }>(`UPDATE identity.staff_users SET is_active = false WHERE is_active RETURNING id`)).rows.map((r) => r.id);
    s = await staffJars(app, pool);
    const jobs = new JobsService(pool, clock, app.get(AuditService));
    // Isolation: requests left pending by other test files would otherwise expire inside this report's range.
    clock.setIst('2027-06-06 23:00');
    await jobs.expirePendingBookings();
    await jobs.expireSuggestedSlots();
    at('07', '09:00');
    const mk = async (k: string, date: string, cabin: string, slot: string, dm: string) => {
      const name = `Report Guest ${k} ${Date.now()}`;
      guestNames.push(name);
      b[k] = await request(app, pool, { date: `2027-06-${date}`, cabinCode: `CAB-${cabin}`, slotCode: slot, dm, guests: [{ name, mobile: `98${String(Date.now()).slice(-8)}` }] });
    };
    await mk('b1', '08', 'LOTUS', 'SGK-01', 'NONE');
    await mk('b2', '08', 'NANDI', 'SGK-02', 'CEO');
    await mk('b3', '08', 'VAJRA', 'SGK-01', 'NONE');
    await mk('b4', '09', 'AAKASH', 'SGK-03', 'NONE');
    await mk('b5', '09', 'LOTUS', 'SGK-04', 'MD');
    await mk('b6', '09', 'SURYA', 'SGK-05', 'NONE');
    await mk('b7', '10', 'LOTUS', 'SGK-05', 'NONE');
    await mk('b8', '10', 'NANDI', 'SGK-05', 'NONE');
    await mk('b9', '10', 'VAJRA', 'SGK-06', 'BDM');
    await mk('b10', '08', 'AAKASH', 'SGK-07', 'NONE');
    await mk('b11', '09', 'SURYA', 'SGK-01', 'NONE');
    for (const k of ['b2', 'b5', 'b9']) await A(app, s.admin).post(`/api/v1/admin/bookings/${b[k].id}/route`);
    await A(app, s.admin).post('/api/v1/admin/cabin-blocks', { date: '2027-06-11', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-07', reasonCode: 'MAINTENANCE' });
    await A(app, s.admin).post('/api/v1/admin/holidays', { date: '2027-06-12', name: 'Report test holiday' });
    const confirm = (k: string) => A(app, s.admin).post(`/api/v1/admin/bookings/${b[k].id}/confirm`, { verified: true });
    at('07', '10:00'); await A(app, s.CEO).post(`/api/v1/leadership/requests/${b.b2.id}/approve`); await confirm('b1');
    at('07', '11:00'); await confirm('b3');
    at('07', '11:30'); await confirm('b2');
    at('07', '12:00'); await A(app, s.MD).post(`/api/v1/leadership/requests/${b.b5.id}/reject`, { reasonCode: 'SCHEDULE_CONFLICT' }); await confirm('b4');
    at('07', '12:30'); await A(app, s.admin).post(`/api/v1/admin/bookings/${b.b6.id}/reject`, { reasonCode: 'NOT_RELEVANT_NOW' });
    at('07', '12:45'); await api(app, b.b7.p.jar).post(`/api/v1/bookings/${b.b7.ref}/cancel`);
    at('07', '13:00'); await confirm('b8');
    at('07', '13:30'); await A(app, s.admin).post(`/api/v1/admin/bookings/${b.b8.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' });
    at('07', '14:00'); await confirm('b11');
    at('07', '15:00');
    await A(app, s.BDM).post(`/api/v1/leadership/requests/${b.b9.id}/suggest-slot`, { date: '2027-06-10', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-07' });
    const h = await api(app, b.b11.p.jar).post('/api/v1/booking-holds', { date: '2027-06-11', cabinCode: 'CAB-SURYA', slotCode: 'SGK-02' });
    const child = await api(app, b.b11.p.jar).post(`/api/v1/bookings/${b.b11.ref}/reschedule`, { holdId: h.body.holdId });
    b.child = { id: (await pool.query('SELECT id FROM booking.bookings WHERE reference_id = $1', [child.body.referenceId])).rows[0].id, ref: child.body.referenceId, p: b.b11.p };
    at('07', '17:00'); await confirm('child');
    at('08', '10:00'); await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${b.b1.id}/check-in`, ok);
    at('08', '10:20'); await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${b.b3.id}/no-show`);
    at('08', '10:50'); await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${b.b1.id}/complete`, { outcomeCode: 'POSITIVE_NEXT_STEP', followUpRequired: true, followUpDate: '2027-06-20', followUpOwnerCode: 'RELATIONSHIP_MANAGER' });
    at('08', '11:05'); await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${b.b2.id}/check-in`, ok);
    at('08', '11:55'); await R(app, s.RECEPTION).post(`/api/v1/reception/bookings/${b.b2.id}/complete`, { outcomeCode: 'OTHER', notes: 'Private meeting note' });
    at('08', '15:01'); await jobs.expireSuggestedSlots();
    at('08', '18:05'); await jobs.expirePendingBookings();
  });
  afterAll(async () => {
    if (parkedStaff.length) await pool.query(`UPDATE identity.staff_users SET is_active = true WHERE id = ANY($1::uuid[])`, [parkedStaff]);
    await app.close();
    await pool.end();
  });

  it('dataset is as designed', async () => {
    const st = Object.fromEntries((await pool.query(`SELECT id, status FROM booking.bookings WHERE id = ANY($1::uuid[])`, [Object.values(b).map((x) => x.id)])).rows.map((r) => [r.id, r.status]));
    expect(Object.fromEntries(Object.entries(b).map(([k, v]) => [k, st[v.id]]))).toEqual({
      b1: 'COMPLETED', b2: 'COMPLETED', b3: 'NO_SHOW', b4: 'CONFIRMED', b5: 'REJECTED', b6: 'REJECTED', b7: 'CANCELLED', b8: 'CANCELLED', b9: 'EXPIRED', b10: 'EXPIRED', b11: 'RESCHEDULED', child: 'CONFIRMED',
    });
  });

  it('M1–M7: bookings, status breakdown, meetings, cancellations, rejections, expiries', async () => {
    const r = (await rep('bookings')).body;
    expect(r.totalBookings).toBe(12);
    expect(r.daily[0]).toEqual({ day: '2027-06-07', n: 12 });
    expect(r.daily).toHaveLength(6);
    const by = Object.fromEntries(r.byStatus.map((x: { status: string; n: number }) => [x.status, x.n]));
    expect(by).toMatchObject({ COMPLETED: 2, NO_SHOW: 1, CONFIRMED: 2, REJECTED: 2, CANCELLED: 2, EXPIRED: 2, RESCHEDULED: 1, DECLINED: 0, UNDER_REVIEW: 0 });
    expect(r).toMatchObject({ confirmedMeetings: 5, completedMeetings: 2, noShows: 1, noShowRate: 33.3 });
    expect(r.cancelled).toEqual({ total: 2, byPartner: 1, bySgk: 1, afterConfirmation: 1, beforeConfirmation: 1 });
    expect(r.rejected).toEqual({ total: 2, byLeader: 1, byAdmin: 1 });
    expect(r.expired).toEqual({ total: 2, pending: 1, unansweredSuggestion: 1 });
    expect(r.definition).toMatch(/original of a rescheduled booking is not counted/);
    const ceo = (await rep('bookings', '&decisionMaker=CEO')).body;
    expect(ceo).toMatchObject({ totalBookings: 1, confirmedMeetings: 1, completedMeetings: 1 });
    expect((await rep('bookings', '&cabin=CAB-LOTUS')).body).toMatchObject({ totalBookings: 3, confirmedMeetings: 1 });
  });

  it('M8–M9: Actual and Reserved utilisation over available cabin-slots (holiday and block excluded)', async () => {
    const u = (await rep('utilisation')).body;
    expect(u.total).toEqual({ available: 174, actual: 2, reserved: 5, actualPct: 1.1, reservedPct: 2.9 });
    const lotus = u.byCabin.find((x: { key: string }) => x.key === 'CAB-LOTUS');
    expect(lotus).toMatchObject({ available: 34, actual: 1, reserved: 1, actualPct: 2.9, reservedPct: 2.9 });
    expect(u.byCabin.find((x: { key: string }) => x.key === 'CAB-SURYA')).toMatchObject({ available: 35, actual: 0, reserved: 1 });
    expect(u.bySlot.find((x: { key: string }) => x.key === 'SGK-01')).toMatchObject({ available: 25, actual: 1, reserved: 2 });
    expect(u.bySlot.find((x: { key: string }) => x.key === 'SGK-07')).toMatchObject({ available: 24 });
    expect((await rep('utilisation', '&cabin=CAB-LOTUS')).body.total).toEqual({ available: 34, actual: 1, reserved: 1, actualPct: 2.9, reservedPct: 2.9 });
    expect(u.definition).toMatch(/do not compare one with the other/);
  });

  it('M10–M13: Growth Partner activity, decision makers, purposes, KYC pipeline', async () => {
    const gp = (await rep('gp-activity')).body.partners;
    const g1 = (await pool.query('SELECT p.gp_id FROM booking.bookings b JOIN partner.growth_partners p ON p.id = b.growth_partner_id WHERE b.id = $1', [b.b1.id])).rows[0].gp_id;
    const g11 = (await pool.query('SELECT p.gp_id FROM booking.bookings b JOIN partner.growth_partners p ON p.id = b.growth_partner_id WHERE b.id = $1', [b.b11.id])).rows[0].gp_id;
    expect(gp.find((x: { gpId: string }) => x.gpId === g1)).toMatchObject({ submitted: 1, confirmed: 1, completed: 1, noShows: 0, cancelled: 0, lastMeeting: '2027-06-08' });
    expect(gp.find((x: { gpId: string }) => x.gpId === g11)).toMatchObject({ submitted: 2, confirmed: 1, completed: 0, lastMeeting: '2027-06-11' });
    expect(Object.keys(gp[0]).sort()).toEqual(['cancelled', 'completed', 'confirmed', 'gpId', 'lastMeeting', 'name', 'noShows', 'submitted']);
    const dm = (await rep('decision-makers')).body.rows;
    expect(dm).toEqual([
      { decisionMaker: 'MD', requests: 1, approved: 0, notApproved: 1, newTimeSuggested: 0 },
      { decisionMaker: 'CEO', requests: 1, approved: 1, notApproved: 0, newTimeSuggested: 0 },
      { decisionMaker: 'BDM', requests: 1, approved: 0, notApproved: 0, newTimeSuggested: 1 },
      { decisionMaker: 'NONE', requests: 9 },
    ]);
    const pur = (await rep('purposes')).body.rows;
    expect(pur.find((x: { code: string }) => x.code === 'LAND_DEAL').requests).toBe(12);
    expect(pur.reduce((a: number, x: { requests: number }) => a + x.requests, 0)).toBe(12);
    const k = (await rep('kyc-pipeline')).body;
    const cur = (await pool.query(`SELECT count(*) FILTER (WHERE status = 'PENDING_ACTIVATION')::int AS p, count(*) FILTER (WHERE status = 'ACTIVE')::int AS a, count(*) FILTER (WHERE status = 'REJECTED')::int AS r FROM partner.growth_partners`)).rows[0];
    expect(k.current).toEqual({ pendingActivation: cur.p, active: cur.a, rejected: cur.r });
    expect(k).toMatchObject({ received: 0, resubmissions: 0, activatedInRange: 0, medianDaysToActivation: null }); // registrations happened outside June 2027
  });

  it('M14–M15: turnaround median and 90th percentile (calendar hours) with the approved splits', async () => {
    const t = (await rep('turnaround')).body;
    expect(t.approval).toEqual({ bookings: 3, medianHours: 3, p90Hours: 5.4 });
    expect(t.confirmation).toEqual({ bookings: 7, medianHours: 2.5, p90Hours: 4.4 });
    expect(t.confirmationNoSpecificPerson).toEqual({ bookings: 6, medianHours: 2.5, p90Hours: 4.5 });
    expect(t.confirmationAfterLeaderApproval).toEqual({ bookings: 1, medianHours: null, p90Hours: null, notEnoughData: true });
  });

  it('M16–M17: guest meetings and outcomes — counts only, no guest identities or notes', async () => {
    const g = (await rep('guests-outcomes')).body;
    expect(g).toMatchObject({ meetings: 2, guestsPresent: 2, distinctGuests: 2 });
    expect(g.outcomes.find((x: { code: string }) => x.code === 'POSITIVE_NEXT_STEP')).toMatchObject({ meetings: 1, followUpRequired: 1 });
    expect(g.outcomes.find((x: { code: string }) => x.code === 'OTHER')).toMatchObject({ meetings: 1, followUpRequired: 0 });
    expect(g.followUpOwners.find((x: { code: string }) => x.code === 'RELATIONSHIP_MANAGER').followUps).toBe(1);
    const all = JSON.stringify(await Promise.all(['bookings', 'utilisation', 'gp-activity', 'decision-makers', 'purposes', 'kyc-pipeline', 'turnaround', 'guests-outcomes'].map(async (k) => (await rep(k)).body)));
    for (const n of guestNames) expect(all).not.toContain(n);
    expect(all).not.toMatch(/\+91\d|Private meeting note|agenda"|kyc_documents|ring road/i);
  });

  it('validation: 366-day cap, from ≤ to, filters only where supported, unknown report; read-only with a 5 s timeout', async () => {
    const bad = async (q: string) => (await A(app, s.admin).get(`/api/v1/admin/reports/bookings?${q}`)).body.error;
    expect((await bad('from=2026-01-01&to=2027-01-02')).details.fields.to).toMatch(/366/);
    expect((await A(app, s.admin).get('/api/v1/admin/reports/bookings?from=2026-01-02&to=2027-01-02')).status).toBe(200); // exactly 366 days
    expect((await bad('from=2027-06-10&to=2027-06-01')).details.fields.to).toBeDefined();
    expect((await A(app, s.admin).get('/api/v1/admin/reports/gp-activity?from=2027-06-07&to=2027-06-12&cabin=CAB-LOTUS')).body.error.details.fields.cabin).toBeDefined();
    expect((await A(app, s.admin).get('/api/v1/admin/reports/revenue?from=2027-06-07&to=2027-06-12')).status).toBe(404);
    const svc = app.get(ReportsService);
    await expect(svc.readOnly((c) => c.query('SELECT pg_sleep(1)'), 200)).rejects.toMatchObject({ code: 'REPORT_TIMEOUT' });
    await expect(svc.readOnly((c) => c.query(`UPDATE platform.system_settings SET value = value WHERE key = 'x'`))).rejects.toThrow(/read-only transaction/);
    const started = Date.now();
    for (const k of ['bookings', 'utilisation', 'gp-activity', 'decision-makers', 'purposes', 'kyc-pipeline', 'turnaround', 'guests-outcomes']) {
      expect((await A(app, s.admin).get(`/api/v1/admin/reports/${k}?from=2026-06-13&to=2027-06-13`)).status).toBe(200);
    }
    expect(Date.now() - started).toBeLessThan(8000); // all eight over a full year on the test database
  });

  it('dashboard: the V0.5 counts, needs-attention list, and today’s Actual / Reserved utilisation (same definition as M8)', async () => {
    at('08', '18:10');
    const d = (await A(app, s.admin).get('/api/v1/admin/dashboard')).body;
    const c = (await pool.query(`SELECT count(*) FILTER (WHERE status = 'UNDER_REVIEW')::int AS ur, count(*) FILTER (WHERE status IN ('AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED'))::int AS al,
        count(*) FILTER (WHERE status = 'AWAITING_CONFIRMATION')::int AS ac FROM booking.bookings`)).rows[0];
    expect(d.counts).toMatchObject({ underReview: c.ur, awaitingLeadership: c.al, awaitingConfirmation: c.ac, todaysMeetings: 3, checkedIn: 0, completedToday: 2 });
    expect(d.utilisationToday).toMatchObject({ available: 35, actualPct: 5.7, reservedPct: 8.6 });
    expect(d.needsAttention.every((x: { kind: string }) => ['REVIEW', 'CONFIRM', 'ACTIVATE', 'CHECK_IN'].includes(x.kind))).toBe(true);
    expect(Object.keys(d).sort()).toEqual(['counts', 'date', 'needsAttention', 'now', 'utilisationToday']);
  });

  it('export: each export is recorded in the audit log with format, range and filters; bad input is refused', async () => {
    const res = await A(app, s.admin).post('/api/v1/admin/reports/export-log').send({ format: 'EXCEL', from: '2027-06-07', to: '2027-06-12', cabin: 'CAB-LOTUS', decisionMaker: 'MD' });
    expect(res.status).toBe(204);
    const row = (await pool.query(`SELECT category, actor_role, entity_type, metadata FROM platform.audit_events WHERE action = 'REPORT_EXPORTED' ORDER BY occurred_at DESC, id DESC LIMIT 1`)).rows[0];
    expect(row).toMatchObject({ category: 'SECURITY', actor_role: 'ADMIN', entity_type: 'report' });
    expect(row.metadata).toMatchObject({ format: 'EXCEL', from: '2027-06-07', to: '2027-06-12', cabin: 'CAB-LOTUS', decisionMaker: 'MD' });
    const bad = async (body: Record<string, unknown>) => (await A(app, s.admin).post('/api/v1/admin/reports/export-log').send(body)).body.error;
    expect((await bad({ format: 'CSV', from: '2027-06-07', to: '2027-06-12' })).details.fields.format).toBeDefined();
    expect((await bad({ format: 'PDF', from: '2026-01-01', to: '2027-01-02' })).details.fields.to).toMatch(/366/);
    expect((await bad({ format: 'WORD', from: '2027-06-07', to: '2027-06-12', cabin: 'lotus' })).details.fields.cabin).toBeDefined();
  });

  it('permissions: Reports and Dashboard need reports.view; Reception, leaders and partners get 403', async () => {
    for (const jar of [s.RECEPTION, s.MD, s.CEO, s.BDM, b.b1.p.jar]) {
      expect((await A(app, jar).get('/api/v1/admin/dashboard')).status).toBe(403);
      expect((await A(app, jar).get('/api/v1/admin/reports/bookings?from=2027-06-07&to=2027-06-12')).status).toBe(403);
      expect((await A(app, jar).post('/api/v1/admin/reports/export-log').send({ format: 'PDF', from: '2027-06-07', to: '2027-06-12' })).status).toBe(403);
    }
    void put;
  });
});
