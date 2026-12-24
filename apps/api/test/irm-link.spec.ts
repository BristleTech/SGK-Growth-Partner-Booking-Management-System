import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../src/audit/audit.service';
import { linkedProgress, neededAtPercent, reached, remindAtPercent } from '../src/irm/irm-pipeline';
import { suggestStage } from '../src/irm/irm-link.service';
import { IrmJobsService } from '../src/jobs/irm-jobs.service';
import { JobsService } from '../src/jobs/jobs.service';
import { Jar, createStaff, createTestApp, loginStaff } from './helpers';
import { dayOffset, irmKit, person } from './irm-helpers';
import { testPool } from './test-db';

/**
 * Work linked to payments (24 Dec 2026): development phases with target dates, the reminder of phase 3 and 4 when work
 * reaches 25% and 50%, warnings to Admin that never stop the work, and due dates Admin can move with everyone told.
 * The test project has payment phases of 25 / 25 / 30 / 20%, due on days -10, 30, 90 and 180.
 */
jest.setTimeout(240_000);

describe('payment points (pure)', () => {
  it('phase n is reminded one development phase before its money is needed', () => {
    const four = [25, 25, 25, 25];
    expect([1, 2, 3, 4].map((n) => remindAtPercent(four, n))).toEqual([null, null, 25, 50]);
    expect([1, 2, 3, 4].map((n) => neededAtPercent(four, n))).toEqual([0, 25, 50, 75]);
    expect(remindAtPercent([10, 20, 30, 40], 4)).toBe(30);
    expect(reached(24.99, 25)).toBe(false);
    expect(reached(25, 25)).toBe(true);
  });
  it('each development phase counts for the % of its payment phase, whatever its number of steps', () => {
    const done = { weight: 1, status: 'DONE' };
    const not = { weight: 1, status: 'NOT_STARTED' };
    const now = { weight: 1, status: 'IN_PROGRESS' };
    expect(linkedProgress([{ percent: 25, milestones: [done] }, { percent: 75, milestones: [not, not, not, not, not] }])).toBe(25);
    expect(linkedProgress([{ percent: 25, milestones: [done, now] }, { percent: 75, milestones: [] }])).toBeCloseTo(18.75);
  });
  it('spreads phases over payment phases in order, none empty', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((i) => suggestStage(i, 7, 4))).toEqual([1, 1, 2, 2, 3, 3, 4]);
    expect([0, 1, 2, 3].map((i) => suggestStage(i, 4, 4))).toEqual([1, 2, 3, 4]);
  });
});

describe('work linked to payments', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  let sub: Jar;
  let adminId = '';
  const kit = irmKit(() => app, () => pool);
  const { as } = kit;
  const at = (day: string) => ({ now: () => new Date(`${day}T04:00:00Z`) }); // 09:30 IST
  const jobs = (day = dayOffset(0)) => new IrmJobsService(pool, at(day), app.get(AuditService));
  let pid = '';
  let a: Awaited<ReturnType<typeof kit.investment>>;
  let b: Awaited<ReturnType<typeof kit.investment>>;
  const base = () => `/api/v1/irm/admin/projects/${pid}`;
  const link = async () => (await as(admin).get(`${base()}/payment-link`)).body;
  /** Marks every step of a development phase Done (or back to Not started). */
  const work = (stageNo: number, status: 'DONE' | 'NOT_STARTED' = 'DONE') =>
    pool.query('UPDATE irm.milestones SET status = $3 WHERE phase_id IN (SELECT id FROM irm.phases WHERE project_id = $1 AND stage_no = $2)', [pid, stageNo, status]);
  const bodies = async (type: 'INVESTOR' | 'STAFF' | 'GROWTH_PARTNER', id: string, headline?: string) => (await kit.notices(type, id, headline)).map((x) => x.rendered_body as string);

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    const s = await createStaff(pool, 'ADMIN');
    adminId = s.id;
    admin = await loginStaff(app, s.email);
    sub = await loginStaff(app, (await createStaff(pool, 'SUB_ADMIN')).email);
    pid = await kit.project(admin);
    await kit.setUp(admin, pid);
    a = await kit.investment(admin, pid, 1000000, [person('Asha Link', 60), person('Bala Link', 40)]);
    b = await kit.investment(admin, pid, 500000, [person('Chitra Link', 100)]);
  });
  afterAll(async () => { await app.close(); await pool.end(); });

  it('nothing changes until Admin links the project; then steps, target dates and % follow the payment phases', async () => {
    const before = await link();
    expect(before).toMatchObject({ linked: false, needsReview: false });
    expect(before.suggestion.phases.map((p: any) => p.stageNo)).toEqual([1, 1, 2, 2, 3, 3, 4]);
    expect(before.suggestion.stages.map((s: any) => s.targetDate)).toEqual([null, dayOffset(90), dayOffset(180), null]);
    expect(await jobs().workPayments(dayOffset(0))).toBe(0);

    const phases = Object.fromEntries(before.suggestion.phases.map((p: any) => [p.id, p.stageNo]));
    const targets = { 1: dayOffset(40), 2: dayOffset(90), 3: dayOffset(180), 4: dayOffset(300) };
    const first = before.suggestion.phases[0].id;
    expect(Object.keys((await as(admin).put(`${base()}/payment-link`, { phases, targets: { ...targets, 3: dayOffset(80), 4: '' } })).body.error.details.fields).sort()).toEqual(['targets.3', 'targets.4']);
    expect((await as(admin).put(`${base()}/payment-link`, { phases: { ...phases, [first]: 2 }, targets })).status).toBe(400); // out of order
    const lumped = Object.fromEntries(Object.keys(phases).map((k) => [k, 1]));
    expect((await as(admin).put(`${base()}/payment-link`, { phases: lumped, targets })).body.error.details.fields.phases).toMatch(/2, 3, 4/);
    expect((await as(admin).put(`${base()}/payment-link`, { phases, targets })).status).toBe(200);

    const l = await link();
    expect(l).toMatchObject({ linked: true, needsReview: false, progress: 0 });
    expect(l.stages.map((s: any) => [s.percent, s.targetDate, s.remindAt, s.neededAt])).toEqual([
      [25, dayOffset(40), null, 0], [25, dayOffset(90), null, 25], [30, dayOffset(180), 25, 50], [20, dayOffset(300), 50, 80]]);
    expect(l.stages[2].payment).toMatchObject({ dueDate: dayOffset(90), investors: 3, paidInvestors: 0, unpaid: 450000, suggestedDue: dayOffset(90), warning: null });
    // Investors see the same progress scale.
    await work(1);
    const view = (await as(admin).get(base())).body;
    expect(view.pipeline).toMatchObject({ progress: 25 });
    expect(view.pipeline.development.map((d: any) => d.progress)).toEqual([100, 0, 0, 0]);
    // A phase added later joins the last development phase.
    const added = await as(admin).post(`${base()}/phases`, { name: 'Extra' });
    expect((await pool.query('SELECT stage_no FROM irm.phases WHERE id = $1', [added.body.id])).rows[0].stage_no).toBe(4);
    await as(admin).del(`/api/v1/irm/admin/phases/${added.body.id}`);
  });

  it('phase 3 is reminded once when work reaches 25%, phase 4 at 50%, with a partner copy without the amount', async () => {
    const inv = a.holdings[0].investor_id; // Asha: 60% of phase 3 (3,00,000) = 1,80,000
    const head = 'Work is 25% done: phase 3 payment is next';
    // Just short of 25%: nothing for phase 3.
    const one = (await pool.query(`UPDATE irm.milestones SET status = 'IN_PROGRESS' WHERE id = (SELECT m.id FROM irm.milestones m JOIN irm.phases p ON p.id = m.phase_id WHERE p.project_id = $1 AND p.stage_no = 1 LIMIT 1) RETURNING id`, [pid])).rows[0].id;
    await jobs().workPayments(dayOffset(0));
    expect((await pool.query(`SELECT 1 FROM irm.reminders_sent WHERE reminder_key = 'STAGE_WORK' AND holding_id = $1`, [a.holdings[0].id])).rowCount).toBe(0);
    await pool.query(`UPDATE irm.milestones SET status = 'DONE' WHERE id = $1`, [one]);

    expect(await jobs().workPayments(dayOffset(0))).toBe(4); // 3 investors, and Admin about phase 2 still unpaid at 25%
    expect(await bodies('INVESTOR', inv, head)).toEqual([expect.stringContaining('₹1,80,000')]);
    const gp = await bodies('GROWTH_PARTNER', a.gp.id, head);
    expect(gp).toHaveLength(2); // one per investor
    expect(gp.join()).not.toContain('₹');
    // Not again, also when progress goes back and forth, and the due date did not move.
    await work(1, 'NOT_STARTED');
    await jobs(dayOffset(1)).workPayments(dayOffset(1));
    await work(1);
    expect(await jobs(dayOffset(2)).workPayments(dayOffset(2))).toBe(0);
    expect((await link()).stages[2].payment.dueDate).toBe(dayOffset(90));

    await work(2);
    await jobs(dayOffset(3)).workPayments(dayOffset(3));
    expect(await bodies('INVESTOR', inv, 'Work is 50% done: phase 4 payment is next')).toHaveLength(1);
  });

  it('an unpaid phase 3 at 50% only warns Admin; work can go on', async () => {
    const warned = await bodies('STAFF', adminId, 'Phase 3 unpaid while work goes on');
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('3 investors still owe ₹4,50,000');
    expect((await link()).stages[2].payment.warning).toBe('UNPAID');
    const next = (await pool.query(
      `SELECT m.id FROM irm.milestones m JOIN irm.phases p ON p.id = m.phase_id WHERE p.project_id = $1 AND p.stage_no = 4 ORDER BY p.sort_order, m.sort_order LIMIT 1`, [pid])).rows[0].id;
    expect((await as(admin).post(`/api/v1/irm/admin/milestones/${next}/status`, { status: 'IN_PROGRESS' })).status).toBe(200);
    await as(admin).post(`/api/v1/irm/admin/milestones/${next}/status`, { status: 'NOT_STARTED' });
  });

  it('late work: Admin (not Sub Admin) is asked once per due date whether to move it, and the date stays', async () => {
    await work(1, 'NOT_STARTED');
    await work(2, 'NOT_STARTED');
    expect(await jobs(dayOffset(59)).workPayments(dayOffset(59))).toBe(0); // 31 days before
    expect(await jobs(dayOffset(60)).workPayments(dayOffset(60))).toBe(1);
    expect(await jobs(dayOffset(61)).workPayments(dayOffset(61))).toBe(0);
    expect(await bodies('STAFF', adminId, 'Work is behind the phase 3 payment')).toHaveLength(1);
    // On hold: no messages at all.
    await pool.query(`UPDATE irm.project_settings SET status = 'ON_HOLD', status_reason = 'x' WHERE project_id = $1`, [pid]);
    expect(await jobs(dayOffset(160)).workPayments(dayOffset(160))).toBe(0);
    await pool.query(`UPDATE irm.project_settings SET status = 'ACTIVE', status_reason = NULL WHERE project_id = $1`, [pid]);
  });

  it('Admin moves one investor\'s due date before it is due; investor and Growth Partner are told', async () => {
    const h = b.holdings[0];
    const url = `/api/v1/irm/admin/holdings/${h.id}/stages/3/extend`;
    expect((await as(sub).post(url, { newDueDate: dayOffset(100), newEndDate: dayOffset(120), reason: 'x' })).status).toBe(403);
    expect((await as(admin).post(url, { newDueDate: dayOffset(200), newEndDate: dayOffset(220), reason: 'Late work' })).body.error.details.fields.newDueDate).toMatch(/Move phase 4 first/);
    expect((await as(admin).post(url, { newDueDate: dayOffset(20), newEndDate: dayOffset(220), reason: 'Late work' })).body.error.details.fields.newDueDate).toMatch(/Phase 2 is due/);
    expect((await as(admin).post(url, { newDueDate: dayOffset(100), newEndDate: dayOffset(99), reason: 'Late work' })).status).toBe(400);
    expect((await as(admin).post(url, { newDueDate: dayOffset(90), newEndDate: dayOffset(105), reason: 'Same' })).status).toBe(400);
    expect((await as(admin).post(url, { newDueDate: dayOffset(100), newEndDate: dayOffset(120), reason: 'Late work' })).status).toBe(200);
    const s = (await as(admin).get(`/api/v1/irm/admin/investors/${h.investor_id}`)).body.holdings[0].stages[2];
    expect(s).toMatchObject({ dueDate: dayOffset(100), endDate: dayOffset(120), originalDueDate: dayOffset(90), dueMoved: true, extended: true });
    expect(await bodies('INVESTOR', h.investor_id, 'Payment date moved')).toHaveLength(1);
    const gp = await bodies('GROWTH_PARTNER', b.gp.id, 'Payment date moved');
    expect(gp).toHaveLength(1);
    expect(gp[0]).toContain('Chitra Link');
    expect(gp[0]).not.toContain('Late work');
    // The partner's own payments page shows the new dates, and the date reminders follow them.
    const mine = (await as(b.gp.jar).get(`/api/v1/prm/deals/${b.gid}`)).body.investment.stages[2];
    expect(mine).toMatchObject({ dueDate: dayOffset(100), endDate: dayOffset(120) });
    await jobs(dayOffset(90)).reminders(dayOffset(90));
    expect(await bodies('INVESTOR', h.investor_id, 'Phase 3 payment is due today')).toHaveLength(0);
    expect(await bodies('INVESTOR', a.holdings[0].investor_id, 'Phase 3 payment is due today')).toHaveLength(1);
    await jobs(dayOffset(100)).reminders(dayOffset(100));
    expect(await bodies('INVESTOR', h.investor_id, 'Phase 3 payment is due today')).toHaveLength(1);
  });

  it('Admin moves phase 3 for the whole project: every unpaid investor and new investments; one partner message each', async () => {
    // Asha pays phase 3 in full, so her dates stay.
    const asha = a.holdings.find((h) => h.full_name === 'Asha Link')!;
    const paid = await as(admin).upload(`/api/v1/irm/admin/holdings/${asha.id}/stage-payments`, { stageNo: '3', amount: '180000', paidOn: dayOffset(0), mode: 'NEFT', reference: 'N3' }, Buffer.from('%PDF-1.4\nlink\n%%EOF\n'), 'r.pdf', 'receipt');
    expect(paid.status).toBe(200);
    const url = `${base()}/stages/3/dates`;
    expect((await as(sub).post(url, { newDueDate: dayOffset(120), newEndDate: dayOffset(140), reason: 'x' })).status).toBe(403);
    expect((await as(admin).post(url, { newDueDate: dayOffset(190), newEndDate: dayOffset(200), reason: 'x' })).body.error.details.fields.newDueDate).toMatch(/Move phase 4 first/);
    expect((await as(admin).post(url, { newEndDate: dayOffset(200), reason: 'x' })).body.error.details.fields.newDueDate).toBeTruthy();
    const ok = await as(admin).post(url, { newDueDate: dayOffset(120), newEndDate: dayOffset(140), reason: 'Work is late' });
    expect(ok.body).toEqual({ ok: true, investors: 2 });
    const bala = a.holdings.find((h) => h.full_name === 'Bala Link')!;
    const stage = async (h: { investor_id: string }) => (await as(admin).get(`/api/v1/irm/admin/investors/${h.investor_id}`)).body.holdings[0].stages[2];
    expect(await stage(bala)).toMatchObject({ dueDate: dayOffset(120), endDate: dayOffset(140) });
    expect(await stage(asha)).toMatchObject({ dueDate: dayOffset(90), status: 'PAID' });
    expect(await bodies('INVESTOR', asha.investor_id, 'Payment date moved')).toHaveLength(0);
    expect(await bodies('GROWTH_PARTNER', a.gp.id, 'Payment date moved')).toHaveLength(1);
    expect((await pool.query('SELECT due_date::text AS d FROM prm.project_stages WHERE project_id = $1 AND stage_no = 3', [pid])).rows[0].d).toBe(dayOffset(120));
  });

  it('the older overdue alert to the partner waits for the moved last date', async () => {
    const overdue = async () => (await pool.query(`SELECT 1 FROM platform.audit_events WHERE action = 'PRM_STAGE_OVERDUE' AND entity_id = $1 AND after_state->>'stageNo' = '3'`, [b.gid])).rowCount;
    const run = (day: string) => new JobsService(pool, at(day), app.get(AuditService)).prmReminders();
    await run(dayOffset(110)); // past the first last date (day 105), before the moved one (day 140)
    expect(await overdue()).toBe(0);
    await run(dayOffset(141));
    expect(await overdue()).toBe(1);
  });

  it('unlinking goes back to progress by steps and date reminders only', async () => {
    expect((await as(admin).put(`${base()}/payment-link`, { unlink: true })).status).toBe(200);
    expect(await link()).toMatchObject({ linked: false });
    expect((await as(admin).get(base())).body.pipeline.development).toBeNull();
  });
});
