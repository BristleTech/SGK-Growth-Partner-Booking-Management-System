import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { register } from './fixtures';
import { cookieHeader, createStaff, createTestApp, loginStaff, Jar } from './helpers';
import { testPool } from './test-db';

describe('Phase 3 — Admin review, KYC viewing, activation and rejection', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  let adminId: string;
  const staffJars: Record<string, Jar> = {};
  const http = () => request(app.getHttpServer());
  const as = (jar: Jar) => ({
    get: (u: string) => http().get(u).set('Cookie', cookieHeader(jar)),
    post: (u: string, body: object = {}) => http().post(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(body),
  });

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    const a = await createStaff(pool, 'ADMIN');
    adminId = a.id;
    admin = await loginStaff(app, a.email);
    for (const role of ['RECEPTION', 'MD', 'CEO', 'BDM']) staffJars[role] = await loginStaff(app, (await createStaff(pool, role)).email);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('lets only Admin see the Growth Partners list and details (TS §24)', async () => {
    const { res, jar } = await register(app);
    const id = res.body.partner.id;
    for (const role of Object.keys(staffJars)) {
      expect([role, (await as(staffJars[role]).get('/api/v1/admin/growth-partners')).status]).toEqual([role, 403]);
      expect([role, (await as(staffJars[role]).get(`/api/v1/admin/growth-partners/${id}`)).status]).toEqual([role, 403]);
    }
    expect((await as(jar).get('/api/v1/admin/growth-partners')).status).toBe(403);
    const list = await as(admin).get('/api/v1/admin/growth-partners?status=PENDING_ACTIVATION');
    expect(list.status).toBe(200);
    expect(list.body.items.every((p: { status: string }) => p.status === 'PENDING_ACTIVATION')).toBe(true);
    expect(Object.keys(list.body.statusCounts)).toEqual(['PENDING_ACTIVATION', 'ACTIVE', 'REJECTED', 'DEACTIVATED']); // DEACTIVATED: 0056
  });

  it('searches by name, mobile and GP ID, and filters by category', async () => {
    const { res, mobile } = await register(app, { fields: { fullName: 'Zebulon Searchable', categoryId: '15' } });
    const byName = await as(admin).get('/api/v1/admin/growth-partners?q=zebulon');
    expect(byName.body.items.map((p: { id: string }) => p.id)).toContain(res.body.partner.id);
    const byMobile = await as(admin).get(`/api/v1/admin/growth-partners?q=${mobile.slice(-6)}`);
    expect(byMobile.body.items.map((p: { id: string }) => p.id)).toContain(res.body.partner.id);
    const byCat = await as(admin).get('/api/v1/admin/growth-partners?categoryId=15');
    expect(byCat.body.items.every((p: { categoryId: number }) => p.categoryId === 15)).toBe(true);
  });

  it('opens KYC only for Admin, as a short-lived view-only link, and audits every view (AC-22, P3-17)', async () => {
    const { res, jar } = await register(app);
    const id = res.body.partner.id;
    const detail = await as(admin).get(`/api/v1/admin/growth-partners/${id}`);
    expect(JSON.stringify(detail.body)).not.toMatch(/storage_key/);
    const doc = detail.body.kycDocuments.find((d: { documentType: string }) => d.documentType === 'AADHAAR');
    const url = `/api/v1/admin/growth-partners/${id}/kyc/${doc.id}/url`;
    for (const role of Object.keys(staffJars)) expect([role, (await as(staffJars[role]).get(url)).status]).toEqual([role, 403]);
    expect((await as(jar).get(url)).status).toBe(403);
    const link = await as(admin).get(url);
    expect(link.status).toBe(200);
    const file = await http().get(link.body.url);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['content-disposition']).toBe('inline');
    expect(file.headers['cache-control']).toMatch(/no-store/);
    expect(file.body.toString()).toMatch(/^%PDF-/);
    const tampered = await http().get(link.body.url.slice(0, -3) + 'abc');
    expect(tampered.status).toBe(404);
    const realNow = Date.now;
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 6 * 60 * 1000);
    try {
      expect((await http().get(link.body.url)).status).toBe(404); // expired after 5 minutes
    } finally {
      jest.restoreAllMocks();
    }
    const audit = await pool.query(`SELECT actor_id, category FROM platform.audit_events WHERE action = 'KYC_ACCESSED' AND entity_id = $1`, [doc.id]);
    expect(audit.rows).toEqual([{ actor_id: adminId, category: 'BUSINESS' }]);
  });

  it('activates only with the confirmation tick and at least 2 current document types (AC-01)', async () => {
    const { res } = await register(app);
    const id = res.body.partner.id;
    expect((await as(admin).post(`/api/v1/admin/growth-partners/${id}/activate`, {})).body.error.code).toBe('CHECK_NOT_CONFIRMED');
    await pool.query(`UPDATE partner.kyc_documents SET is_current = false WHERE growth_partner_id = $1 AND document_type = 'PAN'`, [id]);
    expect((await as(admin).post(`/api/v1/admin/growth-partners/${id}/activate`, { checked: true })).body.error.code).toBe('KYC_MINIMUM_NOT_MET');
    expect((await as(staffJars.MD).post(`/api/v1/admin/growth-partners/${id}/activate`, { checked: true })).status).toBe(403);
  });

  it('activation issues the next GP ID, marks KYC and current documents Verified, and is audited', async () => {
    const a = await register(app);
    const b = await register(app);
    const r1 = await as(admin).post(`/api/v1/admin/growth-partners/${a.res.body.partner.id}/activate`, { checked: true });
    await pool.query(`SELECT nextval('partner.gp_number_seq')`); // a skipped number is allowed (C22)
    const r2 = await as(admin).post(`/api/v1/admin/growth-partners/${b.res.body.partner.id}/activate`, { checked: true });
    expect(r1.body).toMatchObject({ status: 'ACTIVE', kycStatus: 'VERIFIED' });
    expect(r1.body.gpId).toMatch(/^SGP-GP-\d{6}$/);
    const n1 = Number(r1.body.gpId.slice(7));
    expect(Number(r2.body.gpId.slice(7))).toBe(n1 + 2);
    const docs = (await pool.query('SELECT DISTINCT verification_status FROM partner.kyc_documents WHERE growth_partner_id = $1 AND is_current', [a.res.body.partner.id])).rows;
    expect(docs).toEqual([{ verification_status: 'VERIFIED' }]);
    const me = await http().get('/api/v1/growth-partners/me').set('Cookie', cookieHeader(a.jar));
    expect(me.body).toMatchObject({ status: 'ACTIVE', gpId: r1.body.gpId, kycStatus: 'VERIFIED' });
    expect((await as(admin).post(`/api/v1/admin/growth-partners/${a.res.body.partner.id}/activate`, { checked: true })).body.error.code).toBe('INVALID_STATE_TRANSITION');
    const audit = await pool.query(`SELECT after_state FROM platform.audit_events WHERE action = 'PARTNER_ACTIVATED' AND entity_id = $1`, [a.res.body.partner.id]);
    expect(audit.rows[0].after_state.gpId).toBe(r1.body.gpId);
  });

  it('lets the Admin choose the GP ID number; a used number is refused and the automatic line skips chosen ones', async () => {
    const a = await register(app);
    const b = await register(app);
    const c = await register(app);
    const detail = await as(admin).get(`/api/v1/admin/growth-partners/${a.res.body.partner.id}`);
    const next = detail.body.nextGpNumber as number;
    expect(next).toBeGreaterThan(0);
    // Admin gives partner A the number that is next in line, and partner B the one after it.
    expect((await as(admin).post(`/api/v1/admin/growth-partners/${a.res.body.partner.id}/activate`, { checked: true, gpNumber: String(next) })).body.gpId)
      .toBe(`SGP-GP-${String(next).padStart(6, '0')}`);
    expect((await as(admin).post(`/api/v1/admin/growth-partners/${b.res.body.partner.id}/activate`, { checked: true, gpNumber: next })).body.error.code)
      .toBe('GP_NUMBER_TAKEN');
    expect((await as(admin).post(`/api/v1/admin/growth-partners/${b.res.body.partner.id}/activate`, { checked: true, gpNumber: '0' })).body.error.code)
      .toBe('VALIDATION_FAILED');
    expect((await as(admin).post(`/api/v1/admin/growth-partners/${b.res.body.partner.id}/activate`, { checked: true, gpNumber: next + 1 })).body.gpId)
      .toBe(`SGP-GP-${String(next + 1).padStart(6, '0')}`);
    // Left empty: the automatic line passes over both chosen numbers.
    const auto = await as(admin).post(`/api/v1/admin/growth-partners/${c.res.body.partner.id}/activate`, { checked: true });
    expect(Number(auto.body.gpId.slice(7))).toBeGreaterThan(next + 1);
  });

  it('gives exactly one GP ID when two Admins activate at the same moment', async () => {
    const { res } = await register(app);
    const id = res.body.partner.id;
    const second = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
    const [x, y] = await Promise.all([
      as(admin).post(`/api/v1/admin/growth-partners/${id}/activate`, { checked: true }),
      as(second).post(`/api/v1/admin/growth-partners/${id}/activate`, { checked: true }),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    const p = (await pool.query('SELECT gp_id FROM partner.growth_partners WHERE id = $1', [id])).rows[0];
    expect(p.gp_id).toBe((x.status === 200 ? x : y).body.gpId);
  });

  it('rejects only with a reason from the approved list; the partner sees it; no GP ID (P3-3)', async () => {
    const reasons = await as(admin).get('/api/v1/reference-options/KYC_REJECTION_REASON');
    expect(reasons.body.map((r: { label: string }) => r.label)).toEqual([
      'Document unclear or unreadable', 'Details do not match', 'Profile picture not acceptable', 'Other',
    ]);
    const { res, jar } = await register(app);
    const id = res.body.partner.id;
    expect((await as(jar).get('/api/v1/reference-options/KYC_REJECTION_REASON')).status).toBe(403);
    expect((await as(admin).post(`/api/v1/admin/growth-partners/${id}/reject`, {})).body.error.code).toBe('REASON_REQUIRED');
    const r = await as(admin).post(`/api/v1/admin/growth-partners/${id}/reject`, { reasonCode: 'DETAILS_DO_NOT_MATCH', note: 'PAN name differs' });
    expect(r.body).toEqual({ status: 'REJECTED', kycStatus: 'REJECTED', rejectionReason: 'Details do not match — PAN name differs' });
    const me = await http().get('/api/v1/growth-partners/me').set('Cookie', cookieHeader(jar));
    expect(me.body).toMatchObject({ status: 'REJECTED', gpId: null, rejectionReason: 'Details do not match — PAN name differs', canResubmit: true });
    expect((await as(admin).post(`/api/v1/admin/growth-partners/${id}/reject`, { reasonCode: 'OTHER' })).body.error.code).toBe('INVALID_STATE_TRANSITION');
    expect((await as(admin).post(`/api/v1/admin/growth-partners/${id}/activate`, { checked: true })).body.error.code).toBe('INVALID_STATE_TRANSITION');
  });
});
