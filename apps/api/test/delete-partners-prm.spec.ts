import { INestApplication } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { deletePartners } from '../scripts/delete-partners';
import { activePartner } from './booking-helpers';
import { JPEG, PNG } from './fixtures';
import { Jar, cookieHeader, createStaff, createTestApp } from './helpers';
import { testDatabaseUrl, testPool } from './test-db';

/**
 * The delete-partners script (test / dummy partners) after GP PRM: a partner with a submitted land deal, its files
 * and a WhatsApp preference is removed completely, instead of the delete failing on the PRM tables.
 */
jest.setTimeout(60_000);

describe('delete-partners removes the GP PRM work too', () => {
  let app: INestApplication;
  let pool: Pool;
  const http = () => request(app.getHttpServer());
  const pdf = () => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(randomBytes(16).toString('hex')), Buffer.from('\n%%EOF\n')]);

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  async function submittedGpl(gp: Jar): Promise<string> {
    const post = (u: string, b: object = {}) => http().post(u).set('Cookie', cookieHeader(gp)).set('X-CSRF-Token', gp.sgk_csrf ?? '').send(b);
    const c = await post('/api/v1/prm/gpl', { title: 'Test plot' });
    expect(c.status).toBe(201);
    const id = c.body.id as string;
    const patch = await http().patch(`/api/v1/prm/gpl/${id}`).set('Cookie', cookieHeader(gp)).set('X-CSRF-Token', gp.sgk_csrf ?? '').send({
      title: 'Test plot', sizeValue: 2, sizeUnit: 'ACRES', askingPrice: 9000000, govtValue: 7000000, latitude: 13.1, longitude: 77.6,
      address: 'Test address, Bengaluru', surveyDetails: `Sy. No. ${randomBytes(4).toString('hex')}`, ownerName: 'Test Owner', ownerMobile: '9845099999',
      ownerGender: 'MALE', ownerPanNumber: 'abcde1234f', ownerEmail: 'owner@example.com', ownerConsent: true,
    });
    expect(patch.status).toBe(200);
    const gps = { capturedAt: new Date().toISOString(), latitude: '13.1', longitude: '77.6', accuracyM: '8', isLive: 'true' };
    const files: [string, Buffer, string, Record<string, string>][] = [
      ['LAND_DOCUMENT', pdf(), 'rtc.pdf', {}], ['OWNER_PHOTO', JPEG, 'o.jpg', {}], ['OWNER_AADHAAR', pdf(), 'a.pdf', { aadhaarLast4: '1234' }],
      ['OWNER_PAN', PNG, 'p.png', {}], ['SITE_PHOTO', JPEG, 's.jpg', gps], ['SELFIE', JPEG, 'me.jpg', gps],
    ];
    for (const [kind, buf, name, f] of files) {
      let r = http().post(`/api/v1/prm/gpl/${id}/files`).set('Cookie', cookieHeader(gp)).set('X-CSRF-Token', gp.sgk_csrf ?? '').field('kind', kind);
      for (const [k, v] of Object.entries(f)) r = r.field(k, v);
      expect((await r.attach('file', buf, name)).status).toBe(201);
    }
    expect((await post(`/api/v1/prm/gpl/${id}/submit`, { declareTrue: true, declareVisited: true })).status).toBe(200);
    return id;
  }

  it('a partner with a submitted land deal is deleted with every PRM row; a dry run changes nothing', async () => {
    const gp = await activePartner(app, pool);
    const dealId = await submittedGpl(gp.jar);
    await pool.query(`INSERT INTO prm.partner_preferences (growth_partner_id, whatsapp_opt_in) VALUES ($1, true) ON CONFLICT DO NOTHING`, [gp.id]);
    // The staff "new land deal" notice is written from the audit event; make sure one points at the deal.
    const gpId = (await pool.query(`SELECT gp_id FROM partner.growth_partners WHERE id = $1`, [gp.id])).rows[0].gp_id as string;

    const dry = await deletePartners(testDatabaseUrl(), [gpId], { confirm: false, resetNumbering: false });
    expect(dry.counts['PRM deals']).toBe(1);
    expect(dry.counts['PRM files']).toBe(6);
    expect(dry.fileKeys.length).toBeGreaterThanOrEqual(6);
    expect((await pool.query(`SELECT 1 FROM prm.deals WHERE id = $1`, [dealId])).rowCount).toBe(1);

    const done = await deletePartners(testDatabaseUrl(), [gpId], { confirm: true, resetNumbering: false });
    expect(done.committed).toBe(true);
    for (const [sql, p] of [
      [`SELECT 1 FROM partner.growth_partners WHERE id = $1`, gp.id],
      [`SELECT 1 FROM prm.deals WHERE id = $1`, dealId],
      [`SELECT 1 FROM prm.files WHERE deal_id = $1 OR growth_partner_id = $1`, dealId],
      [`SELECT 1 FROM prm.gpl_details WHERE deal_id = $1`, dealId],
      [`SELECT 1 FROM prm.partner_preferences WHERE growth_partner_id = $1`, gp.id],
      [`SELECT 1 FROM platform.notifications WHERE prm_deal_id = $1 OR partner_id = $1`, dealId],
    ] as const) expect((await pool.query(sql, [p])).rowCount).toBe(0);
  });

  it('phase-wise money on their own deal (payment, commission, landowner payout) is deleted with them', async () => {
    const gp = await activePartner(app, pool);
    const dealId = await submittedGpl(gp.jar);
    const staff = (await pool.query(`SELECT id FROM identity.staff_users LIMIT 1`)).rows[0]?.id
      ?? (await createStaff(pool, 'ADMIN')).id;
    const ev = (await pool.query(
      `INSERT INTO prm.money_events (deal_id, kind, stage_no, amount, paid_on, mode, recorded_by) VALUES ($1, 'STAGE_PAYMENT', 1, 100000, current_date, 'NEFT', $2) RETURNING id`,
      [dealId, staff])).rows[0].id;
    await pool.query(
      `INSERT INTO prm.commissions (deal_id, base_amount, rate_percent, gross, tds_percent, tds_amount, net, source_event_id, stage_no)
       VALUES ($1, 100000, 2, 2000, 5, 100, 1900, $2, 1)`, [dealId, ev]);
    await pool.query(
      `INSERT INTO prm.landowner_payouts (gpl_deal_id, source_event_id, received, land_part, gpl_commission, gpi_commission, amount)
       VALUES ($1, $2, 100000, 100000, 2000, 1000, 97000)`, [dealId, ev]);
    const gpId = (await pool.query(`SELECT gp_id FROM partner.growth_partners WHERE id = $1`, [gp.id])).rows[0].gp_id as string;
    const done = await deletePartners(testDatabaseUrl(), [gpId], { confirm: true, resetNumbering: false });
    expect(done.counts['PRM landowner payouts']).toBe(1);
    expect(done.counts['PRM commissions']).toBe(1);
    expect((await pool.query(`SELECT 1 FROM prm.deals WHERE id = $1`, [dealId])).rowCount).toBe(0);
  });

  it('refuses, deleting nothing, when an investor (IRM) account holds money in the partner\'s deal', async () => {
    const gp = await activePartner(app, pool);
    const dealId = await submittedGpl(gp.jar);
    const inv = (await pool.query(
      `INSERT INTO irm.investors (pan_number, full_name, mobile_e164, email) VALUES ($1, 'Test Investor', $2, $3) RETURNING id`,
      [`ABCDE${String(Date.now()).slice(-4)}F`, `+9198${String(Date.now()).slice(-8)}`, `inv.${Date.now()}@example.test`])).rows[0].id;
    const co = (await pool.query(
      `INSERT INTO prm.co_investors (deal_id, full_name, mobile_e164, relation, share_percent, is_adult, consent, sort_order)
       VALUES ($1, 'Test Investor', '+919800000000', 'Self', 100, true, true, 0) RETURNING id`, [dealId])).rows[0].id;
    await pool.query(`INSERT INTO irm.holdings (investor_id, deal_id, co_investor_id, share_percent, committed_amount) VALUES ($1, $2, $3, 100, 100000)`, [inv, dealId, co]);
    const gpId = (await pool.query(`SELECT gp_id FROM partner.growth_partners WHERE id = $1`, [gp.id])).rows[0].gp_id as string;
    await expect(deletePartners(testDatabaseUrl(), [gpId], { confirm: true, resetNumbering: false })).rejects.toThrow(/Investor \(IRM\) records/);
    expect((await pool.query(`SELECT 1 FROM prm.deals WHERE id = $1`, [dealId])).rowCount).toBe(1);
  });
});
