import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { authenticator } from 'otplib';
import { STRONG_PASSWORD, absorb, cookieHeader, createStaff, createTestApp, loginStaff, uniqueMobile } from './helpers';
import { testPool } from './test-db';

/** Sub Admin (migration 0046–0047): created only by Admin, logs in with mobile number + password + authenticator. */
describe('Sub Admin', () => {
  let app: INestApplication;
  let pool: Pool;
  let adminJar: Record<string, string>;
  const http = () => request(app.getHttpServer());
  const asAdmin = (method: 'post' | 'patch' | 'get', url: string) =>
    http()[method](url).set('Cookie', cookieHeader(adminJar)).set('X-CSRF-Token', adminJar.sgk_csrf);
  const newStaff = (body: Record<string, unknown>) => asAdmin('post', '/api/v1/admin/staff').send({
    fullName: 'Test Person', email: `sa.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@sgk.test`, password: STRONG_PASSWORD, ...body,
  });

  /** Mobile + password, then the authenticator set-up and code. */
  async function loginWithMobile(mobile: string): Promise<Record<string, string>> {
    const jar: Record<string, string> = {};
    const res = await http().post('/api/v1/auth/staff/login').send({ login: mobile, password: STRONG_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.secondFactorRequired).toBe(true);
    absorb(jar, res);
    const setup = await http().post('/api/v1/auth/staff/second-factor/setup').set('Cookie', cookieHeader(jar));
    expect(setup.status).toBe(200);
    const done = await http().post('/api/v1/auth/staff/second-factor').set('Cookie', cookieHeader(jar))
      .send({ code: authenticator.generate(setup.body.secret) });
    expect(done.status).toBe(200);
    return absorb(jar, done);
  }
  const me = async (jar: Record<string, string>) => (await http().get('/api/v1/auth/me').set('Cookie', cookieHeader(jar))).body;

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    adminJar = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('needs a mobile number, then logs in with it and the authenticator', async () => {
    const noMobile = await newStaff({ role: 'SUB_ADMIN' });
    expect(noMobile.status).toBe(400);
    expect(noMobile.body.error.details.fields.mobile).toMatch(/mobile number is required/);

    const mobile = uniqueMobile();
    const created = await newStaff({ role: 'SUB_ADMIN', mobile });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ role: 'SUB_ADMIN', subAdminAccess: false, secondFactorRequired: true, mobile: `+91${mobile}` });

    const jar = await loginWithMobile(mobile);
    const m = await me(jar);
    expect(m.role).toBe('SUB_ADMIN');
    expect(m.permissions).toContain('booking.confirm');
    expect(m.permissions).not.toContain('staff.manage');
    expect(m.permissions).not.toContain('settings.manage');
    expect(m.permissions).not.toContain('audit.view');

    // Cannot create staff (so cannot create other Sub Admins), deactivate anyone, or change settings.
    const call = (method: 'post' | 'patch' | 'put' | 'get', url: string) => http()[method](url).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf);
    expect((await call('post', '/api/v1/admin/staff').send({})).status).toBe(403);
    expect((await call('patch', `/api/v1/admin/staff/${created.body.id}`).send({ isActive: false })).status).toBe(403);
    expect((await call('put', '/api/v1/admin/settings').send({})).status).toBe(403);
    expect((await call('get', '/api/v1/admin/audit')).status).toBe(403);
    expect((await call('get', '/api/v1/admin/bookings')).status).toBe(200);
  });

  it('a wrong or unknown mobile number gets the same answer as a wrong email', async () => {
    const res = await http().post('/api/v1/auth/staff/login').send({ login: '12345', password: STRONG_PASSWORD });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('an MD with Sub Admin access keeps MD decisions and gains the Sub Admin tools; removing it signs them out', async () => {
    const recep = await newStaff({ role: 'RECEPTION', subAdminAccess: true, mobile: uniqueMobile() });
    expect(recep.status).toBe(400);
    expect(recep.body.error.details.fields.subAdminAccess).toBeDefined();

    const mobile = uniqueMobile();
    const md = await newStaff({ role: 'MD', subAdminAccess: true, mobile });
    expect(md.status).toBe(201);
    expect(md.body).toMatchObject({ role: 'MD', subAdminAccess: true, secondFactorRequired: true });

    const jar = await loginWithMobile(mobile);
    const m = await me(jar);
    expect(m).toMatchObject({ role: 'MD', subAdminAccess: true });
    expect(m.permissions).toEqual(expect.arrayContaining(['leadership.md.decide', 'booking.view.routed', 'booking.confirm', 'partner.activate']));
    expect(m.permissions).not.toContain('staff.manage');
    expect((await http().get('/api/v1/leadership/requests').set('Cookie', cookieHeader(jar))).status).not.toBe(403);

    const off = await asAdmin('patch', `/api/v1/admin/staff/${md.body.id}`).send({ subAdminAccess: false });
    expect(off.status).toBe(200);
    expect(off.body.subAdminAccess).toBe(false);
    expect((await http().get('/api/v1/auth/me').set('Cookie', cookieHeader(jar))).status).toBe(401);
    const audit = await pool.query(`SELECT action FROM platform.audit_events WHERE entity_id = $1 ORDER BY occurred_at`, [md.body.id]);
    expect(audit.rows.map((r) => r.action)).toContain('STAFF_SUB_ADMIN_ACCESS_CHANGED');
  });

  it('changing an MD with Sub Admin access to Reception drops the access', async () => {
    const md = await newStaff({ role: 'MD', subAdminAccess: true, mobile: uniqueMobile() });
    const res = await asAdmin('patch', `/api/v1/admin/staff/${md.body.id}`).send({ role: 'RECEPTION' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ role: 'RECEPTION', subAdminAccess: false, secondFactorRequired: false });
  });

  /** Mobile number only (no password), then the authenticator code. */
  async function mobileOnly(mobile: string, code: () => string) {
    const jar: Record<string, string> = {};
    const res = await http().post('/api/v1/auth/staff/login').send({ login: mobile });
    absorb(jar, res);
    const done = await http().post('/api/v1/auth/staff/second-factor').set('Cookie', cookieHeader(jar)).send({ code: code() });
    return { res, done, jar: absorb(jar, done) };
  }

  it('after the first login, a Sub Admin signs in with mobile number + authenticator code only', async () => {
    const mobile = uniqueMobile();
    await newStaff({ role: 'SUB_ADMIN', mobile });

    // Before the authenticator is set up: same answer as any number, set-up refused, code refused.
    const early = await http().post('/api/v1/auth/staff/login').send({ login: mobile });
    expect(early.status).toBe(200);
    expect(early.body).toEqual({ secondFactorRequired: true, enrolmentRequired: false });
    const ej: Record<string, string> = {};
    absorb(ej, early);
    expect((await http().post('/api/v1/auth/staff/second-factor/setup').set('Cookie', cookieHeader(ej))).status).toBe(403);
    expect((await http().post('/api/v1/auth/staff/second-factor').set('Cookie', cookieHeader(ej)).send({ code: '123456' })).body.error.code).toBe('OTP_INVALID');

    // First login with the password sets up the authenticator.
    const jar0: Record<string, string> = {};
    const first = await http().post('/api/v1/auth/staff/login').send({ login: mobile, password: STRONG_PASSWORD });
    absorb(jar0, first);
    const setup = await http().post('/api/v1/auth/staff/second-factor/setup').set('Cookie', cookieHeader(jar0));
    const secret = setup.body.secret as string;
    expect((await http().post('/api/v1/auth/staff/second-factor').set('Cookie', cookieHeader(jar0)).send({ code: authenticator.generate(secret) })).status).toBe(200);

    // Now: mobile + code, no password.
    const ok = await mobileOnly(mobile, () => authenticator.generate(secret));
    expect(ok.res.body).toEqual({ secondFactorRequired: true, enrolmentRequired: false });
    expect(ok.done.status).toBe(200);
    expect((await me(ok.jar)).role).toBe('SUB_ADMIN');
    const wrong = await mobileOnly(mobile, () => '000000');
    expect(wrong.done.body.error.code).toBe('OTP_INVALID');
  });

  it('Admin resets the authenticator after a phone change: signed out, old code refused, password sign-in sets up a new one', async () => {
    const mobile = uniqueMobile();
    const { id } = (await newStaff({ role: 'SUB_ADMIN', mobile })).body;
    const jar = await loginWithMobile(mobile);
    const reset = (who: Record<string, string>, target: string) => http().post(`/api/v1/admin/staff/${target}/reset-authenticator`)
      .set('Cookie', cookieHeader(who)).set('X-CSRF-Token', who.sgk_csrf);

    expect((await reset(jar, id)).status).toBe(403); // a Sub Admin cannot
    expect((await reset(adminJar, (await createStaff(pool, 'ADMIN')).id)).status).toBe(403); // Admin accounts: server only
    await pool.query(`UPDATE identity.staff_users SET failed_login_count = 5, locked_until = now() + interval '10 minutes' WHERE id = $1`, [id]);

    const r = await reset(adminJar, id);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id, secondFactorRequired: true, secondFactorEnrolled: false });
    expect((await http().get('/api/v1/auth/me').set('Cookie', cookieHeader(jar))).status).toBe(401);
    expect((await mobileOnly(mobile, () => '123456')).done.body.error.code).toBe('OTP_INVALID'); // the password is needed again

    const again = await http().post('/api/v1/auth/staff/login').send({ login: mobile, password: STRONG_PASSWORD });
    expect(again.body).toEqual({ secondFactorRequired: true, enrolmentRequired: true });
    expect((await me(await loginWithMobile(mobile))).role).toBe('SUB_ADMIN');
    const audit = await pool.query(`SELECT 1 FROM platform.audit_events WHERE entity_id = $1 AND action = 'STAFF_AUTHENTICATOR_RESET'`, [id]);
    expect(audit.rowCount).toBe(1);
  });

  it('mobile-only sign-in is refused for unknown numbers and for staff without Sub Admin access', async () => {
    const unknown = await mobileOnly(uniqueMobile(), () => '123456');
    expect(unknown.res.body).toEqual({ secondFactorRequired: true, enrolmentRequired: false });
    expect(unknown.done.body.error.code).toBe('OTP_INVALID');

    const mobile = uniqueMobile();
    const md = await newStaff({ role: 'MD', mobile });
    const enrolled = await loginWithMobile(mobile); // password + set-up works as before
    expect((await me(enrolled)).role).toBe('MD');
    const secret = authenticator.generateSecret(); // any code: the MD has no Sub Admin access
    const r = await mobileOnly(mobile, () => authenticator.generate(secret));
    expect(r.done.body.error.code).toBe('OTP_INVALID');
    expect(md.status).toBe(201);
  });

  it('a Sub Admin account cannot lose its mobile number', async () => {
    const sa = await newStaff({ role: 'SUB_ADMIN', mobile: uniqueMobile() });
    const res = await asAdmin('patch', `/api/v1/admin/staff/${sa.body.id}`).send({ mobile: '' });
    expect(res.status).toBe(400);
    expect(res.body.error.details.fields.mobile).toBeDefined();
  });
});
