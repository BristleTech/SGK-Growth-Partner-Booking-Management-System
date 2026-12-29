import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { activePartner } from './booking-helpers';
import { Jar, cookieHeader, createStaff, createTestApp, loginStaff } from './helpers';
import { irmKit, person, realPdf, rndMobile, rndPan } from './irm-helpers';
import { testPool } from './test-db';

/**
 * IRM Phase 5 — requests, nominee claim, the Growth Partner's view, settings (PRD §8 Phase 5):
 *  - an investor asks a question, SGK answers in the thread, the investor sees no staff names;
 *  - exit and transfer requests: one open per investment, decided with an outcome, no money change;
 *  - a nominee claim (death certificate + KYC) moves the holding to the nominee and closes the old login;
 *  - the Growth Partner sees progress and phase statuses of their own GPI, never PAN, bank, email or amounts;
 *  - another investor's or partner's items are 404; the reminder schedule and material list save.
 */
jest.setTimeout(240_000);

const events = async (pool: Pool, entityId: string) =>
  (await pool.query('SELECT action FROM platform.audit_events WHERE entity_id = $1 ORDER BY occurred_at', [entityId])).rows.map((r) => r.action);

describe('IRM Phase 5 — requests, nominee claim, GP view, settings', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  const kit = irmKit(() => app, () => pool);
  const { as, http } = kit;
  let pid = '';
  let gid = '';
  let gp: { id: string; jar: Jar };
  let investorId = '';
  let holdingId = '';
  let investorJar: Jar;
  let otherJar: Jar;
  const ravi = person('Ravi Requests', 100);

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    const a = await createStaff(pool, 'ADMIN');
    admin = await loginStaff(app, a.email);
    pid = await kit.project(admin);
    await kit.setUp(admin, pid, 'Plotted development');
    const inv = await kit.investment(admin, pid, 1000000, [ravi]);
    gid = inv.gid; gp = inv.gp; investorId = inv.holdings[0].investor_id; holdingId = inv.holdings[0].id;
    investorJar = await kit.investorLogin(ravi.mobile);
    const other = person('Other Requests', 100);
    await kit.investment(admin, await kit.project(admin), 500000, [other]);
    otherJar = await kit.investorLogin(other.mobile);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('a question is answered in the thread and closed; the investor never sees staff names', async () => {
    const bad = await as(investorJar).post('/api/v1/investor/requests', { kind: 'QUESTION', subject: 'x', body: '' });
    expect(bad.status).toBe(400);
    const q = await as(investorJar).post('/api/v1/investor/requests', { kind: 'QUESTION', subject: 'When is the next return?', body: 'Please tell me the date of my next return.' });
    expect(q.status).toBe(201);
    const id = q.body.id;

    // Another investor cannot open it.
    expect((await as(otherJar).get(`/api/v1/investor/requests/${id}`)).status).toBe(404);
    expect((await as(otherJar).post(`/api/v1/investor/requests/${id}/messages`, { body: 'Hello there' })).status).toBe(404);

    const list = await as(admin).get('/api/v1/irm/admin/requests');
    expect(list.status).toBe(200);
    expect(list.body.items.some((r: any) => r.id === id)).toBe(true);

    const ans = await as(admin).post(`/api/v1/irm/admin/requests/${id}/messages`, { body: 'Your next return is due on the date shown in Returns.' });
    expect(ans.status).toBe(201);
    expect(ans.body.status).toBe('ANSWERED');

    const mine = await as(investorJar).get(`/api/v1/investor/requests/${id}`);
    expect(mine.status).toBe(200);
    expect(mine.body.status).toBe('ANSWERED');
    expect(mine.body.body).toMatch(/next return/);
    expect(mine.body.thread).toHaveLength(1);
    expect(mine.body.thread[0].name).toBe('SGK');
    expect(JSON.stringify(mine.body)).not.toMatch(/staffId|full_name|admin@|"by"\s*:\s*"[^S]/);

    // A reply reopens it; a question can only be closed, not approved.
    const re = await as(investorJar).post(`/api/v1/investor/requests/${id}/messages`, { body: 'Thank you, and the amount?' });
    expect(re.status).toBe(201);
    expect((await as(investorJar).get(`/api/v1/investor/requests/${id}`)).body.status).toBe('OPEN');
    expect((await as(admin).post(`/api/v1/irm/admin/requests/${id}/decision`, { decision: 'APPROVE', outcome: 'Done' })).status).toBe(400);
    const closed = await as(admin).post(`/api/v1/irm/admin/requests/${id}/decision`, { decision: 'CLOSE', outcome: 'Answered in the thread.' });
    expect(closed.status).toBe(200);
    expect(closed.body.status).toBe('CLOSED');
    expect((await as(investorJar).post(`/api/v1/investor/requests/${id}/messages`, { body: 'One more thing' })).status).toBe(409);
    expect(await events(pool, id)).toEqual(expect.arrayContaining(['IRM_REQUEST_RAISED', 'IRM_REQUEST_ANSWERED', 'IRM_REQUEST_CLOSED']));
  });

  it('exit and transfer: one open request per investment, decided with an outcome, no money change', async () => {
    const noDeal = await as(investorJar).post('/api/v1/investor/requests', { kind: 'EXIT', subject: 'Early exit', body: 'I would like to exit early.' });
    expect(noDeal.status).toBe(400);
    const otherDeal = await as(otherJar).post('/api/v1/investor/requests', { kind: 'EXIT', dealId: gid, subject: 'Early exit', body: 'Not my investment.' });
    expect(otherDeal.status).toBe(404);

    const before = (await pool.query('SELECT status, investor_id FROM irm.holdings WHERE id = $1', [holdingId])).rows[0];
    const exit = await as(investorJar).post('/api/v1/investor/requests', { kind: 'EXIT', dealId: gid, subject: 'Early exit', body: 'I would like to exit early for family reasons.' });
    expect(exit.status).toBe(201);
    const again = await as(investorJar).post('/api/v1/investor/requests', { kind: 'EXIT', dealId: gid, subject: 'Early exit again', body: 'Second request.' });
    expect(again.status).toBe(409);
    const transfer = await as(investorJar).post('/api/v1/investor/requests', { kind: 'TRANSFER', dealId: gid, subject: 'Transfer to my son', body: 'Please move my share to my son.' });
    expect(transfer.status).toBe(201);

    const reply = await as(admin).post(`/api/v1/irm/admin/requests/${exit.body.id}/messages`, { body: 'We are checking the exit terms.' });
    expect(reply.body.status).toBe('IN_REVIEW');
    expect((await as(admin).post(`/api/v1/irm/admin/requests/${exit.body.id}/decision`, { decision: 'CLOSE', outcome: 'x' })).status).toBe(400);
    const dec = await as(admin).post(`/api/v1/irm/admin/requests/${exit.body.id}/decision`, { decision: 'DECLINE', outcome: 'Exit is possible only after the lock-in.' });
    expect(dec.body.status).toBe('DECLINED');
    const ok = await as(admin).post(`/api/v1/irm/admin/requests/${transfer.body.id}/decision`, { decision: 'APPROVE', outcome: 'Approved; the paperwork follows by email.' });
    expect(ok.body.status).toBe('APPROVED');

    const after = (await pool.query('SELECT status, investor_id FROM irm.holdings WHERE id = $1', [holdingId])).rows[0];
    expect(after).toEqual(before);
    const mine = await as(investorJar).get('/api/v1/investor/requests');
    expect(mine.body.items.find((r: any) => r.id === exit.body.id).status).toBe('DECLINED');
    expect(mine.body.items.find((r: any) => r.id === exit.body.id).outcome).toMatch(/lock-in/);
    // The investor got a notice for the decision.
    const notice = (await pool.query(`SELECT 1 FROM platform.audit_events WHERE entity_id = $1 AND action = 'IRM_REQUEST_DECLINED' AND metadata ? 'irmNotice'`, [exit.body.id])).rowCount;
    expect(notice).toBe(1);
  });

  it('the Growth Partner sees progress and phase statuses of their own GPI, never PAN, bank, email or amounts', async () => {
    const pay = await as(gp.jar).get(`/api/v1/prm/deals/${gid}/irm/investor-payments`);
    expect(pay.status).toBe(200);
    expect(pay.body.investors[0].name).toBe(ravi.name);
    expect(pay.body.investors[0].stages.length).toBeGreaterThan(0);
    const raw = JSON.stringify(pay.body);
    expect(raw).not.toContain(ravi.pan);
    expect(raw).not.toContain(ravi.email);
    expect(raw).not.toContain(ravi.mobile);
    // No money keys at all (a "Paid" status label is fine).
    expect(raw).not.toMatch(/"[a-z]*(amount|paid|balance|ifsc|account|pan|email|mobile)[a-z]*"\s*:/i);
    // G01 summary line: site progress only.
    expect(pay.body).toHaveProperty('progress');
    if (pay.body.progress) expect(Object.keys(pay.body.progress).sort()).toEqual(['latest', 'percent', 'phaseName']);

    const prog = await as(gp.jar).get(`/api/v1/prm/deals/${gid}/irm/progress`);
    expect(prog.status).toBe(200);

    const stranger = await activePartner(app, pool);
    expect((await as(stranger.jar).get(`/api/v1/prm/deals/${gid}/irm/investor-payments`)).status).toBe(404);
    expect((await as(stranger.jar).get(`/api/v1/prm/deals/${gid}/irm/progress`)).status).toBe(404);
    expect((await as(investorJar).get(`/api/v1/prm/deals/${gid}/irm/progress`)).status).toBe(403);
  });

  it('a nominee claim moves the holding to the nominee and closes the late investor’s login', async () => {
    const detail = await as(admin).get(`/api/v1/irm/admin/investors/${investorId}`);
    expect(detail.status).toBe(200);
    expect(Array.isArray(detail.body.nominees)).toBe(true);

    const nominee = { nomineeName: 'Sita Nominee', nomineePan: rndPan(), nomineeMobile: rndMobile(), nomineeEmail: `sita.${Date.now()}@example.com` };
    const cert = await realPdf('death certificate');
    const kyc = await realPdf('kyc');
    const missing = await as(admin).upload(`/api/v1/irm/admin/investors/${investorId}/nominee-claim`, { holdingId, ...nominee }, cert, 'c.pdf', 'certificate');
    expect(missing.status).toBe(400);
    expect(missing.body.error.details.fields.kyc).toBeDefined();

    const open = await http().post(`/api/v1/irm/admin/investors/${investorId}/nominee-claim`).set('Cookie', cookieHeader(admin)).set('X-CSRF-Token', admin.sgk_csrf ?? '')
      .field('holdingId', holdingId).field('nomineeName', nominee.nomineeName).field('nomineePan', nominee.nomineePan)
      .field('nomineeMobile', nominee.nomineeMobile).field('nomineeEmail', nominee.nomineeEmail)
      .attach('certificate', cert, 'certificate.pdf').attach('kyc', kyc, 'kyc.pdf');
    expect(open.status).toBe(201);
    const id = open.body.id;
    const one = await as(admin).get(`/api/v1/irm/admin/requests/${id}`);
    expect(one.body.kind).toBe('NOMINEE_CLAIM');
    expect(one.body.files).toEqual({ certificate: true, kyc: true });
    const link = await as(admin).get(`/api/v1/irm/admin/requests/${id}/files/certificate`);
    expect(link.status).toBe(200);
    expect(link.body.url).toBeTruthy();
    expect((await as(admin).get(`/api/v1/irm/admin/requests/${id}/files/other`)).status).toBe(404);
    // The investor does not see a claim about their own death in their list.
    expect((await as(otherJar).get(`/api/v1/investor/requests/${id}`)).status).toBe(404);

    const dec = await as(admin).post(`/api/v1/irm/admin/requests/${id}/decision`, { decision: 'APPROVE', outcome: 'Certificate and KYC checked.' });
    expect(dec.status).toBe(200);
    expect(dec.body.accountCreated).toBe(true);
    const h = (await pool.query('SELECT investor_id FROM irm.holdings WHERE id = $1', [holdingId])).rows[0];
    expect(h.investor_id).toBe(dec.body.nomineeInvestorId);
    const old = (await pool.query('SELECT status FROM irm.investors WHERE id = $1', [investorId])).rows[0];
    expect(old.status).toBe('DEACTIVATED');
    expect((await as(investorJar).get('/api/v1/investor/requests')).status).toBe(401);
    const tr = (await pool.query('SELECT from_investor_id, to_investor_id, request_id FROM irm.holding_transfers WHERE holding_id = $1', [holdingId])).rows;
    expect(tr).toEqual([{ from_investor_id: investorId, to_investor_id: dec.body.nomineeInvestorId, request_id: id }]);
    expect(await events(pool, holdingId)).toContain('IRM_HOLDING_TO_NOMINEE');
    expect(await events(pool, dec.body.nomineeInvestorId)).toContain('IRM_WELCOME_SENT');

    // The nominee signs in and sees the investment.
    const nomineeJar = await kit.investorLogin(nominee.nomineeMobile);
    const projects = await as(nomineeJar).get('/api/v1/investor/projects');
    expect(projects.status).toBe(200);
    expect(JSON.stringify(projects.body)).toContain(gid);
  });

  it('the reminder schedule and material list save in settings, with limits', async () => {
    const before = (await as(admin).get('/api/v1/irm/admin/settings')).body;
    const bad = await as(admin).put('/api/v1/irm/admin/settings', { stageRemindBeforeDueDays: 0, materialList: [] });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.error.details.fields).sort()).toEqual(['materialList', 'stageRemindBeforeDueDays']);
    const ok = await as(admin).put('/api/v1/irm/admin/settings', { stageRemindBeforeDueDays: 10, overdueRepeatDays: 5, chunkKeepHours: 24, materialList: ['Cement', 'Steel', 'Cement', ' Sand '] });
    expect(ok.status).toBe(200);
    expect(ok.body.stageRemindBeforeDueDays).toBe(10);
    expect(ok.body.materialList).toEqual(['Cement', 'Steel', 'Sand']);
    expect((await as(admin).get('/api/v1/irm/admin/material-options')).body.materials).toEqual(['Cement', 'Steel', 'Sand']);
    await as(admin).put('/api/v1/irm/admin/settings', {
      stageRemindBeforeDueDays: before.stageRemindBeforeDueDays, overdueRepeatDays: before.overdueRepeatDays, chunkKeepHours: before.chunkKeepHours, materialList: before.materialList,
    });
  });
});
