import { INestApplication } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { OtpDeliveryService } from '../src/auth/otp-delivery';
import { bankHoldApplies, returnDaysOverdue, returnStatus, splitByShare, stageStatus, tdsMath } from '../src/irm/irm-status';
import { activePartner } from './booking-helpers';
import { PNG } from './fixtures';
import { Jar, absorb, cookieHeader, createStaff, createTestApp, loginStaff } from './helpers';
import { testPool } from './test-db';

/**
 * IRM (Layer 3) Phase 1 — the investor portal:
 *  - accounts made at the Advance, one per PAN; a second investment by the same PAN is added to the same account;
 *  - money per investor: a whole-phase payment counts for each by share; one investor may pay in parts; no overpaying;
 *    a wrong payment is reversed (never edited) and its unpaid commission line goes with it;
 *  - investor sign-in (mobile + code to their email), one browser at a time, deny-by-default on every other route;
 *  - bank account with a fresh code and proof, verified by staff; payouts with TDS into the verified account;
 *  - each investor sees only their own money (another's is "not found").
 */
jest.setTimeout(120_000);

const uniquePdf = () => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(randomBytes(16).toString('hex')), Buffer.from('\n%%EOF\n')]);
const dayOffset = (d: number) => new Date(Date.now() + 5.5 * 3_600_000 + d * 86_400_000).toISOString().slice(0, 10);
const TODAY = dayOffset(0);
const rndPan = () => `ABC${String.fromCharCode(65 + Math.floor(Math.random() * 26))}${String.fromCharCode(65 + Math.floor(Math.random() * 26))}${String(1000 + Math.floor(Math.random() * 8999))}Z`;
const rndMobile = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;

describe('IRM Phase 1 — investor accounts, money, sign-in, bank and payouts', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  let md: Jar;
  const http = () => request(app.getHttpServer());
  const as = (jar: Jar) => ({
    get: (u: string) => http().get(u).set('Cookie', cookieHeader(jar)),
    post: (u: string, b: object = {}) => http().post(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    put: (u: string, b: object = {}) => http().put(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    upload: (u: string, fields: Record<string, string>, buf: Buffer, name: string, field = 'file') => {
      let r = http().post(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '');
      for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
      return r.attach(field, buf, name);
    },
  });
  const outbox = () => app.get(OtpDeliveryService).testOutbox;
  /** Lets a new code be asked for at once (the 60-second wait is tested with partners). */
  const pastWait = (mobile: string) => pool.query(`UPDATE identity.otp_challenges SET created_at = created_at - interval '2 minutes' WHERE mobile_e164 = $1`, [mobile]);

  async function investorLogin(mobile10: string): Promise<Jar> {
    await pastWait(`+91${mobile10}`);
    const r = await http().post('/api/v1/auth/investor/request-otp').send({ mobile: mobile10 });
    expect(r.status).toBe(200);
    const code = outbox().get(`+91${mobile10}`);
    expect(code).toBeDefined();
    const v = await http().post('/api/v1/auth/investor/verify-otp').send({ challengeId: r.body.challengeId, code });
    expect(v.status).toBe(200);
    return absorb({}, v);
  }

  /** A published project (4 phases 25/25/30/20, a year-1 return due yesterday, principal later). */
  async function project(value = 10000000) {
    const p = await as(admin).post('/api/v1/prm/admin/projects', { name: `IRM project ${randomBytes(2).toString('hex')}`, location: 'Devanahalli', projectValue: value, tenureMonths: 24, paymentTerms: 'Pay each phase on time.' });
    expect(p.status).toBe(201);
    const schedule = {
      stages: [
        { percent: 25, dueDate: dayOffset(-10), endDate: dayOffset(5) },
        { percent: 25, dueDate: dayOffset(30), endDate: dayOffset(45) },
        { percent: 30, dueDate: dayOffset(90), endDate: dayOffset(105) },
        { percent: 20, dueDate: dayOffset(180), endDate: dayOffset(195) },
      ],
      returns: [
        { yearNo: 1, dueDate: dayOffset(-1), kind: 'PERCENT', value: 12 },
        { yearNo: 2, dueDate: dayOffset(730), kind: 'PERCENT', value: 100, rowType: 'PRINCIPAL' },
      ],
    };
    expect((await as(admin).put(`/api/v1/prm/admin/projects/${p.body.id}/schedule`, schedule)).status).toBe(200);
    expect((await as(admin).post(`/api/v1/prm/admin/projects/${p.body.id}/status`, { status: 'PUBLISHED' })).status).toBe(200);
    return p.body.id as string;
  }

  /** An investment at "Partner confirmed" with accepted co-investors (set up in the database; the GPI form is tested in PRM). */
  async function investment(pid: string, amount: number, people: Array<{ name: string; share: number; pan: string; mobile: string; email: string }>) {
    const gp = await activePartner(app, pool);
    const code = (await pool.query(`SELECT prm.next_deal_code('GPI') AS c`)).rows[0].c;
    const gid = (await pool.query(
      `INSERT INTO prm.deals (deal_type, growth_partner_id, title, status, deal_code, submitted_at) VALUES ('GPI', $1, 'Investment', 'PARTNER_CONFIRMED', $2, now()) RETURNING id`,
      [gp.id, code])).rows[0].id as string;
    await pool.query('INSERT INTO prm.gpi_details (deal_id, project_id, amount) VALUES ($1, $2, $3)', [gid, pid, amount]);
    await pool.query(`INSERT INTO prm.investment_stages (deal_id, stage_no, percent, amount, due_date, end_date, committed)
                      SELECT $1, stage_no, percent, round($2 * percent / 100, 2), due_date, end_date, true FROM prm.project_stages WHERE project_id = $3`, [gid, amount, pid]);
    await pool.query(`INSERT INTO prm.investment_returns (deal_id, year_no, due_date, kind, value, amount, row_type)
                      SELECT $1, year_no, due_date, kind, value, round($2 * value / 100, 2), row_type FROM prm.project_returns WHERE project_id = $3`, [gid, amount, pid]);
    const ids: string[] = [];
    for (const [i, x] of people.entries()) {
      ids.push((await pool.query(
        `INSERT INTO prm.co_investors (deal_id, full_name, mobile_e164, share_percent, pan_number, is_adult, consent, sort_order, email, accepted_at, accepted_email)
         VALUES ($1, $2, $3, $4, $5, true, true, $6, $7, now(), $7) RETURNING id`, [gid, x.name, `+91${x.mobile}`, x.share, x.pan, i, x.email])).rows[0].id);
    }
    return { gid, gp, ids, base: `/api/v1/prm/admin/deals/${gid}` };
  }

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    admin = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
    md = await loginStaff(app, (await createStaff(pool, 'MD')).email);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('status rules (fixed dates)', () => {
    expect(splitByShare(100, [33.33, 33.33, 33.34])).toEqual([33.33, 33.33, 33.34]);
    expect(splitByShare(1000, [60, 40])).toEqual([600, 400]);
    expect(splitByShare(100.01, [50, 50])).toEqual([50.01, 50]);
    const st = (over: object) => stageStatus({ part: 1000, received: 0, dueDate: '2027-01-10', endDate: '2027-01-20', defaulted: false, today: '2027-01-05', ...over });
    expect(st({})).toBe('UPCOMING');
    expect(st({ today: '2027-01-10' })).toBe('DUE');
    expect(st({ today: '2027-01-15', received: 400 })).toBe('PART_PAID');
    expect(st({ today: '2027-01-21', received: 400 })).toBe('OVERDUE');
    expect(st({ today: '2027-01-21', defaulted: true })).toBe('DEFAULTED');
    expect(st({ today: '2027-03-01', received: 1000, defaulted: true })).toBe('PAID');
    const rt = (over: object) => returnStatus({ amount: 500, settled: 0, dueDate: '2027-06-30', today: '2027-05-01', graceDays: 7, dueSoonDays: 30, adminHold: false, bankHold: false, ...over });
    expect(rt({})).toBe('UPCOMING');
    expect(rt({ today: '2027-06-01' })).toBe('DUE_SOON');
    expect(rt({ today: '2027-06-30' })).toBe('DUE');
    expect(rt({ today: '2027-07-07' })).toBe('DUE');       // still inside the 7 grace days
    expect(rt({ today: '2027-07-08' })).toBe('OVERDUE');
    expect(rt({ today: '2027-07-08', settled: 100 })).toBe('OVERDUE');
    expect(rt({ today: '2027-07-01', settled: 100 })).toBe('PART_SETTLED');
    expect(rt({ today: '2027-07-01', bankHold: true })).toBe('ON_HOLD');
    expect(rt({ today: '2027-07-01', settled: 500, bankHold: true })).toBe('SETTLED');
    expect(returnDaysOverdue('2027-06-30', 7, '2027-07-10')).toBe(3);    // counted from the end of grace
    expect(bankHoldApplies(false, '2027-06-30', '2027-06-23', 7)).toBe(true);
    expect(bankHoldApplies(false, '2027-06-30', '2027-06-22', 7)).toBe(false);
    expect(bankHoldApplies(true, '2027-06-30', '2027-06-29', 7)).toBe(false);
    expect(tdsMath(72000, 10)).toEqual({ gross: 72000, tdsPercent: 10, tds: 7200, net: 64800 });
  });

  it('accounts at the Advance (one per PAN), money per investor, reversal, sign-in, bank, payouts and scope', async () => {
    const pid = await project();
    const kiran = { name: 'Kiran Rao', share: 60, pan: rndPan(), mobile: rndMobile(), email: `kiran.${randomBytes(3).toString('hex')}@example.com` };
    const meena = { name: 'Meena Rao', share: 40, pan: rndPan(), mobile: rndMobile(), email: `meena.${randomBytes(3).toString('hex')}@example.com` };
    const inv = await investment(pid, 1000000, [kiran, meena]);

    // Before the Advance there is no account: asking for a code gives the same answer, but no code is sent.
    const before = await http().post('/api/v1/auth/investor/request-otp').send({ mobile: kiran.mobile });
    expect(before.status).toBe(200);
    expect(outbox().get(`+91${kiran.mobile}`)).toBeUndefined();

    // The first phase (whole, 2.5 lakh) is the Advance: both investors get an account and a welcome notice.
    const adv = await as(admin).upload(`${inv.base}/stage-payments`, { stageNo: '1', amount: '250000', paidOn: TODAY, mode: 'RTGS' }, uniquePdf(), 'r.pdf', 'receipt');
    expect(adv.body).toMatchObject({ status: 'ADVANCE_DONE', paymentStatus: 'SUCCESS' });
    const accounts = (await pool.query(`SELECT i.id, i.full_name, h.id AS holding_id, h.committed_amount FROM irm.holdings h JOIN irm.investors i ON i.id = h.investor_id WHERE h.deal_id = $1 ORDER BY i.full_name`, [inv.gid])).rows;
    expect(accounts.map((a) => [a.full_name, Number(a.committed_amount)])).toEqual([['Kiran Rao', 600000], ['Meena Rao', 400000]]);
    const [kAcc, mAcc] = accounts;
    expect((await pool.query(`SELECT count(*)::int AS n FROM platform.notifications WHERE recipient_type = 'INVESTOR' AND recipient_id = $1 AND event_type = 'IRM_WELCOME' AND channel = 'IN_APP'`, [kAcc.id])).rows[0].n).toBe(1);

    // The same PAN investing again (another investment) is added to the same account; no second welcome.
    const inv2 = await investment(pid, 500000, [{ ...kiran, share: 100 }]);
    await as(admin).upload(`${inv2.base}/stage-payments`, { stageNo: '1', amount: '125000', paidOn: TODAY, mode: 'NEFT' }, uniquePdf(), 'r.pdf', 'receipt');
    expect((await pool.query('SELECT count(*)::int AS n FROM irm.investors WHERE pan_number = $1', [kiran.pan])).rows[0].n).toBe(1);
    expect((await pool.query('SELECT count(*)::int AS n FROM irm.holdings WHERE investor_id = $1', [kAcc.id])).rows[0].n).toBe(2);

    // Collections: phase 1 paid for both (2.5 lakh split 60/40); phase 2 upcoming.
    const col = (await as(admin).get(`/api/v1/irm/admin/collections?q=${encodeURIComponent(inv.ids[0] ? 'Rao' : '')}`)).body;
    const k1 = col.items.find((r: any) => r.holdingId === kAcc.holding_id && r.stageNo === 1);
    expect(k1).toMatchObject({ part: 150000, received: 150000, status: 'PAID' });
    // A05 design: investor counts under Due now / Overdue and the At risk KPI (amount + investors).
    expect(col.summary).toEqual(expect.objectContaining({ dueNowInvestors: expect.any(Number), overdueInvestors: expect.any(Number), atRisk: expect.any(Number), atRiskInvestors: expect.any(Number) }));
    expect(col.atRiskDays).toBe(30);

    // Kiran pays phase 2 in parts: 1 lakh of 1.5 lakh → Part paid; more than what is left is refused.
    const kPay = (amount: string) => as(admin).upload(`/api/v1/irm/admin/holdings/${kAcc.holding_id}/stage-payments`, { stageNo: '2', amount, paidOn: TODAY, mode: 'UPI' }, uniquePdf(), 'r.pdf', 'receipt');
    expect((await kPay('100000')).status).toBe(200);
    const over = await kPay('60000');
    expect(over.status).toBe(400);
    expect(over.body.error.details.fields.amount).toContain('50,000');
    let k = (await as(admin).get(`/api/v1/irm/admin/investors/${kAcc.id}`)).body;
    // A07 History: the payment line carries its amount and phase (not just the action code).
    expect(k.activity.find((a: any) => a.action === 'IRM_PAYMENT_RECEIVED' && a.stageNo === 2)).toMatchObject({ amount: 100000 });
    const h1 = k.holdings.find((h: any) => h.dealId === inv.gid);
    expect(h1.stages[1]).toMatchObject({ part: 150000, received: 100000, balance: 50000, status: expect.stringMatching(/UPCOMING|PART_PAID/) });
    expect(h1.stages[1].payments).toHaveLength(1);
    // That payment earned a commission line; reversing it removes the line (still unpaid) and the payment stops counting.
    const eventId = h1.stages[1].payments[0].id;
    expect((await pool.query('SELECT count(*)::int AS n FROM prm.commissions WHERE source_event_id = $1', [eventId])).rows[0].n).toBe(1);
    expect((await as(admin).post(`/api/v1/irm/admin/stage-payments/${eventId}/reverse`, {})).status).toBe(400); // reason needed
    expect((await as(md).post(`/api/v1/irm/admin/stage-payments/${eventId}/reverse`, { reason: 'x' })).status).toBe(403);
    expect((await as(admin).post(`/api/v1/irm/admin/stage-payments/${eventId}/reverse`, { reason: 'Entered on the wrong investor' })).status).toBe(200);
    expect((await as(admin).post(`/api/v1/irm/admin/stage-payments/${eventId}/reverse`, { reason: 'again' })).status).toBe(409);
    expect((await pool.query('SELECT count(*)::int AS n FROM prm.commissions WHERE source_event_id = $1', [eventId])).rows[0].n).toBe(0);
    k = (await as(admin).get(`/api/v1/irm/admin/investors/${kAcc.id}`)).body;
    expect(k.holdings.find((h: any) => h.dealId === inv.gid).stages[1]).toMatchObject({ received: 0, balance: 150000 });

    // A paid commission line blocks the reversal of the payment that earned it.
    const ev1 = (await pool.query(`SELECT id FROM prm.money_events WHERE deal_id = $1 AND stage_no = 1 AND kind = 'STAGE_PAYMENT'`, [inv.gid])).rows[0].id;
    await pool.query(`UPDATE prm.commissions SET status = 'PAID', paid_on = current_date, utr = 'UTRTEST1' WHERE source_event_id = $1`, [ev1]);
    expect((await as(admin).post(`/api/v1/irm/admin/stage-payments/${ev1}/reverse`, { reason: 'test' })).status).toBe(409);

    // Extend Meena's phase 2; "Defaulted" only for an overdue phase.
    expect((await as(admin).post(`/api/v1/irm/admin/holdings/${mAcc.holding_id}/stages/2/extend`, { newEndDate: dayOffset(60), reason: 'Asked for time' })).status).toBe(200);
    expect((await as(admin).post(`/api/v1/irm/admin/holdings/${mAcc.holding_id}/stages/2/default`, { reason: 'No reply' })).status).toBe(409);
    const m360 = (await as(admin).get(`/api/v1/irm/admin/investors/${mAcc.id}`)).body;
    expect(m360.holdings[0].stages[1]).toMatchObject({ endDate: dayOffset(60), extended: true });
    expect(m360.investor.panMasked).toMatch(/^AB.{5}.{3}$/);
    expect(JSON.stringify(m360)).not.toContain(meena.pan);

    // ---- investor sign-in and separation ----
    const kJar = await investorLogin(kiran.mobile);
    expect((await as(kJar).get('/api/v1/auth/me')).body).toMatchObject({ actorType: 'INVESTOR', id: kAcc.id, fullName: 'Kiran Rao' });
    const home = (await as(kJar).get('/api/v1/investor/home')).body;
    expect(home.projects).toBe(2);
    expect(home.totals.invested).toBe(1100000); // 6 lakh + 5 lakh
    expect(home.attention.some((a: any) => a.kind === 'BANK_MISSING')).toBe(true);
    expect((await as(kJar).get(`/api/v1/investor/projects/${inv.gid}`)).body.stages[0]).toMatchObject({ part: 150000, status: 'PAID' });
    // Another investor's investment is "not found"; staff and partner routes refuse an investor session.
    const other = await investment(pid, 100000, [{ name: 'Other', share: 100, pan: rndPan(), mobile: rndMobile(), email: 'o@example.com' }]);
    expect((await as(kJar).get(`/api/v1/investor/projects/${other.gid}`)).status).toBe(404);
    expect((await as(kJar).get('/api/v1/prm/projects')).status).toBe(403);
    expect((await as(kJar).get('/api/v1/irm/admin/collections')).status).toBe(403);
    expect((await as(kJar).get('/api/v1/bookings')).status).toBe(403);
    expect((await as(kJar).get('/api/v1/notifications')).status).toBe(200);
    expect((await as(inv.gp.jar).get('/api/v1/investor/home')).status).toBe(403);
    // Meena cannot open Kiran's receipt or payout advice.
    const mJar = await investorLogin(meena.mobile);
    const kMoney = (await as(kJar).get('/api/v1/investor/money')).body.items;
    const kPaidIn = kMoney.find((x: any) => x.type === 'PAID_IN' && x.dealId === inv2.gid);
    expect((await as(kJar).get(`/api/v1/investor/payments/${kPaidIn.id}/receipt`)).status).toBe(200);
    expect((await as(mJar).get(`/api/v1/investor/payments/${kPaidIn.id}/receipt`)).status).toBe(404);
    // One browser at a time: a new sign-in ends the old session.
    const kJar2 = await investorLogin(kiran.mobile);
    expect((await as(kJar).get('/api/v1/investor/home')).status).toBe(401);

    // ---- bank account: code + proof, then staff verify ----
    const bankBody = { holderName: 'Kiran Rao', accountNumber: '123456789012', confirmAccountNumber: '123456789012', ifsc: 'SBIN0001234', bankName: 'SBI' };
    const noCode = await as(kJar2).upload('/api/v1/investor/bank', { ...bankBody, challengeId: '00000000-0000-4000-8000-000000000000', code: '123456' }, PNG, 'cheque.png', 'proof');
    expect(noCode.status).toBe(400);
    await pastWait(`+91${kiran.mobile}`);
    const su = await as(kJar2).post('/api/v1/auth/investor/step-up');
    expect(su.status).toBe(200);
    const saved = await as(kJar2).upload('/api/v1/investor/bank', { ...bankBody, challengeId: su.body.challengeId, code: outbox().get(`+91${kiran.mobile}`)! }, PNG, 'cheque.png', 'proof');
    expect(saved.status).toBe(200);
    expect((await as(kJar2).get('/api/v1/investor/profile')).body.bank).toMatchObject({ accountMasked: 'XXXX9012', status: 'PENDING' });
    expect(JSON.stringify((await as(kJar2).get('/api/v1/investor/profile')).body)).not.toContain('123456789012');
    expect((await as(md).get('/api/v1/irm/admin/bank')).status).toBe(403);
    expect((await as(admin).get('/api/v1/irm/admin/bank')).body.items.some((x: any) => x.investorId === kAcc.id)).toBe(true);
    expect((await as(admin).get(`/api/v1/irm/admin/bank/${kAcc.id}/full`)).body.accountNumber).toBe('123456789012');
    const queued = (await as(admin).get('/api/v1/irm/admin/bank')).body.items.find((x: any) => x.investorId === kAcc.id);
    expect(queued).toMatchObject({ changed: false });
    expect(queued.nextReturn).toEqual(expect.objectContaining({ dueDate: expect.any(String), label: expect.any(String) }));
    expect((await as(admin).post(`/api/v1/irm/admin/bank/${kAcc.id}/decision`, { decision: 'VERIFY' })).body.status).toBe('VERIFIED');
    expect((await as(admin).get(`/api/v1/irm/admin/investors/${kAcc.id}`)).body.bank).toMatchObject({ status: 'VERIFIED', verifiedByName: expect.any(String) });

    // ---- payouts (after the Agreement) ----
    const kRet = (await as(admin).get(`/api/v1/irm/admin/payouts?q=Kiran`)).body.items.find((r: any) => r.holdingId === kAcc.holding_id && r.yearNo === 1);
    expect(kRet).toMatchObject({ part: 72000, rowType: 'RETURN', bankStatus: 'VERIFIED' });
    // A06: who records payouts sees where the money goes, masked; view-only staff see only the bank state.
    expect(kRet.destination).toMatchObject({ holderName: 'Kiran Rao', accountMasked: '••••9012', ifsc: 'SBIN0001234', verifiedAt: expect.any(String) });
    const kAll = (await as(admin).get('/api/v1/irm/admin/payouts?q=Kiran')).body;
    expect(JSON.stringify(kAll)).not.toContain('123456789012');
    const mdRet = (await as(md).get('/api/v1/irm/admin/payouts?q=Kiran')).body.items.find((r: any) => r.holdingId === kAcc.holding_id && r.yearNo === 1);
    expect(mdRet).toMatchObject({ bankStatus: 'VERIFIED', destination: null });
    const payUrl = `/api/v1/irm/admin/holdings/${kAcc.holding_id}/returns/${kRet.returnId}/payouts`;
    const payBody = { gross: '72000', paidOn: TODAY, mode: 'NEFT', utr: 'UTRIRM0001' };
    expect((await as(admin).post(payUrl, payBody)).status).toBe(409); // before the Agreement
    await pool.query(`UPDATE prm.deals SET status = 'AGREEMENT_DONE' WHERE id = ANY($1::uuid[])`, [[inv.gid, inv2.gid]]);
    // Meena's bank is not verified: her payout is refused.
    const mRet = (await as(admin).get(`/api/v1/irm/admin/payouts?q=Meena`)).body.items.find((r: any) => r.holdingId === mAcc.holding_id && r.yearNo === 1);
    expect(mRet).toMatchObject({ bankStatus: 'NONE', destination: null });
    expect((await as(admin).post(`/api/v1/irm/admin/holdings/${mAcc.holding_id}/returns/${mRet.returnId}/payouts`, { ...payBody, gross: '48000' })).status).toBe(409);
    expect((await as(admin).post(payUrl, { ...payBody, gross: '80000' })).status).toBe(400); // more than the part
    const paid = await as(admin).post(payUrl, payBody);
    expect(paid.status).toBe(200);
    expect(paid.body).toMatchObject({ gross: 72000, tds: 7200, net: 64800 });
    expect((await as(admin).get(`/api/v1/irm/admin/payouts?q=Kiran`)).body.items.find((r: any) => r.returnId === kRet.returnId && r.holdingId === kAcc.holding_id).status).toBe('SETTLED');
    // The partner's old "return paid" is closed once the investors have accounts.
    expect((await as(admin).post(`${inv.base}/returns/${kRet.returnId}/paid`, { paidOn: TODAY, mode: 'NEFT', reference: 'X' })).body.error.details).toMatchObject({ use: 'IRM_PAYOUTS' });
    // Payout advice: the investor's own only.
    expect((await as(kJar2).get(`/api/v1/investor/payouts/${paid.body.id}`)).body).toMatchObject({ net: 64800, bank: { accountLast4: '9012' }, utr: 'UTRIRM0001' });
    expect((await as(mJar).get(`/api/v1/investor/payouts/${paid.body.id}`)).status).toBe(404);
    expect((await as(kJar2).get('/api/v1/investor/money')).body.items.some((x: any) => x.type === 'PAID_OUT' && x.amount === 64800)).toBe(true);
    // A payout entered by mistake is reversed; the return is open again.
    expect((await as(admin).post(`/api/v1/irm/admin/payouts/${paid.body.id}/reverse`, { reason: 'Wrong UTR' })).status).toBe(200);
    expect((await as(admin).get(`/api/v1/irm/admin/payouts?q=Kiran`)).body.items.find((r: any) => r.returnId === kRet.returnId && r.holdingId === kAcc.holding_id).status).not.toBe('SETTLED');
    // On hold with a reason the investor sees; a held return cannot be paid until released.
    expect((await as(admin).post(`/api/v1/irm/admin/holdings/${kAcc.holding_id}/returns/${kRet.returnId}/hold`, { onHold: true, reason: 'Waiting for PAN check' })).status).toBe(200);
    expect((await as(admin).post(payUrl, { ...payBody, utr: 'UTRIRM0002' })).status).toBe(409);
    expect((await as(kJar2).get(`/api/v1/investor/projects/${inv.gid}`)).body.returns[0]).toMatchObject({ status: 'ON_HOLD', holdReason: 'Waiting for PAN check' });

    // ---- account actions ----
    expect((await as(md).post(`/api/v1/irm/admin/investors/${mAcc.id}/status`, { active: false, reason: 'x' })).status).toBe(403);
    expect((await as(admin).post(`/api/v1/irm/admin/investors/${mAcc.id}/status`, { active: false, reason: 'Asked to close' })).body.status).toBe('DEACTIVATED');
    expect((await as(mJar).get('/api/v1/investor/home')).status).toBe(401);
    // Contact change: the code goes to the new email; nothing changes until SGK types it in.
    const newMobile = rndMobile();
    const newEmail = `kiran.${newMobile}@example.com`; // new each run: irm-least-privilege.spec.ts runs this file again, and codes per email are limited
    const cc = await as(admin).post(`/api/v1/irm/admin/investors/${kAcc.id}/contact-change`, { mobile: newMobile, email: newEmail, reason: 'Lost phone' });
    expect(cc.status).toBe(200);
    expect(app.get(OtpDeliveryService).testDestinations.get(`+91${newMobile}`)).toBe(newEmail);
    expect((await pool.query('SELECT mobile_e164 FROM irm.investors WHERE id = $1', [kAcc.id])).rows[0].mobile_e164).toBe(`+91${kiran.mobile}`);
    expect((await as(admin).post(`/api/v1/irm/admin/investors/${kAcc.id}/contact-change/${cc.body.changeId}/confirm`, { code: outbox().get(`+91${newMobile}`) })).status).toBe(200);
    expect((await pool.query('SELECT mobile_e164, email FROM irm.investors WHERE id = $1', [kAcc.id])).rows[0]).toEqual({ mobile_e164: `+91${newMobile}`, email: newEmail });
    expect((await as(kJar2).get('/api/v1/investor/home')).status).toBe(401); // signed out everywhere

    // Read-only leaders see the lists but cannot act.
    expect((await as(md).get('/api/v1/irm/admin/investors')).status).toBe(200);
    expect((await as(md).put('/api/v1/irm/admin/settings', { graceDays: 10 })).status).toBe(403);
    expect((await as(admin).put('/api/v1/irm/admin/settings', { graceDays: 10, deskPhone: '080 1234 5678' })).body).toMatchObject({ graceDays: 10, deskPhone: '080 1234 5678' });
    await as(admin).put('/api/v1/irm/admin/settings', { graceDays: 7 });
    // A10: default site radius (50 to 5000 m) for "Set up project".
    expect((await as(admin).get('/api/v1/irm/admin/settings')).body.siteRadiusM).toBe(2000);
    for (const bad of [20, 6000, 'x']) expect((await as(admin).put('/api/v1/irm/admin/settings', { siteRadiusM: bad })).body.error.details.fields.siteRadiusM).toBe('Enter 50 to 5000');
    expect((await as(admin).put('/api/v1/irm/admin/settings', { siteRadiusM: 450 })).body.siteRadiusM).toBe(450);
    await as(admin).put('/api/v1/irm/admin/settings', { siteRadiusM: 2000 });
  });
});
