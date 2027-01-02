import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { absorb, createPartner, createStaff, createTestApp, loginPartner, loginStaff, uniqueMobile, Jar } from './helpers';
import { A, patch } from './ops-helpers';
import { testPool } from './test-db';

/** The look-only demo login for app store reviewers (0074), on the production least-privilege database role. */
describe('Demo login', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  const MOBILE = '6000000000';
  const saved = process.env.TEST_APP_DB_ROLE;
  const http = () => request(app.getHttpServer());
  const noWait = () => pool.query('DELETE FROM identity.otp_challenges WHERE mobile_e164 = $1', [`+91${MOBILE}`]);

  async function signIn(code: string) {
    await noWait();
    const r = await http().post('/api/v1/auth/gp/request-otp').send({ mobile: MOBILE });
    expect(r.status).toBe(200);
    const res = await http().post('/api/v1/auth/gp/verify-otp').send({ challengeId: r.body.challengeId, code });
    return { res, jar: res.status === 200 ? absorb({}, res) : {} as Jar };
  }

  beforeAll(async () => {
    process.env.TEST_APP_DB_ROLE = 'sgk_app_role';
    app = await createTestApp();
    if (saved === undefined) delete process.env.TEST_APP_DB_ROLE; else process.env.TEST_APP_DB_ROLE = saved;
    pool = testPool();
    admin = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
  });
  afterAll(async () => {
    await A(app, admin).del('/api/v1/admin/demo-login');
    await app.close();
    await pool.end();
  });

  it('is off until Admin turns it on; no other role can', async () => {
    await A(app, admin).del('/api/v1/admin/demo-login'); // another test file may have switched it on in the shared database
    expect((await A(app, admin).get('/api/v1/admin/demo-login')).body).toEqual({ on: false, mobile: MOBILE, expiresAt: null });
    expect((await signIn('123456')).res.status).toBe(401);
    for (const role of ['SUB_ADMIN', 'MD', 'RECEPTION'] as const) {
      const jar = await loginStaff(app, (await createStaff(pool, role)).email);
      expect((await A(app, jar).post('/api/v1/admin/demo-login')).status).toBe(403);
    }
  });

  it('the same code works again and again, only for the demo number, and is never stored', async () => {
    const on = (await A(app, admin).post('/api/v1/admin/demo-login')).body;
    expect(on).toMatchObject({ on: true, mobile: MOBILE, code: expect.stringMatching(/^\d{6}$/) });
    expect((await A(app, admin).get('/api/v1/admin/demo-login')).body.code).toBeUndefined();
    expect((await signIn(on.code)).res.status).toBe(200);
    expect((await signIn(on.code)).res.status).toBe(200);
    expect((await signIn(on.code === '000000' ? '000001' : '000000')).res.status).toBe(401);

    const other = uniqueMobile();
    await createPartner(pool, other);
    const r = await http().post('/api/v1/auth/gp/request-otp').send({ mobile: other });
    expect((await http().post('/api/v1/auth/gp/verify-otp').send({ challengeId: r.body.challengeId, code: on.code })).status).toBe(401);
    const row = (await pool.query(`SELECT row_to_json(d)::text || (SELECT json_agg(metadata)::text FROM platform.audit_events WHERE action = 'DEMO_LOGIN_ON') AS j FROM identity.demo_login d`)).rows[0].j;
    expect(row).not.toContain(on.code);
  });

  it('can look around but changes nothing and never sees a real project', async () => {
    const { code } = (await A(app, admin).post('/api/v1/admin/demo-login')).body;
    const { jar } = await signIn(code);
    const p = (await pool.query(`INSERT INTO prm.projects (name, location, project_value, tenure_months, payment_terms, status, published_at, created_by) SELECT 'Real project', 'Hoskote', 1000000, 36, '25% stages', 'PUBLISHED', now(), id FROM identity.staff_users LIMIT 1 RETURNING id`)).rows[0].id;
    try {
      const real = uniqueMobile();
      await createPartner(pool, real);
      expect((await A(app, await loginPartner(app, real)).get('/api/v1/prm/projects')).body.items.map((x: { id: string }) => x.id)).toContain(p);
      expect((await A(app, jar).get('/api/v1/prm/projects')).body).toEqual({ items: [] });
      expect((await A(app, jar).get(`/api/v1/prm/projects/${p}`)).status).toBe(404);
    } finally {
      await pool.query('DELETE FROM prm.projects WHERE id = $1', [p]);
    }
    for (const u of ['/growth-partners/me', '/bookings', '/prm/me', '/prm/deals', '/prm/payments', '/notifications']) expect([u, (await A(app, jar).get(`/api/v1${u}`)).status]).toEqual([u, 200]);
    for (const u of ['/booking-holds', '/bookings', '/prm/gpl', '/prm/gpi', '/prm/me/whatsapp']) {
      const r = await A(app, jar).post(`/api/v1${u}`, {});
      expect([u, r.status, r.body.error.code]).toEqual([u, 403, 'DEMO_ACCOUNT']);
    }
    expect((await patch(app, jar, '/api/v1/growth-partners/me', { company: 'X' })).status).toBe(403);
    expect((await A(app, jar).get('/api/v1/admin/partners')).status).not.toBe(200);
    expect((await A(app, jar).post('/api/v1/auth/logout')).status).toBe(204);
  });

  it('a new code, the 30-day limit and switching off each end the old sign-in at once; it cannot be deleted', async () => {
    const a = (await A(app, admin).post('/api/v1/admin/demo-login')).body;
    const one = (await signIn(a.code)).jar;
    const b = (await A(app, admin).post('/api/v1/admin/demo-login')).body;
    expect((await A(app, one).get('/api/v1/auth/me')).status).toBe(401);
    if (a.code !== b.code) expect((await signIn(a.code)).res.status).toBe(401);

    const two = (await signIn(b.code)).jar;
    await pool.query(`UPDATE identity.demo_login SET expires_at = now() - interval '1 second'`);
    expect((await A(app, two).get('/api/v1/auth/me')).status).toBe(401);
    expect((await signIn(b.code)).res.status).toBe(401);

    const c = (await A(app, admin).post('/api/v1/admin/demo-login')).body;
    const three = (await signIn(c.code)).jar;
    const id = (await pool.query('SELECT id FROM partner.growth_partners WHERE is_demo')).rows[0].id;
    expect((await A(app, admin).del(`/api/v1/admin/growth-partners/${id}`)).status).toBe(409);
    expect((await A(app, admin).del('/api/v1/admin/demo-login')).body).toMatchObject({ on: false, expiresAt: null });
    expect((await A(app, three).get('/api/v1/auth/me')).status).toBe(401);
    expect((await signIn(c.code)).res.status).toBe(401);
  });
});
