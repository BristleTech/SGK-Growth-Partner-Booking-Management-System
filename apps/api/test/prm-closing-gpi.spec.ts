import { INestApplication } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { AuditService } from '../src/audit/audit.service';
import { Clock } from '../src/availability/clock';
import { JobsService } from '../src/jobs/jobs.service';
import { OtpDeliveryService } from '../src/auth/otp-delivery';
import { activePartner } from './booking-helpers';
import { JPEG, PNG } from './fixtures';
import { Jar, cookieHeader, createStaff, createTestApp, loginPartner, loginStaff } from './helpers';
import { testPool } from './test-db';

/**
 * GP PRM Phases 3–5 (PRM screen designs; decisions of 17 Dec 2026):
 *  - GPL: final approval → go-ahead → partner confirm → office visit (SGK office or Sub-Registrar by name) → advance →
 *    registration → agreement → close (final price, slab commission, TDS) → payout to the partner's bank (UTR).
 *  - GPI: SGK publishes a project with its own tenure, 4 typed payment stages (due / end date) and return rows;
 *    the partner invests with co-investors (shares = 100%), ticks the stages committed now; over-investment blocked;
 *    co-investor KYC; schedule editable until approval; stage payments; returns paid.
 *  - Reminder job (go-ahead day 7 / 14; overdue stage once) and the PRM reports.
 */
jest.setTimeout(90_000);

const uniquePdf = () => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(randomBytes(16).toString('hex')), Buffer.from('\n%%EOF\n')]);
const dayOffset = (d: number) => new Date(Date.now() + 5.5 * 3_600_000 + d * 86_400_000).toISOString().slice(0, 10);
const TODAY = dayOffset(0);

describe('GP PRM Phases 3–5 — closing, investments, reminders and reports', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  let md: Jar;
  let accounts: Jar;
  let jobs: JobsService;
  const http = () => request(app.getHttpServer());
  const as = (jar: Jar) => ({
    get: (u: string) => http().get(u).set('Cookie', cookieHeader(jar)),
    post: (u: string, b: object = {}) => http().post(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    patch: (u: string, b: object = {}) => http().patch(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    put: (u: string, b: object = {}) => http().put(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    del: (u: string) => http().delete(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? ''),
    upload: (u: string, fields: Record<string, string>, buf: Buffer, name: string, field = 'file') => {
      let r = http().post(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '');
      for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
      return r.attach(field, buf, name);
    },
  });

  /** A GPL taken through the review to "Awaiting final approval" (the Phase 2 steps). */
  async function gplAwaitingFinal(gp: Jar) {
    const c = await as(gp).post('/api/v1/prm/gpl', { title: 'Hoskote 2 acre plot' });
    const id = c.body.id as string;
    await as(gp).patch(`/api/v1/prm/gpl/${id}`, {
      projectStage: 'Raw land', sizeValue: 2, sizeUnit: 'ACRES', askingPrice: 26000000, govtValue: 20000000, dealKind: 'Outright sale',
      latitude: 13.07 + Math.random() / 10, longitude: 77.79, address: 'Hoskote', surveyDetails: `Sy ${randomBytes(4).toString('hex')}`,
      ownerName: 'Suresh', ownerMobile: '9845012399', ownerGender: 'MALE', ownerPanNumber: 'ABCDE1234F', ownerEmail: 'owner@example.com', ownerConsent: true,
    });
    const up = (kind: string, buf: Buffer, name: string, f: Record<string, string> = {}) => as(gp).upload(`/api/v1/prm/gpl/${id}/files`, { kind, ...f }, buf, name);
    await up('LAND_DOCUMENT', uniquePdf(), 'rtc.pdf');
    await up('OWNER_PHOTO', JPEG, 'o.jpg');
    await up('OWNER_AADHAAR', uniquePdf(), 'a.pdf', { aadhaarLast4: '1234' });
    await up('OWNER_PAN', PNG, 'p.png');
    const gps = { capturedAt: new Date().toISOString(), latitude: '13.1', longitude: '77.79', accuracyM: '5', isLive: 'true' };
    await up('SITE_PHOTO', JPEG, 's.jpg', gps);
    await up('SELFIE', JPEG, 'self.jpg', gps);
    const sent = await as(gp).post(`/api/v1/prm/gpl/${id}/submit`, { declareTrue: true, declareVisited: true });
    expect(sent.status).toBe(200);
    const base = `/api/v1/prm/admin/deals/${id}`;
    for (const item of ['PHOTO', 'AADHAAR', 'PAN']) expect((await as(admin).post(`${base}/kyc`, { item, decision: 'VERIFY' })).status).toBe(200);
    expect((await as(admin).post(`${base}/internal-decision`, { decision: 'APPROVE', comment: 'Documents in order' })).status).toBe(200);
    const items = Object.fromEntries(['TITLE_CLEAR', 'NO_ENCUMBRANCE', 'LAND_USE', 'OWNER_IDENTITY'].map((k) => [k, { verified: true }]));
    expect((await as(admin).put(`${base}/legal`, { items })).status).toBe(200);
    expect((await as(admin).post(`${base}/legal-decision`, { decision: 'FINAL_APPROVAL' })).status).toBe(200);
    return { id, code: sent.body.dealCode as string, base };
  }

  /** The code last emailed for a deal (test mode): the landowner's, or one investor's. */
  const codeFor = (dealId: string, subject: string) => app.get(OtpDeliveryService).testOutbox.get(`prm:${dealId}:${subject}`)!;
  /** Lets a code be sent again at once (the resend wait is checked in the GPL test). */
  const pastWait = (dealId: string) => pool.query(`UPDATE prm.consent_codes SET created_at = now() - interval '2 minutes' WHERE deal_id = $1`, [dealId]);

  /** SGK enters the accepted price and the landowner accepts it by code (needed before the Advance). */
  async function priceAccepted(gp: Jar, id: string, base: string, price = 25000000) {
    expect((await as(admin).post(`${base}/accepted-price`, { price })).status).toBe(200);
    expect((await as(gp).post(`/api/v1/prm/deals/${id}/landowner-code`, { email: 'owner@example.com' })).status).toBe(200);
    expect((await as(gp).post(`/api/v1/prm/deals/${id}/landowner-accept`, { code: codeFor(id, 'LANDOWNER') })).status).toBe(200);
  }

  const SCHEDULE = () => ({
    stages: [
      { percent: 25, dueDate: dayOffset(-10), endDate: dayOffset(-5) },
      { percent: 25, dueDate: dayOffset(30), endDate: dayOffset(45) },
      { percent: 30, dueDate: dayOffset(90), endDate: dayOffset(105) },
      { percent: 20, dueDate: dayOffset(180), endDate: dayOffset(195) },
    ],
    returns: [
      { yearNo: 1, dueDate: dayOffset(-1), kind: 'PERCENT', value: 12, note: 'Year 1 return' },
      { yearNo: 2, dueDate: dayOffset(730), kind: 'AMOUNT', value: 500000 },
    ],
  });

  /**
   * Publishes the land of a GPL deal as an investment project (the given payment phases) and puts one investor on it at
   * the given status. The investor is set up in the database: the GPI form itself is covered by the GPI test.
   */
  async function landProject(gplId: string, value: number, percents: number[], investorStatus = 'PARTNER_CONFIRMED') {
    const p = await as(admin).post('/api/v1/prm/admin/projects', {
      name: `Land project ${randomBytes(2).toString('hex')}`, location: 'Hoskote', projectValue: value, tenureMonths: 24, paymentTerms: 'Pay each phase on time.', sourceDealId: gplId,
    });
    expect(p.status).toBe(201);
    const pid = p.body.id as string;
    const stages = percents.map((percent, i) => ({ percent, dueDate: dayOffset(i * 30), endDate: dayOffset(i * 30 + 10) }));
    expect((await as(admin).put(`/api/v1/prm/admin/projects/${pid}/schedule`, { stages, returns: SCHEDULE().returns })).status).toBe(200);
    expect((await as(admin).post(`/api/v1/prm/admin/projects/${pid}/status`, { status: 'PUBLISHED' })).status).toBe(200);
    const investor = await activePartner(app, pool);
    const code = (await pool.query(`SELECT prm.next_deal_code('GPI') AS c`)).rows[0].c;
    const gid = (await pool.query(
      `INSERT INTO prm.deals (deal_type, growth_partner_id, title, status, deal_code, submitted_at) VALUES ('GPI', $1, 'Investment', $2, $3, now()) RETURNING id`,
      [investor.id, investorStatus, code])).rows[0].id as string;
    await pool.query('INSERT INTO prm.gpi_details (deal_id, project_id, amount) VALUES ($1, $2, $3)', [gid, pid, value]);
    await pool.query(`INSERT INTO prm.investment_stages (deal_id, stage_no, percent, amount, due_date, end_date, committed)
                      SELECT $1, stage_no, percent, round($2 * percent / 100, 2), due_date, end_date, true FROM prm.project_stages WHERE project_id = $3`, [gid, value, pid]);
    return { pid, gid, gpiBase: `/api/v1/prm/admin/deals/${gid}`, investor };
  }
  const phasePaid = (gpiBase: string, stageNo: number, amount: number) =>
    as(admin).upload(`${gpiBase}/stage-payments`, { stageNo: String(stageNo), amount: String(amount), paidOn: TODAY, mode: 'RTGS' }, uniquePdf(), 'r.pdf', 'receipt');

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    const a = await createStaff(pool, 'ADMIN');
    admin = await loginStaff(app, a.email);
    md = await loginStaff(app, (await createStaff(pool, 'MD')).email);
    accounts = await loginStaff(app, (await createStaff(pool, 'ACCOUNTS')).email); // no PRM actions ticked
    const clock: Clock = { now: () => new Date() } as Clock;
    jobs = new JobsService(pool, clock, app.get(AuditService));
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('GPL: go-ahead → confirm → visit → advance → registration → agreement → close with slab + TDS → payout', async () => {
    const gpInfo = await activePartner(app, pool);
    const gp = gpInfo.jar;
    const { id, base } = await gplAwaitingFinal(gp);

    let staff = (await as(admin).get(base)).body;
    expect(staff.readiness).toEqual({ internalApproved: true, kycVerified: true, legalComplete: true, noDuplicate: true });
    expect(staff.closing.finalDecision).toBe(true);
    // MD sees it, cannot act.
    expect((await as(md).get(base)).body.closing.finalDecision).toBe(false);
    expect((await as(md).post(`${base}/final-decision`, { decision: 'APPROVE', comment: 'ok' })).status).toBe(403);
    expect((await as(admin).post(`${base}/final-decision`, { decision: 'APPROVE' })).status).toBe(400); // message required
    const go = await as(admin).post(`${base}/final-decision`, { decision: 'APPROVE', comment: 'Approved. Please confirm to continue.' });
    expect(go.body.status).toBe('GO_AHEAD_SENT');

    let mine = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body;
    expect(mine).toMatchObject({ status: 'GO_AHEAD_SENT', group: 'ACTION_NEEDED', canConfirm: true, goAhead: { message: 'Approved. Please confirm to continue.' } });
    const note = await pool.query(`SELECT channel, status FROM platform.notifications WHERE prm_deal_id = $1 AND recipient_type = 'GROWTH_PARTNER' ORDER BY channel`, [id]);
    expect(note.rows.map((r) => r.channel)).toEqual(expect.arrayContaining(['EMAIL', 'IN_APP']));
    // Another partner cannot confirm it.
    const other = (await activePartner(app, pool)).jar;
    expect((await as(other).post(`/api/v1/prm/deals/${id}/confirm`)).status).toBe(404);
    expect((await as(gp).post(`/api/v1/prm/deals/${id}/confirm`)).body.status).toBe('PARTNER_CONFIRMED');
    expect((await as(gp).post(`/api/v1/prm/deals/${id}/confirm`)).status).toBe(409);

    // Office visit: SGK office (with address) or Sub-Registrar office (name only).
    const office = await as(admin).post('/api/v1/prm/settings/offices', { name: `SGK Office ${randomBytes(3).toString('hex')}`, address: '12 MG Road, Bengaluru' });
    expect(office.status).toBe(201);
    // Visits are in office hours (India time): 11:00 AM two days from now.
    const istAt = (days: number, hhmm: string) => `${new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10)}T${hhmm}:00+05:30`;
    const visitAt = istAt(2, '11:00');
    expect((await as(admin).post(`${base}/appointments`, { purpose: 'ADVANCE', placeType: 'SUB_REGISTRAR', visitAt })).status).toBe(400);
    const sr = await as(admin).post(`${base}/appointments`, { purpose: 'REGISTRATION', placeType: 'SUB_REGISTRAR', subRegistrarName: 'Hoskote SRO', visitAt });
    expect(sr.status).toBe(201);
    const ap = await as(admin).post(`${base}/appointments`, { purpose: 'ADVANCE', placeType: 'SGK_OFFICE', officeId: office.body.id, visitAt, contactName: 'Anil' });
    expect(ap.status).toBe(201);
    // Date and time checks (bug sheet: "check the date slot logic"): not in the past, office hours only, one open visit per
    // step, and no two visits at one SGK office less than 30 minutes apart.
    const bad = async (b: Record<string, unknown>, field: string) => {
      const r = await as(admin).post(`${base}/appointments`, { placeType: 'SGK_OFFICE', officeId: office.body.id, ...b });
      expect(r.status).toBe(400);
      expect(r.body.error.details.fields[field]).toBeTruthy();
    };
    await bad({ purpose: 'OTHER', visitAt: new Date(Date.now() - 3_600_000).toISOString() }, 'visitAt');
    await bad({ purpose: 'OTHER', visitAt: istAt(2, '00:30') }, 'visitAt');
    await bad({ purpose: 'OTHER', visitAt: istAt(2, '18:45') }, 'visitAt');
    await bad({ purpose: 'ADVANCE', visitAt: istAt(3, '11:00') }, 'purpose');
    await bad({ purpose: 'OTHER', visitAt: istAt(2, '11:20') }, 'visitAt');
    expect((await as(admin).post(`${base}/appointments/${sr.body.id}/cancel`)).status).toBe(200);
    mine = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body;
    expect(mine.nextVisit).toMatchObject({ placeType: 'SGK_OFFICE', address: '12 MG Road, Bengaluru' });
    expect(mine.appointments.find((a: { id: string }) => a.id === sr.body.id)).toMatchObject({ cancelled: true, subRegistrarName: 'Hoskote SRO', address: null });

    // Accepted price: SGK enters the price agreed in person; the landowner accepts it by email code; only then the Advance.
    expect((await as(admin).post(`${base}/advance`, { amount: 500000, paidOn: TODAY, mode: 'NEFT' })).status).toBe(409); // no accepted price
    expect((await as(md).post(`${base}/accepted-price`, { price: 25000000 })).status).toBe(403);
    expect((await as(admin).post(`${base}/accepted-price`, { price: 0 })).status).toBe(400);
    expect((await as(gp).post(`/api/v1/prm/deals/${id}/landowner-code`, { email: 'owner@example.com' })).status).toBe(409); // no price yet
    expect((await as(admin).post(`${base}/accepted-price`, { price: 24000000, note: 'After the site meeting' })).status).toBe(200);
    expect((await as(gp).get(`/api/v1/prm/deals/${id}`)).body.price).toMatchObject({ asking: 26000000, accepted: 24000000, landownerAcceptedAt: null, open: true });
    // (The owner's email is now required when the deal is sent, so a deal without one cannot reach this step.)
    expect((await as(gp).post(`/api/v1/prm/deals/${id}/landowner-code`, { email: 'not an email' })).status).toBe(400);
    expect((await as(other).post(`/api/v1/prm/deals/${id}/landowner-code`, { email: 'owner@example.com' })).status).toBe(404);
    const sentCode = await as(gp).post(`/api/v1/prm/deals/${id}/landowner-code`, { email: 'Owner@Example.com' });
    expect(sentCode.status).toBe(200);
    expect(sentCode.body.sentTo).toBe('o•••@example.com');
    expect(app.get(OtpDeliveryService).testDestinations.get(`prm:${id}:LANDOWNER`)).toBe('owner@example.com');
    expect((await as(gp).post(`/api/v1/prm/deals/${id}/landowner-code`, {})).status).toBe(429); // wait before a new code
    const first = codeFor(id, 'LANDOWNER');
    const wrong = first === '000000' ? '111111' : '000000';
    expect((await as(gp).post(`/api/v1/prm/deals/${id}/landowner-accept`, { code: wrong })).status).toBe(401);
    // A new price after the code was sent: the old code no longer works.
    expect((await as(admin).post(`${base}/accepted-price`, { price: 25000000 })).status).toBe(200);
    expect((await as(gp).post(`/api/v1/prm/deals/${id}/landowner-accept`, { code: first })).status).toBe(401);
    await pastWait(id);
    expect((await as(gp).post(`/api/v1/prm/deals/${id}/landowner-code`, {})).status).toBe(200); // the saved email
    expect((await as(admin).post(`${base}/advance`, { amount: 500000, paidOn: TODAY, mode: 'NEFT' })).status).toBe(409); // not accepted yet
    const ok = await as(gp).post(`/api/v1/prm/deals/${id}/landowner-accept`, { code: codeFor(id, 'LANDOWNER') });
    expect(ok.status).toBe(200);
    expect(ok.body.acceptedPrice).toBe(25000000);
    expect((await as(gp).post(`/api/v1/prm/deals/${id}/landowner-accept`, { code: codeFor(id, 'LANDOWNER') })).status).toBe(409); // already accepted
    staff = (await as(admin).get(base)).body;
    expect(staff.price).toMatchObject({ accepted: 25000000, landownerAcceptedAt: expect.any(String) });
    expect(staff.owner.email).toBe('owner@example.com');
    expect(staff.commission.amount).toBe(750000); // commission preview on the accepted price (≤ 3 Cr: 3%)
    const told = await pool.query(`SELECT 1 FROM platform.notifications WHERE prm_deal_id = $1 AND recipient_type = 'STAFF' AND rendered_title LIKE '%Landowner accepted the price%'`, [id]);
    expect(told.rowCount).toBeGreaterThan(0);

    // Advance (receipt optional), registration (number + document), agreement (signed copy).
    expect((await as(admin).post(`${base}/advance`, { amount: 500000, paidOn: dayOffset(1), mode: 'NEFT' })).status).toBe(400); // future date
    const noProof = await as(admin).post(`${base}/advance`, { amount: 500000, paidOn: TODAY, mode: 'NEFT' }); // the receipt is required
    expect(noProof.status).toBe(400);
    expect(noProof.body.error.details.fields.receipt).toBeDefined();
    const adv = await as(admin).upload(`${base}/advance`, { amount: '500000', paidOn: TODAY, mode: 'NEFT', reference: 'N123' }, uniquePdf(), 'receipt.pdf', 'receipt');
    expect(adv.status).toBe(200);
    expect(adv.body.status).toBe('ADVANCE_DONE');
    // Whoever publishes projects is told the land can now be published for investment.
    const ready = await pool.query(`SELECT 1 FROM platform.notifications WHERE prm_deal_id = $1 AND recipient_type = 'STAFF' AND rendered_title LIKE '%Ready to publish as an investment project%'`, [id]);
    expect(ready.rowCount).toBeGreaterThan(0);
    expect((await as(admin).post(`${base}/accepted-price`, { price: 1 })).status).toBe(409); // fixed after the Advance
    expect((await as(admin).upload(`${base}/milestones`, { step: 'AGREEMENT', doneOn: TODAY }, uniquePdf(), 'agr.pdf')).status).toBe(409); // registration first
    expect((await as(admin).post(`${base}/milestones`, { step: 'REGISTRATION', doneOn: TODAY, reference: 'HSK-1-2026' })).status).toBe(400); // file required
    expect((await as(admin).upload(`${base}/milestones`, { step: 'REGISTRATION', doneOn: TODAY, reference: 'HSK-1-2026' }, uniquePdf(), 'reg.pdf')).body.status).toBe('REGISTRATION_DONE');
    expect((await as(admin).upload(`${base}/milestones`, { step: 'AGREEMENT', doneOn: TODAY }, uniquePdf(), 'agr.pdf')).body.status).toBe('AGREEMENT_DONE');

    // Close: final price 2.5 Cr → 3% slab, TDS 5%.
    expect((await as(accounts).post(`${base}/close`, { finalAmount: 25000000, accountEntryRef: 'JV-1' })).status).toBe(403);
    const closed = await as(admin).post(`${base}/close`, { finalAmount: 25000000, accountEntryRef: 'JV-2026-001' });
    expect(closed.status).toBe(200);
    // Commission follows the money (19 Dec 2026): nothing is due at Close. It is earned as investors pay for the land.
    expect(closed.body).toMatchObject({ status: 'CLOSED', commission: { base: 25000000, ratePercent: 3, gross: 750000, net: 712500 } });
    staff = (await as(admin).get(base)).body;
    expect(staff.commissionLines).toMatchObject({ lines: [], totals: { due: 0, paid: 0 }, progress: { kind: 'LAND', total: 25000000, received: 0 } });
    expect((await as(gp).get('/api/v1/prm/me')).body.commission).toMatchObject({ due: 0 });
    const notice = await pool.query(`SELECT metadata->>'notice' AS n FROM platform.audit_events WHERE entity_id = $1 AND action = 'PRM_DEAL_CLOSED'`, [id]);
    expect(notice.rows[0].n).toContain('3% of each payment investors make');
    expect((await as(admin).post(`${base}/payout`, { paidOn: TODAY, utr: 'UTR12345678' })).body.error.details.fields.lineId).toBe('No commission is due on this deal');

    // The account number is masked for the partner and for staff without payout.
    expect((await as(gp).put('/api/v1/prm/me/bank', { holderName: 'Test', accountNumber: '12', ifsc: 'bad' })).status).toBe(400);
    expect((await as(gp).put('/api/v1/prm/me/bank', { holderName: 'Test Partner', accountNumber: '123456789012', ifsc: 'sbin0001234', bankName: 'SBI' })).status).toBe(200);
    expect((await as(gp).get('/api/v1/prm/me/bank')).body).toMatchObject({ accountMasked: 'XXXX9012', ifsc: 'SBIN0001234' });
    expect((await as(md).get(base)).body.bank.account).toBe('XXXX9012');
    expect((await as(admin).get(base)).body.bank.account).toBe('123456789012');
    expect(JSON.stringify((await as(gp).get('/api/v1/prm/payments')).body)).not.toContain('123456789012');
    const actions = (await pool.query(`SELECT action FROM platform.audit_events WHERE entity_id = $1 ORDER BY id`, [id])).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining([
      'PRM_GO_AHEAD_SENT', 'PRM_PARTNER_CONFIRMED', 'PRM_APPOINTMENT_BOOKED', 'PRM_APPOINTMENT_CANCELLED', 'PRM_ADVANCE_RECORDED',
      'PRM_REGISTRATION_RECORDED', 'PRM_AGREEMENT_RECORDED', 'PRM_DEAL_CLOSED',
    ]));
  });

  it('commission follows the money: GPL, GPI and landowner are paid per phase received; land part capped at the land price', async () => {
    // Land 1 Cr (GPL 3%), project 1.2 Cr in 4 phases of 30 lakh (GPI 1.5% on 1.2 Cr), TDS 5%.
    const gplGp = await activePartner(app, pool);
    const { id, base } = await gplAwaitingFinal(gplGp.jar);
    await as(admin).post(`${base}/final-decision`, { decision: 'APPROVE', comment: 'Go ahead' });
    await as(gplGp.jar).post(`/api/v1/prm/deals/${id}/confirm`);
    await priceAccepted(gplGp.jar, id, base, 10000000);
    expect((await as(admin).upload(`${base}/advance`, { amount: '500000', paidOn: TODAY, mode: 'NEFT' }, uniquePdf(), 'receipt.pdf', 'receipt')).body.status).toBe('ADVANCE_DONE');
    // The investor's first phase is received during the review (before the go-ahead): it earns nothing yet.
    const { pid, gid, gpiBase, investor } = await landProject(id, 12000000, [25, 25, 25, 25], 'GO_AHEAD_SENT');
    expect((await phasePaid(gpiBase, 1, 3000000)).body).toMatchObject({ status: 'GO_AHEAD_SENT', paymentStatus: 'SUCCESS' });
    expect((await as(admin).get(gpiBase)).body.commissionLines.lines).toEqual([]);
    // On Confirm, an investment that already paid its first phase goes straight to "Advance done" and earns for it.
    expect((await as(investor.jar).post(`/api/v1/prm/deals/${gid}/confirm`)).body.status).toBe('ADVANCE_DONE');
    expect((await phasePaid(gpiBase, 2, 3000000)).body.status).toBe('ADVANCE_DONE');
    let gpi = (await as(admin).get(gpiBase)).body.commissionLines;
    expect(gpi.lines.map((l: { stageNo: number; base: number; ratePercent: number; gross: number; tds: number; net: number; status: string }) =>
      [l.stageNo, l.base, l.ratePercent, l.gross, l.tds, l.net, l.status])).toEqual([[1, 3000000, 1.5, 45000, 2250, 42750, 'DUE'], [2, 3000000, 1.5, 45000, 2250, 42750, 'DUE']]);
    expect(gpi.progress).toMatchObject({ kind: 'INVESTMENT', total: 12000000, received: 6000000 });
    // SGK pays only the Advance: from then on investor money pays for the land, so the land deal earns at once (3% on the
    // accepted price of 1 Cr), before it is closed. The landowner gets the rest, after SGK takes back its 5 lakh Advance.
    let land = (await as(admin).get(base)).body;
    expect(land.status).toBe('ADVANCE_DONE');
    expect(land.commissionLines.lines.map((l: { stageNo: number; base: number; gross: number; net: number; fromDealCode: string }) => [l.stageNo, l.base, l.gross, l.net, l.fromDealCode]))
      .toEqual([[1, 3000000, 90000, 85500, expect.stringMatching(/^GPI-/)], [2, 3000000, 90000, 85500, expect.stringMatching(/^GPI-/)]]);
    expect(land.commissionLines.landowner.map((l: { landPart: number; gplCommission: number; gpiCommission: number; advanceRecovered: number; amount: number; status: string }) =>
      [l.landPart, l.gplCommission, l.gpiCommission, l.advanceRecovered, l.amount, l.status]))
      .toEqual([[3000000, 90000, 45000, 500000, 2365000, 'DUE'], [3000000, 90000, 45000, 0, 2865000, 'DUE']]);
    expect(land.closing).toMatchObject({ payout: true, landownerPayout: true });
    expect((await as(gplGp.jar).get('/api/v1/prm/me')).body.commission).toMatchObject({ due: 171000 });
    expect((await as(gplGp.jar).get(`/api/v1/prm/deals/${id}`)).body.commissionLines.landowner).toBeUndefined(); // staff only

    // Registration, agreement and close: the final price (1 Cr) takes over from the accepted price; no lines are added twice.
    await as(admin).upload(`${base}/milestones`, { step: 'REGISTRATION', doneOn: TODAY, reference: 'R-9' }, uniquePdf(), 'reg.pdf');
    await as(admin).upload(`${base}/milestones`, { step: 'AGREEMENT', doneOn: TODAY }, uniquePdf(), 'agr.pdf');
    expect((await as(admin).post(`${base}/close`, { finalAmount: 10000000, accountEntryRef: 'JV-LAND-1' })).body.status).toBe('CLOSED');
    expect((await as(admin).get(base)).body.commissionLines.lines).toHaveLength(2);

    // Phases 3 and 4: the land part stops at the land price (30 + 30 + 30 + 10 lakh); the last 20 lakh is not land money.
    await phasePaid(gpiBase, 3, 3000000);
    await phasePaid(gpiBase, 4, 3000000);
    land = (await as(admin).get(base)).body;
    expect(land.commissionLines.lines.map((l: { base: number }) => l.base)).toEqual([3000000, 3000000, 3000000, 1000000]);
    expect(land.commissionLines.progress).toMatchObject({ total: 10000000, received: 10000000 });
    expect(land.commissionLines.landowner[3]).toMatchObject({ received: 3000000, landPart: 1000000, gplCommission: 30000, gpiCommission: 15000, amount: 955000 });
    gpi = (await as(admin).get(gpiBase)).body.commissionLines;
    expect(gpi.lines).toHaveLength(4);
    expect(gpi.totals).toMatchObject({ net: 171000, due: 171000, paid: 0 });
    expect((await as(admin).get(`/api/v1/prm/admin/projects/${pid}`)).body.money).toEqual({
      received: 12000000, gpiCommission: 180000, gplCommission: 300000, landownerDue: 9050000, landownerPaid: 0,
    });

    // Payouts: one line at a time (which line, when several are due); the deal is "Commission paid" after the last one.
    await as(gplGp.jar).put('/api/v1/prm/me/bank', { holderName: 'Land Partner', accountNumber: '222233334444', ifsc: 'SBIN0001234', bankName: 'SBI' });
    expect((await as(admin).post(`${base}/payout`, { paidOn: TODAY, utr: 'UTRLAND0001' })).body.error.details.fields.lineId).toBe('Choose which commission line you paid');
    const lines = land.commissionLines.lines as Array<{ id: string }>;
    for (const [i, l] of lines.entries()) {
      const r = await as(admin).post(`${base}/payout`, { lineId: l.id, paidOn: TODAY, utr: `UTRLAND000${i}`, mode: 'NEFT' });
      expect(r.body.status).toBe(i < lines.length - 1 ? 'CLOSED' : 'COMMISSION_PAID');
    }
    expect((await as(admin).post(`${base}/payout`, { lineId: lines[0].id, paidOn: TODAY, utr: 'UTRLAND0009' })).status).toBe(400); // already paid
    const pay = (await as(gplGp.jar).get('/api/v1/prm/payments')).body.commissions;
    expect(pay).toHaveLength(4);
    expect(pay.every((c: { status: string; accountLast4: string }) => c.status === 'PAID' && c.accountLast4 === '4444')).toBe(true);

    // Landowner payout: one received phase at a time, with its UTR; recorded once.
    const lo = land.commissionLines.landowner[0].id as string;
    expect((await as(md).post(`${base}/landowner-payout`, { payoutId: lo, paidOn: TODAY, utr: 'UTROWNER01' })).status).toBe(403);
    expect((await as(admin).post(`${base}/landowner-payout`, { payoutId: lo, paidOn: TODAY, utr: 'UTROWNER01', mode: 'RTGS' })).status).toBe(200);
    expect((await as(admin).post(`${base}/landowner-payout`, { payoutId: lo, paidOn: TODAY, utr: 'UTROWNER02' })).status).toBe(400);
    expect((await as(admin).get(`/api/v1/prm/admin/projects/${pid}`)).body.money).toMatchObject({ landownerDue: 6685000, landownerPaid: 2365000 });
    const ev = await pool.query(`SELECT amount FROM prm.money_events WHERE deal_id = $1 AND kind = 'LANDOWNER_PAYOUT'`, [id]);
    expect(Number(ev.rows[0].amount)).toBe(2365000);
  });

  it('a project can have more than 4 payment phases (Admin adds them); they still total 100%', async () => {
    const p = await as(admin).post('/api/v1/prm/admin/projects', { name: `Six phase ${randomBytes(2).toString('hex')}`, location: 'Anekal', projectValue: 6000000, tenureMonths: 24, paymentTerms: 'Terms' });
    const url = `/api/v1/prm/admin/projects/${p.body.id}/schedule`;
    const six = (pct: number[]) => ({ stages: pct.map((percent, i) => ({ percent, dueDate: dayOffset(i * 30), endDate: dayOffset(i * 30 + 5) })), returns: SCHEDULE().returns });
    expect((await as(admin).put(url, six([20, 20, 20, 20, 10, 5]))).body.error.details.fields.stages).toBe('The payment phases must total 100%');
    expect((await as(admin).put(url, six(Array(21).fill(5)))).status).toBe(400);
    const ok = await as(admin).put(url, six([20, 20, 20, 20, 10, 10]));
    expect(ok.status).toBe(200);
    expect(ok.body.stages.map((x: { stageNo: number }) => x.stageNo)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('GPI: project with typed stages and returns → invest with co-investors → KYC → approve → stage payments → returns → close', async () => {
    // Project: nothing fixed in code; stages must total 100% with end ≥ due.
    const p = await as(admin).post('/api/v1/prm/admin/projects', {
      name: `Sarjapur villas ${randomBytes(2).toString('hex')}`, location: 'Sarjapur Road', projectValue: 10000000, tenureMonths: 36,
      paymentTerms: 'Pay each stage between its due date and end date. Returns as per schedule.',
    });
    expect(p.status).toBe(201);
    const pid = p.body.id as string;
    const bad = SCHEDULE();
    bad.stages[3].percent = 10;
    bad.stages[1].endDate = dayOffset(1);
    const badRes = await as(admin).put(`/api/v1/prm/admin/projects/${pid}/schedule`, bad);
    expect(badRes.status).toBe(400);
    expect(badRes.body.error.details.fields).toMatchObject({ stages: 'The payment phases must total 100%', 'stages.2.endDate': expect.any(String) });
    expect((await as(admin).post(`/api/v1/prm/admin/projects/${pid}/status`, { status: 'PUBLISHED' })).status).toBe(400); // no schedule yet
    expect((await as(admin).put(`/api/v1/prm/admin/projects/${pid}/schedule`, SCHEDULE())).status).toBe(200);
    expect((await as(md).post(`/api/v1/prm/admin/projects/${pid}/status`, { status: 'PUBLISHED' })).status).toBe(403);
    expect((await as(admin).post(`/api/v1/prm/admin/projects/${pid}/status`, { status: 'PUBLISHED' })).status).toBe(200);

    const gp = (await activePartner(app, pool)).jar;
    const list = (await as(gp).get('/api/v1/prm/projects')).body.items;
    expect(list.find((x: { id: string }) => x.id === pid)).toMatchObject({ open: 10000000, tenureMonths: 36, roi: 'Year 1 12% · Year 2 ₹5,00,000' });
    const detail = (await as(gp).get(`/api/v1/prm/projects/${pid}`)).body;
    expect(detail.stages.map((s: { percent: number }) => s.percent)).toEqual([25, 25, 30, 20]);
    expect(detail.paymentTerms).toContain('due date');

    const id = (await as(gp).post('/api/v1/prm/gpi', { projectId: pid })).body.id as string;
    const stranger = (await activePartner(app, pool)).jar;
    const gp2nd = () => stranger;
    expect((await as(gp).patch(`/api/v1/prm/gpi/${id}`, { amount: 20000000 })).status).toBe(400); // more than the project
    expect((await as(gp).patch(`/api/v1/prm/gpi/${id}`, { amount: 6000000, committedStages: [1, 2] })).status).toBe(200);
    const shares = await as(gp).put(`/api/v1/prm/gpi/${id}/co-investors`, { items: [
      { fullName: 'Kiran Rao', sharePercent: 60, mobile: '9845011111', panNumber: 'abcde1111f', isAdult: true, consent: true },
      { fullName: 'Meena Rao', sharePercent: 30, panNumber: 'ABCDE2222F', isAdult: true, consent: true },
    ] });
    expect(shares.status).toBe(200);
    let miss = await as(gp).post(`/api/v1/prm/gpi/${id}/submit`, { acceptTerms: true, declareTrue: true });
    expect(miss.status).toBe(400);
    expect(miss.body.error.details.fields.coInvestors).toContain('100%');
    const ids = (await as(gp).put(`/api/v1/prm/gpi/${id}/co-investors`, { items: [
      { id: shares.body.ids[0], fullName: 'Kiran Rao', sharePercent: 60, mobile: '9845011111', panNumber: 'ABCDE1111F', isAdult: true, consent: true, email: 'kiran@example.com', nomineeName: 'Lata Rao', nomineeRelation: 'Mother', nomineeMobile: '9845033344' },
      { id: shares.body.ids[1], fullName: 'Meena Rao', sharePercent: 40, panNumber: 'ABCDE2222F', isAdult: true, consent: true },
    ] })).body.ids as string[];
    expect(ids).toEqual(shares.body.ids);
    for (const co of ids) {
      const up = (kind: string, buf: Buffer, n: string, f: Record<string, string> = {}) => as(gp).upload(`/api/v1/prm/gpi/${id}/files`, { kind, coInvestorId: co, ...f }, buf, n);
      expect((await up('CO_INVESTOR_PHOTO', JPEG, 'p.jpg')).status).toBe(201);
      expect((await up('CO_INVESTOR_AADHAAR', uniquePdf(), 'a.pdf', { aadhaarLast4: '5555' })).status).toBe(201);
      expect((await up('CO_INVESTOR_PAN', PNG, 'pan.png')).status).toBe(201);
      // The nominee's KYC: photo, Aadhaar (last 4 required) and PAN card.
      expect((await up('NOMINEE_AADHAAR', uniquePdf(), 'na.pdf')).status).toBe(400);
      expect((await up('NOMINEE_PHOTO', JPEG, 'np.jpg')).status).toBe(201);
      expect((await up('NOMINEE_AADHAAR', uniquePdf(), 'na.pdf', { aadhaarLast4: '7777' })).status).toBe(201);
      expect((await up('NOMINEE_PAN', PNG, 'npan.png')).status).toBe(201);
    }
    const badNominee = await as(gp).put(`/api/v1/prm/gpi/${id}/co-investors`, { items: [{ fullName: 'X', sharePercent: 100, nomineeMobile: '12345' }] });
    expect(badNominee.body.error.details.fields).toHaveProperty(['items.0.nomineeMobile']);
    // Every investor accepts the amount and their share by email code before the partner can submit.
    miss = await as(gp).post(`/api/v1/prm/gpi/${id}/submit`, { acceptTerms: true, declareTrue: true });
    expect(miss.body.error.details.fields).toMatchObject({ 'coInvestors.0.accepted': expect.stringContaining('Kiran Rao'), 'coInvestors.1.email': expect.any(String), 'coInvestors.1.mobile': expect.stringContaining('Meena Rao'),
      'coInvestors.1.nomineeName': expect.stringContaining('nominee'), 'coInvestors.1.nomineeMobile': expect.any(String) });
    expect(miss.body.error.details.fields).not.toHaveProperty(['coInvestors.0.nomineeName']);
    expect(miss.body.error.details.fields).not.toHaveProperty(['coInvestors.0.NOMINEE_PAN']);
    expect((await as(gp).post(`/api/v1/prm/gpi/${id}/co-investors/${ids[1]}/code`)).status).toBe(400); // no email yet
    const coUrl = (co: string) => `/api/v1/prm/gpi/${id}/co-investors/${co}`;
    const kiranCode = await as(gp).post(`${coUrl(ids[0])}/code`);
    expect(kiranCode.body).toMatchObject({ sentTo: 'k•••@example.com' });
    expect((await as(gp2nd()).post(`${coUrl(ids[0])}/code`)).status).toBe(404); // not their investment
    const k1 = codeFor(id, ids[0]);
    expect((await as(gp).post(`${coUrl(ids[0])}/accept`, { code: k1 === '000000' ? '111111' : '000000' })).status).toBe(401);
    expect((await as(gp).post(`${coUrl(ids[0])}/accept`, { code: k1 })).body).toMatchObject({ part: 3600000 }); // 60% of 60 lakh
    // A new amount changes Kiran's part: the acceptance is cleared and a new code is needed.
    expect((await as(gp).patch(`/api/v1/prm/gpi/${id}`, { amount: 5000000 })).status).toBe(200);
    expect((await as(gp).patch(`/api/v1/prm/gpi/${id}`, { amount: 6000000 })).status).toBe(200);
    let invs = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body.investment.coInvestors;
    expect(invs[0]).toMatchObject({ email: 'kiran@example.com', acceptedAt: null });
    await pastWait(id);
    await as(gp).post(`${coUrl(ids[0])}/code`);
    expect((await as(gp).post(`${coUrl(ids[0])}/accept`, { code: codeFor(id, ids[0]) })).status).toBe(200);
    // The partner adds Meena's email; she accepts too (the partner, if investing, does the same for themself).
    expect((await as(gp).put(`/api/v1/prm/gpi/${id}/co-investors`, { items: [
      { id: ids[0], fullName: 'Kiran Rao', sharePercent: 60, mobile: '9845011111', panNumber: 'ABCDE1111F', isAdult: true, consent: true, email: 'kiran@example.com', nomineeName: 'Lata Rao', nomineeRelation: 'Mother', nomineeMobile: '9845033344' },
      { id: ids[1], fullName: 'Meena Rao', sharePercent: 40, mobile: '9845022233', panNumber: 'ABCDE2222F', isAdult: true, consent: true, email: 'meena@example.com', nomineeName: 'Ravi Rao', nomineeRelation: 'Brother', nomineeMobile: '9845044455' },
    ] })).status).toBe(200);
    await as(gp).post(`${coUrl(ids[1])}/code`);
    expect((await as(gp).post(`${coUrl(ids[1])}/accept`, { code: codeFor(id, ids[1]) })).status).toBe(200);
    invs = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body.investment.coInvestors;
    expect(invs[1].nominee).toEqual({ fullName: 'Ravi Rao', relation: 'Brother', mobile: '9845044455' });
    expect(invs.map((x: { acceptedAt: string | null }) => !!x.acceptedAt)).toEqual([true, true]); // Kiran's unchanged row kept its acceptance
    miss = await as(gp).post(`/api/v1/prm/gpi/${id}/submit`, { declareTrue: true });
    expect(miss.body.error.details.fields).toHaveProperty('acceptTerms');
    const sent = await as(gp).post(`/api/v1/prm/gpi/${id}/submit`, { acceptTerms: true, declareTrue: true });
    expect(sent.status).toBe(200);
    expect(sent.body.dealCode).toMatch(/^GPI-\d{4,}$/);

    // Only 40 lakh is left: a second partner cannot take more.
    const gp2 = (await activePartner(app, pool)).jar;
    const id2 = (await as(gp2).post('/api/v1/prm/gpi', { projectId: pid })).body.id;
    expect((await as(gp2).patch(`/api/v1/prm/gpi/${id2}`, { amount: 5000000 })).body.error.details.fields.amount).toContain('40,00,000');
    expect((await as(gp2).get('/api/v1/prm/projects')).body.items.find((x: { id: string }) => x.id === pid).open).toBe(4000000);

    const mine = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body;
    expect(mine.investment.stages.map((s: { amount: number; committed: boolean }) => [s.amount, s.committed])).toEqual([[1500000, true], [1500000, true], [1800000, false], [1200000, false]]);
    expect(mine.investment.returns[0]).toMatchObject({ yearNo: 1, kind: 'PERCENT', value: 12, amount: 720000 });
    expect(mine.commission).toEqual({ ratePercent: 1.5, amount: 90000 });

    // Staff: KYC per co-investor (Aadhaar only with Verify KYC), then approve straight to final approval (no legal step).
    const base = `/api/v1/prm/admin/deals/${id}`;
    const mdView = (await as(md).get(base)).body;
    expect(mdView.investment.coInvestors[0].files.find((f: { kind: string }) => f.kind === 'CO_INVESTOR_AADHAAR').canOpen).toBe(false);
    expect((await as(admin).post(`${base}/internal-decision`, { decision: 'APPROVE', comment: 'ok' })).status).toBe(400);
    expect((await as(admin).post(`${base}/kyc`, { item: 'PHOTO', decision: 'VERIFY' })).status).toBe(400); // which co-investor?
    for (const co of ids) for (const item of ['PHOTO', 'AADHAAR', 'PAN']) {
      expect((await as(admin).post(`${base}/kyc`, { subject: co, item, decision: 'VERIFY' })).status).toBe(200);
    }
    expect((await as(admin).get(base)).body.investment.coInvestors[1].kyc.PAN.status).toBe('VERIFIED');
    expect((await as(admin).post(`${base}/internal-decision`, { decision: 'APPROVE', comment: 'KYC complete' })).body.status).toBe('AWAITING_FINAL_APPROVAL');

    // Schedule may still be adjusted for this investment; fixed once approved.
    const adj = SCHEDULE();
    adj.stages[1].dueDate = dayOffset(35);
    adj.stages[1].endDate = dayOffset(50);
    expect((await as(admin).put(`${base}/schedule`, adj)).status).toBe(200);
    expect((await as(admin).post(`${base}/final-decision`, { decision: 'APPROVE', comment: 'Welcome aboard' })).body.status).toBe('GO_AHEAD_SENT');
    expect((await as(admin).put(`${base}/schedule`, adj)).status).toBe(409);
    expect((await pool.query(`SELECT due_date::text FROM prm.project_stages WHERE project_id = $1 AND stage_no = 2`, [pid])).rows[0].due_date).toBe(dayOffset(30)); // project unchanged

    // Reminder job: stage 1 is past its end date (told once); a go-ahead waiting 8 days gets reminder 1.
    await pool.query(`UPDATE prm.deals SET go_ahead_at = now() - interval '8 days' WHERE id = $1`, [id]);
    const r1 = await jobs.prmReminders();
    expect(r1.goAhead).toBeGreaterThanOrEqual(1);
    expect(r1.overdue).toBeGreaterThanOrEqual(1);
    const evs = (await pool.query(`SELECT action FROM platform.audit_events WHERE entity_id = $1 AND actor_type = 'SYSTEM_JOB'`, [id])).rows.map((r) => r.action);
    expect(evs.sort()).toEqual(['PRM_GO_AHEAD_REMINDER', 'PRM_STAGE_OVERDUE']);
    await jobs.prmReminders();
    expect((await pool.query(`SELECT count(*) AS n FROM platform.audit_events WHERE entity_id = $1 AND actor_type = 'SYSTEM_JOB'`, [id])).rows[0].n).toBe('2');
    expect((await as(gp).get(`/api/v1/prm/deals/${id}`)).body.investment.stages[0].state).toBe('OVERDUE');

    expect((await as(gp).post(`/api/v1/prm/deals/${id}/confirm`)).body.status).toBe('PARTNER_CONFIRMED');
    const s1 = await as(admin).upload(`${base}/stage-payments`, { stageNo: '1', amount: '1500000', paidOn: TODAY, mode: 'RTGS' }, uniquePdf(), 'r.pdf', 'receipt');
    expect(s1.body.status).toBe('ADVANCE_DONE');
    expect((await as(admin).post(`${base}/stage-payments`, { stageNo: 1, amount: 1, paidOn: TODAY, mode: 'UPI' })).status).toBe(400); // already received
    expect((await as(admin).post(`${base}/stage-payments`, { stageNo: 3, amount: 1800000, paidOn: TODAY, mode: 'UPI' })).status).toBe(200); // early, unticked → committed
    // Money moves outside the panel: a payment can be recorded as Failed / On hold with a note and proof; only Success counts as paid.
    expect((await as(admin).post(`${base}/stage-payments`, { stageNo: 2, amount: 1500000, paidOn: TODAY, mode: 'NEFT', status: 'HOLD', note: 'Bank hold' })).status).toBe(400); // proof required
    const held = await as(admin).upload(`${base}/stage-payments`, { stageNo: '2', amount: '1500000', paidOn: TODAY, mode: 'NEFT', status: 'HOLD', note: 'Bank put the transfer on hold' }, PNG, 'status.png', 'receipt');
    expect(held.body).toMatchObject({ paymentStatus: 'HOLD', status: 'ADVANCE_DONE' });
    let st2 = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body.investment.stages[1];
    expect(st2).toMatchObject({ state: 'HOLD', paidAmount: null, payment: { status: 'HOLD', note: 'Bank put the transfer on hold', proofFileId: expect.any(String) } });
    expect((await as(gp).get(`/api/v1/prm/files/${st2.payment.proofFileId}/url`)).status).toBe(200);
    expect((await as(admin).post(`${base}/stage-payments`, { stageNo: 2, amount: 1500000, paidOn: TODAY, mode: 'NEFT', reference: 'N2' })).status).toBe(200); // settled → Success
    st2 = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body.investment.stages[1];
    expect(st2).toMatchObject({ state: 'PAID', paidAmount: 1500000, payment: { status: 'SUCCESS' } });
    expect((await as(admin).get(base)).body.investment).toMatchObject({ openBefore: 10000000, openAfter: 4000000 });
    expect((await as(admin).upload(`${base}/milestones`, { step: 'AGREEMENT', doneOn: TODAY }, uniquePdf(), 'agr.pdf')).body.status).toBe('AGREEMENT_DONE');

    const pay = (await as(gp).get('/api/v1/prm/payments')).body.investments.find((x: { dealId: string }) => x.dealId === id);
    expect(pay.stages.map((s: { state: string }) => s.state)).toEqual(['PAID', 'PAID', 'PAID', 'NOT_COMMITTED']);
    expect(pay.coInvestors).toEqual([{ fullName: 'Kiran Rao', sharePercent: 60 }, { fullName: 'Meena Rao', sharePercent: 40 }]);
    const ret = pay.returns[0];
    expect(ret).toMatchObject({ state: 'DUE', amount: 720000 });
    // IRM (Layer 3): the investors got accounts at the Advance, so the return is paid to each one (with TDS, into their
    // verified bank) in Investors → Payouts; the old one-line "return paid" is closed for this investment.
    expect((await as(admin).post(`${base}/returns/${ret.id}/paid`, { paidOn: TODAY, mode: 'NEFT', reference: 'RET1' })).status).toBe(409);
    const holdings = (await pool.query('SELECT id, investor_id FROM irm.holdings WHERE deal_id = $1 ORDER BY share_percent DESC', [id])).rows;
    expect(holdings).toHaveLength(2);
    for (const [i, h] of holdings.entries()) {
      await pool.query(`INSERT INTO irm.files (id, investor_id, kind, storage_key, mime_type, original_filename, size_bytes, sha256, uploaded_by_type, uploaded_by_id)
                        VALUES (gen_random_uuid(), $1, 'BANK_PROOF', $2, 'image/png', 'c.png', 10, repeat('a', 64), 'INVESTOR', $1)`, [h.investor_id, `irm/test/${h.investor_id}`]);
      await pool.query(`INSERT INTO irm.investor_bank (investor_id, holder_name, account_number_enc, account_last4, ifsc, proof_file_id, status, verified_at)
                        SELECT $1, 'Holder', '\\x00', '1234', 'SBIN0001234', id, 'VERIFIED', now() FROM irm.files WHERE investor_id = $1`, [h.investor_id]);
      const gross = [432000, 288000][i]; // 7.2 lakh by 60 / 40
      const paidRet = await as(admin).post(`/api/v1/irm/admin/holdings/${h.id}/returns/${ret.id}/payouts`, { gross, paidOn: TODAY, mode: 'NEFT', utr: `RET1-${i}` });
      expect(paidRet.status).toBe(200);
    }
    expect((await as(gp).get('/api/v1/prm/payments')).body.investments.find((x: { dealId: string }) => x.dealId === id).returns[0]).toMatchObject({ state: 'PAID', paidAmount: 720000 });

    // Commission is earned on each phase payment received (1.5%: the slab of the whole 60 lakh), less TDS — not on the
    // whole amount at Close. 48 lakh received so far.
    expect((await as(admin).post(`${base}/close`, { accountEntryRef: 'JV-GPI-1' })).body.status).toBe('CLOSED');
    const cl = (await as(admin).get(base)).body.commissionLines;
    expect(cl.lines.map((l: { stageNo: number; base: number; gross: number; tds: number; net: number }) => [l.stageNo, l.base, l.gross, l.tds, l.net]))
      .toEqual([[1, 1500000, 22500, 1125, 21375], [3, 1800000, 27000, 1350, 25650], [2, 1500000, 22500, 1125, 21375]]);
    expect(cl.totals).toMatchObject({ net: 68400, due: 68400 });
    expect(cl.landowner).toBeNull(); // an SGK project, not from a land deal: no landowner

    // Reports.
    expect((await as(md).get('/api/v1/prm/admin/reports')).status).toBe(403);
    const rep = await as(admin).get(`/api/v1/prm/admin/reports?from=${dayOffset(-30)}&to=${dayOffset(800)}`);
    expect(rep.status).toBe(200);
    const inv = rep.body.investments.find((x: { committed: number; projectValue: number }) => x.projectValue === 10000000 && x.committed === 6000000);
    expect(inv).toMatchObject({ open: 4000000, received: 4800000 });
    // Type filter and workflow order.
    const onlyGpl = (await as(admin).get(`/api/v1/prm/admin/reports?from=${dayOffset(-30)}&to=${dayOffset(800)}&type=GPL`)).body;
    expect(onlyGpl.investments).toEqual([]);
    expect(onlyGpl.commissions.some((c: { dealCode: string }) => c.dealCode === sent.body.dealCode)).toBe(false);
    expect((await as(admin).get('/api/v1/prm/admin/reports?type=XYZ')).status).toBe(400);
    const order = rep.body.pipeline.map((r: { status: string }) => r.status);
    expect(order.indexOf('SUBMITTED') < 0 || order.indexOf('CLOSED') < 0 || order.indexOf('SUBMITTED') < order.indexOf('CLOSED')).toBe(true);
    expect((await as(admin).get('/api/v1/prm/admin/projects')).body.items.find((x: { id: string }) => x.id === pid).roi).toBe('Y1 12% · Y2 ₹5,00,000');
    expect(rep.body.returns.some((r: { dealCode: string; paid: boolean }) => r.dealCode === sent.body.dealCode && r.paid)).toBe(true);
    expect(rep.body.commissions.some((c: { dealCode: string; net: number; stageNo: number }) => c.dealCode === sent.body.dealCode && c.net === 25650 && c.stageNo === 3)).toBe(true);
    // GP performance counts the investment once, however many commission lines it has.
    expect(rep.body.partners.find((g: { commissionNet: number }) => g.commissionNet === 68400)).toMatchObject({ gpi: 1, closed: 1 });
    expect(JSON.stringify(rep.body)).not.toMatch(/ABCDE1111F|5555/);
    expect((await as(admin).get('/api/v1/prm/admin/reports?from=2026-12-31&to=2026-01-01')).status).toBe(400);
  });

  it('stage marks (✗ / on hold) on the current step; nominee with consent; payout to the nominee only after a recorded death', async () => {
    const gpInfo = await activePartner(app, pool);
    const gp = gpInfo.jar;
    const { id, base } = await gplAwaitingFinal(gp);
    await as(admin).post(`${base}/final-decision`, { decision: 'APPROVE', comment: 'Go ahead' });
    await as(gp).post(`/api/v1/prm/deals/${id}/confirm`);

    // Only the current step, with the step's own permission; a note is required.
    expect((await as(admin).post(`${base}/stage-mark`, { step: 'REGISTRATION', mark: 'HOLD', note: 'x' })).status).toBe(409);
    expect((await as(md).post(`${base}/stage-mark`, { step: 'ADVANCE', mark: 'HOLD', note: 'x' })).status).toBe(403);
    expect((await as(admin).post(`${base}/stage-mark`, { step: 'ADVANCE', mark: 'FAILED' })).status).toBe(400);
    const mk = await as(admin).upload(`${base}/stage-mark`, { step: 'ADVANCE', mark: 'FAILED', note: 'Cheque bounced' }, PNG, 'bounce.png', 'proof');
    expect(mk.status).toBe(200);
    let mine = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body;
    expect(mine).toMatchObject({ currentStep: 'ADVANCE', marks: { ADVANCE: { mark: 'FAILED', note: 'Cheque bounced' } } });
    expect((await as(gp).get(`/api/v1/prm/files/${mine.marks.ADVANCE.proofFileId}/url`)).status).toBe(200);
    expect((await as(admin).post(`${base}/stage-mark`, { step: 'ADVANCE', mark: 'HOLD', note: 'Waiting for the new cheque' })).status).toBe(200);
    expect((await as(gp).get(`/api/v1/prm/deals/${id}`)).body.marks.ADVANCE.mark).toBe('HOLD');
    // Recording the step (✓) clears the mark.
    await priceAccepted(gp, id, base);
    expect((await as(admin).upload(`${base}/advance`, { amount: '500000', paidOn: TODAY, mode: 'NEFT' }, uniquePdf(), 'receipt.pdf', 'receipt')).body.status).toBe('ADVANCE_DONE');
    mine = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body;
    expect(mine).toMatchObject({ currentStep: 'REGISTRATION', marks: {} });
    await as(admin).upload(`${base}/milestones`, { step: 'REGISTRATION', doneOn: TODAY, reference: 'R-1' }, uniquePdf(), 'reg.pdf');
    await as(admin).upload(`${base}/milestones`, { step: 'AGREEMENT', doneOn: TODAY }, uniquePdf(), 'agr.pdf');
    await as(admin).post(`${base}/close`, { finalAmount: 10000000, accountEntryRef: 'JV-N1' });
    // An investor pays for the whole land in one phase: the GPL commission on it is due.
    const { gpiBase } = await landProject(id, 10000000, [100]);
    expect((await phasePaid(gpiBase, 1, 10000000)).body.status).toBe('ADVANCE_DONE');

    // Nominee: the partner names one with their own consent; staff see it.
    expect((await as(gp).put('/api/v1/prm/me/nominee', { fullName: 'Lakshmi', relation: 'Spouse' })).status).toBe(400); // consent tick
    expect((await as(gp).put('/api/v1/prm/me/nominee', { fullName: 'Lakshmi', relation: 'Spouse', consent: true, holderName: 'Lakshmi' })).status).toBe(400); // bank all or none
    const nom = await as(gp).put('/api/v1/prm/me/nominee', {
      fullName: 'Lakshmi', relation: 'Spouse', mobile: '9845022222', consent: true, holderName: 'Lakshmi', accountNumber: '998877665544', ifsc: 'hdfc0001111', bankName: 'HDFC',
    });
    expect(nom.body).toMatchObject({ fullName: 'Lakshmi', accountMasked: 'XXXX5544', locked: false });
    await as(gp).put('/api/v1/prm/me/bank', { holderName: 'Partner', accountNumber: '111122223333', ifsc: 'SBIN0001234', bankName: 'SBI' });
    let staff = (await as(admin).get(base)).body;
    expect(staff.nominee).toMatchObject({ fullName: 'Lakshmi', canRecordDeath: true, deathRecordedAt: null });
    expect(staff.payee).toMatchObject({ paidTo: 'PARTNER' }); // nominee is used only after a recorded death
    expect((await as(md).get(base)).body.nominee.canRecordDeath).toBe(false);

    // Death: Admin / Sub Admin only, with the certificate; then commission goes to the nominee and the nominee is locked.
    const pid = gpInfo.id;
    expect((await as(md).upload(`/api/v1/prm/admin/partners/${pid}/death`, {}, uniquePdf(), 'dc.pdf')).status).toBe(403);
    expect((await as(admin).post(`/api/v1/prm/admin/partners/${pid}/death`, {})).status).toBe(400);
    expect((await as(admin).upload(`/api/v1/prm/admin/partners/${pid}/death`, { note: 'Certificate checked' }, uniquePdf(), 'dc.pdf')).status).toBe(200);
    staff = (await as(admin).get(base)).body;
    expect(staff.payee).toMatchObject({ paidTo: 'NOMINEE', nomineeName: 'Lakshmi', account: '998877665544' });
    expect((await as(gp).put('/api/v1/prm/me/nominee', { fullName: 'Other', relation: 'Son', consent: true })).status).toBe(409);
    expect((await as(admin).post(`${base}/payout`, { paidOn: TODAY, utr: 'UTRNOM00001', mode: 'NEFT' })).body.status).toBe('COMMISSION_PAID');
    const snap = (await pool.query('SELECT bank_snapshot FROM prm.commissions WHERE deal_id = $1', [id])).rows[0].bank_snapshot;
    expect(snap).toMatchObject({ paidTo: 'NOMINEE', nomineeName: 'Lakshmi' });
    expect((await as(gp).get(`/api/v1/prm/files/${staff.nominee.deathProofFileId}/url`)).status).toBe(403); // never for the partner side
  });

  it('deactivate a partner only once everything is finished; signed out, cannot sign in; Admin can reactivate', async () => {
    const gpInfo = await activePartner(app, pool);
    const gp = gpInfo.jar;
    const url = `/api/v1/admin/growth-partners/${gpInfo.id}`;
    const { base } = await gplAwaitingFinal(gp);
    // A project still running blocks it (the button shows why).
    expect((await as(admin).get(url)).body.openWork).toEqual(['1 PRM project still running (not yet closed with commission paid)']);
    const blocked = await as(admin).post(`${url}/deactivate`, { reason: 'Partner asked to close the account' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.details.openWork).toHaveLength(1);
    // Once it is finished (here: not approved), nothing is open.
    expect((await as(admin).post(`${base}/final-decision`, { decision: 'REJECT', comment: 'Title not clear' })).status).toBe(200);
    expect((await as(admin).get(url)).body.openWork).toEqual([]);
    expect((await as(md).post(`${url}/deactivate`, { reason: 'x' })).status).toBe(403);
    expect((await as(admin).post(`${url}/deactivate`, {})).status).toBe(400); // reason required
    expect((await as(admin).post(`${url}/deactivate`, { reason: 'Partner asked to close the account' })).body.status).toBe('DEACTIVATED');
    expect((await as(admin).post(`${url}/deactivate`, { reason: 'again' })).status).toBe(409);
    // Signed out at once; signing in again is refused.
    expect((await as(gp).get('/api/v1/prm/me')).status).toBe(401);
    // (Move earlier codes past the resend cooldown, as auth-gp.spec does.)
    const pastCooldown = () => pool.query(`UPDATE identity.otp_challenges SET created_at = now() - interval '2 minutes' WHERE mobile_e164 = $1`, [`+91${gpInfo.mobile}`]);
    await pastCooldown();
    await expect(loginPartner(app, gpInfo.mobile)).rejects.toThrow(/403.*GP_DEACTIVATED/);
    expect((await as(admin).get(url)).body).toMatchObject({ status: 'DEACTIVATED', deactivationReason: 'Partner asked to close the account' });
    // Reactivate: the same GP ID, can sign in again.
    expect((await as(admin).post(`${url}/reactivate`, { note: 'Rejoined' })).body.status).toBe('ACTIVE');
    await pastCooldown();
    const back = await loginPartner(app, gpInfo.mobile);
    expect((await as(back).get('/api/v1/prm/me')).status).toBe(200);
    const acts = (await pool.query(`SELECT action FROM platform.audit_events WHERE entity_id = $1 ORDER BY id`, [gpInfo.id])).rows.map((r) => r.action);
    expect(acts).toEqual(expect.arrayContaining(['PARTNER_DEACTIVATED', 'PARTNER_REACTIVATED']));
  });

  it('BDM coordinates: a staff-only note sent to a team, who are notified; BDM cannot approve', async () => {
    const gp = (await activePartner(app, pool)).jar;
    const { id, base } = await gplAwaitingFinal(gp);
    const bdm = await loginStaff(app, (await createStaff(pool, 'BDM')).email);
    expect((await as(bdm).get(base)).body.can.coordinate).toBe(true);
    expect((await as(md).post(`${base}/coordinate`, { team: 'LEGAL', message: 'x' })).status).toBe(403);
    expect((await as(bdm).post(`${base}/coordinate`, { team: 'LEGAL' })).status).toBe(400); // message required
    expect((await as(bdm).post(`${base}/coordinate`, { team: 'SALES', message: 'x' })).status).toBe(400);
    expect((await as(bdm).post(`${base}/coordinate`, { team: 'ADMIN', message: 'Partner is waiting; please approve or reject this week.' })).status).toBe(200);
    expect((await as(bdm).post(`${base}/coordinate`, { message: 'Spoke to the partner today.' })).status).toBe(200); // a note only
    const toAdmin = await pool.query(`SELECT 1 FROM platform.notifications WHERE prm_deal_id = $1 AND recipient_type = 'STAFF' AND rendered_title LIKE '%BDM asks Admin%'`, [id]);
    expect(toAdmin.rowCount).toBeGreaterThan(0);
    const history = (await as(admin).get(base)).body.history.map((h: { event: string; comment: string }) => [h.event, h.comment]);
    expect(history).toEqual(expect.arrayContaining([['SENT_TO_TEAM', 'To Admin: Partner is waiting; please approve or reject this week.'], ['STAFF_NOTE', 'Spoke to the partner today.']]));
    // The partner never sees these notes; BDM cannot decide.
    expect((await as(gp).get(`/api/v1/prm/deals/${id}`)).body.timeline.some((e: { event: string }) => ['SENT_TO_TEAM', 'STAFF_NOTE'].includes(e.event))).toBe(false);
    expect((await as(bdm).post(`${base}/final-decision`, { decision: 'APPROVE', comment: 'ok' })).status).toBe(403);
  });

  it('projects: only legally cleared land deals with the Advance paid can be published as a project; partners see only published, open ones', async () => {
    const gp = (await activePartner(app, pool)).jar;
    const { id, base } = await gplAwaitingFinal(gp);
    const offered = async () => (await as(admin).get('/api/v1/prm/admin/projects')).body.sources.some((s: { dealId: string }) => s.dealId === id);
    // Legal 4/4 but no Advance yet: not offered, and cannot be used.
    expect(await offered()).toBe(false);
    expect((await as(admin).post('/api/v1/prm/admin/projects', { sourceDealId: id, name: 'early', location: 'x', projectValue: 1, tenureMonths: 1, paymentTerms: 'T' })).status).toBe(400);
    await as(admin).post(`${base}/final-decision`, { decision: 'APPROVE', comment: 'Go ahead' });
    await as(gp).post(`/api/v1/prm/deals/${id}/confirm`);
    await priceAccepted(gp, id, base);
    expect(await offered()).toBe(false);
    expect((await as(admin).upload(`${base}/advance`, { amount: '500000', paidOn: TODAY, mode: 'NEFT' }, uniquePdf(), 'receipt.pdf', 'receipt')).body.status).toBe('ADVANCE_DONE');
    const list = (await as(admin).get('/api/v1/prm/admin/projects')).body;
    const src = list.sources.find((s: { dealId: string }) => s.dealId === id);
    expect(src).toMatchObject({ value: 25000000, askingPrice: 26000000, acceptedPrice: 25000000 }); // the accepted price is the project value
    const p = await as(admin).post('/api/v1/prm/admin/projects', { sourceDealId: id, name: src.title, location: src.location, projectValue: 26000000, tenureMonths: 24, paymentTerms: 'Terms' });
    expect(p.status).toBe(201);
    expect((await as(admin).post('/api/v1/prm/admin/projects', { sourceDealId: id, name: 'again', location: 'x', projectValue: 1, tenureMonths: 1, paymentTerms: 'T' })).status).toBe(400);
    // Unpublished projects are hidden from partners.
    expect((await as(gp).get(`/api/v1/prm/projects/${p.body.id}`)).status).toBe(404);
    expect((await as(gp).post('/api/v1/prm/gpi', { projectId: p.body.id })).status).toBe(400);
    // Project documents: partners may open them only once published.
    const doc = await as(admin).upload(`/api/v1/prm/admin/projects/${p.body.id}/files`, {}, uniquePdf(), 'brochure.pdf');
    expect(doc.status).toBe(201);
    expect((await as(gp).get(`/api/v1/prm/files/${doc.body.id}/url`)).status).toBe(404);
    await as(admin).put(`/api/v1/prm/admin/projects/${p.body.id}/schedule`, SCHEDULE());
    await as(admin).post(`/api/v1/prm/admin/projects/${p.body.id}/status`, { status: 'PUBLISHED' });
    const seen = (await as(gp).get(`/api/v1/prm/projects/${p.body.id}`)).body;
    expect(seen.legal.every((l: { verified: boolean }) => l.verified)).toBe(true);
    expect(JSON.stringify(seen)).not.toMatch(/Suresh|9845012399|ABCDE1234F/); // never the land owner's details
    expect((await as(gp).get(`/api/v1/prm/files/${doc.body.id}/url`)).status).toBe(200);
    // The land deal's land documents are shown automatically to any partner (18 Dec 2026); its KYC and photos never.
    const investor = (await activePartner(app, pool)).jar;
    const landFiles = (await pool.query(`SELECT id, kind FROM prm.files WHERE deal_id = $1 AND removed_at IS NULL`, [id])).rows as Array<{ id: string; kind: string }>;
    const landDoc = landFiles.find((f) => f.kind === 'LAND_DOCUMENT')!;
    const docs = (await as(investor).get(`/api/v1/prm/projects/${p.body.id}`)).body.documents as Array<{ id: string; fromLandDeal: boolean }>;
    expect(docs.find((f) => f.id === landDoc.id)).toMatchObject({ fromLandDeal: true });
    expect(docs.find((f) => f.id === doc.body.id)).toMatchObject({ fromLandDeal: false });
    expect(docs.map((f) => f.id)).not.toEqual(expect.arrayContaining(landFiles.filter((f) => f.kind !== 'LAND_DOCUMENT').map((f) => f.id)));
    expect((await as(investor).get(`/api/v1/prm/files/${landDoc.id}/url`)).status).toBe(200);
    for (const f of landFiles.filter((x) => x.kind !== 'LAND_DOCUMENT')) expect((await as(investor).get(`/api/v1/prm/files/${f.id}/url`)).status).toBe(404);
    // A land document cannot be removed from the project (it belongs to the land deal).
    expect((await as(admin).del(`/api/v1/prm/admin/projects/${p.body.id}/files/${landDoc.id}`)).status).toBe(404);
    // Unpublished: the land documents are closed again to other partners.
    await as(admin).post(`/api/v1/prm/admin/projects/${p.body.id}/status`, { status: 'UNPUBLISHED' });
    expect((await as(investor).get(`/api/v1/prm/files/${landDoc.id}/url`)).status).toBe(404);
  });
});
