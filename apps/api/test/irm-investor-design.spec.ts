import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { Jar, createStaff, createTestApp, loginStaff } from './helpers';
import { dayOffset, irmKit, person } from './irm-helpers';
import { testPool } from './test-db';

/**
 * IRM investor screens — design pass (I01, I06–I09):
 *  - Home "Needs attention" lists an overdue return with a days pill (every row carries a pill);
 *  - "Expected returns" counts RETURN rows only, principal is told apart (stillToCome stays the sum for staff);
 *  - the project carries the Growth Partner's mobile (own investment only), the acceptance record, approved letters
 *    shown to investors, the latest question with SGK's answer, the verified bank (masked) and the reminder schedule.
 */
jest.setTimeout(240_000);

describe('IRM investor design pass', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  let adminId = '';
  const kit = irmKit(() => app, () => pool);
  const { as } = kit;
  let pid = '';
  let gid = '';
  let otherGid = '';
  let gpMobile = '';
  let investorId = '';
  let holdingId = '';
  let jar: Jar;
  let otherJar: Jar;
  const asha = person('Asha Design', 100);
  const other = person('Other Design', 100);

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    const a = await createStaff(pool, 'ADMIN');
    admin = await loginStaff(app, a.email);
    adminId = a.id;
    pid = await kit.project(admin);
    const inv = await kit.investment(admin, pid, 1000000, [asha]);
    gid = inv.gid; investorId = inv.holdings[0].investor_id; holdingId = inv.holdings[0].id;
    gpMobile = (await pool.query('SELECT mobile_e164 FROM partner.growth_partners WHERE id = $1', [inv.gp.id])).rows[0].mobile_e164;
    const o = await kit.investment(admin, await kit.project(admin), 500000, [other]);
    otherGid = o.gid;
    jar = await kit.investorLogin(asha.mobile);
    otherJar = await kit.investorLogin(other.mobile);
  });
  afterAll(async () => {
    await app?.close();
  });

  it('home: overdue return in Needs attention with a pill; expected returns apart from principal', async () => {
    // A verified bank (so the return is not held for the bank) and the year-1 return 20 days past due (7 grace days).
    await pool.query(`INSERT INTO irm.files (investor_id, kind, storage_key, mime_type, original_filename, size_bytes, sha256, uploaded_by_type, uploaded_by_id)
                      VALUES ($1, 'BANK_PROOF', $2, 'image/png', 'c.png', 10, repeat('a', 64), 'INVESTOR', $1)`, [investorId, `irm/test/design/${investorId}`]);
    await pool.query(`INSERT INTO irm.investor_bank (investor_id, holder_name, account_number_enc, account_last4, ifsc, bank_name, proof_file_id, status, verified_at)
                      SELECT $1, 'Asha Design', '\\x00', '4821', 'HDFC0001234', 'HDFC Bank', id, 'VERIFIED', now() FROM irm.files WHERE investor_id = $1`, [investorId]);
    await pool.query(`UPDATE prm.investment_returns SET due_date = $2 WHERE deal_id = $1 AND row_type = 'RETURN'`, [gid, dayOffset(-20)]);

    const home = (await as(jar).get('/api/v1/investor/home')).body;
    const row = home.attention.find((x: any) => x.kind === 'RETURN_OVERDUE');
    expect(row).toMatchObject({ dealId: gid, pill: '13 days' });
    expect(row.text).toMatch(/: return of ₹1,20,000 is 13 days overdue\. SGK Accounts will contact you\.$/);
    expect(home.attention.every((x: any) => typeof x.pill === 'string' && x.pill.length > 0)).toBe(true);
    // Phase 2 is not due yet; phase 1 paid: no stage rows. Returns 1.2 lakh; principal 10 lakh.
    expect(home.totals).toMatchObject({ expectedReturns: 120000, principalToCome: 1000000, stillToCome: 1120000 });

    const p = (await as(jar).get(`/api/v1/investor/projects/${gid}`)).body;
    expect(p.totals).toMatchObject({ returnsToCome: 120000, principalToCome: 1000000, stillToCome: 1120000 });
    expect(p.payoutBank).toEqual({ bankName: 'HDFC Bank', last4: '4821' });
    expect(JSON.stringify(p)).not.toContain('HDFC0001234');
    expect(p.dealTotal).toBe(1000000);
    expect(p.reminders).toEqual({ beforeDueDays: expect.any(Number), beforeEndDays: expect.any(Number) });
  });

  it('contacts: partner mobile on own investment only; latest question with SGK answer', async () => {
    const p = (await as(jar).get(`/api/v1/investor/projects/${gid}`)).body;
    expect(p.gp.mobile).toBe(gpMobile);
    expect(p.latestQuestion).toBeNull();
    // Another investor cannot read this investment (or its partner's number).
    const nope = await as(otherJar).get(`/api/v1/investor/projects/${gid}`);
    expect(nope.status).toBe(404);
    expect(JSON.stringify(nope.body)).not.toContain(gpMobile);
    expect((await as(otherJar).get(`/api/v1/investor/projects/${otherGid}`)).body.gp.mobile).not.toBe(gpMobile);
    // Home and project lists do not carry the mobile.
    expect(JSON.stringify((await as(jar).get('/api/v1/investor/projects')).body)).not.toContain(gpMobile);
    expect(JSON.stringify((await as(jar).get('/api/v1/investor/home')).body)).not.toContain(gpMobile);

    const q = await as(jar).post('/api/v1/investor/requests', { kind: 'QUESTION', dealId: gid, subject: 'When will water lines finish?', body: 'Asking about the water lines.' });
    expect(q.status).toBe(201);
    let lq = (await as(jar).get(`/api/v1/investor/projects/${gid}`)).body.latestQuestion;
    expect(lq).toMatchObject({ id: q.body.id, subject: 'When will water lines finish?', answer: null });
    await pool.query(`INSERT INTO irm.request_messages (request_id, author_type, author_id, body) VALUES ($1, 'STAFF', $2, 'Pipes arrive 28 Dec.')`, [q.body.id, adminId]);
    lq = (await as(jar).get(`/api/v1/investor/projects/${gid}`)).body.latestQuestion;
    expect(lq.answer).toMatchObject({ body: 'Pipes arrive 28 Dec.' });
    expect(JSON.stringify(lq)).not.toMatch(/staff|author/i);
  });

  it('documents: acceptance record and approved, investor-visible letters only', async () => {
    await pool.query('UPDATE prm.co_investors SET accepted_amount = 1000000, accepted_share = 100 WHERE deal_id = $1', [gid]);
    const fileId = (await pool.query('SELECT id FROM irm.files WHERE investor_id = $1 LIMIT 1', [investorId])).rows[0].id;
    const add = (name: string, status: string, visible: boolean, file: string | null) => pool.query(
      `INSERT INTO irm.approvals (project_id, name, status, approved_on, investor_visible, file_id) VALUES ($1, $2, $3, $4, $5, $6)`,
      [pid, name, status, status === 'APPROVED' ? dayOffset(-30) : null, visible, file]);
    await add('RERA registration', 'APPROVED', true, fileId);
    await add('Hidden approval', 'APPROVED', false, fileId);
    await add('BESCOM power sanction', 'UNDER_REVIEW', true, null);
    await add('No letter yet', 'APPROVED', true, null);

    const p = (await as(jar).get(`/api/v1/investor/projects/${gid}`)).body;
    expect(p.acceptance).toMatchObject({ amount: 1000000, sharePercent: 100 });
    expect(p.acceptance.acceptedAt).toEqual(expect.any(String));
    expect(p.approvalLetters).toEqual([{ id: expect.any(String), name: 'RERA registration', approvedOn: dayOffset(-30) }]);
    // Phase payment receipts come with the phases (the Advance has a receipt file).
    expect(p.stages[0].payments[0].receiptFileId).toEqual(expect.any(String));
    expect(holdingId).toBeTruthy();
  });
});
