import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { STRONG_PASSWORD, cookieHeader, createStaff, createTestApp, loginStaff, uniqueMobile } from './helpers';
import { testDatabaseUrl, testPool } from './test-db';
import { PG_POOL } from '../src/database/database.module';

/**
 * Production runs the API as a least-privilege database login (member of sgk_app_role, TS §37). The other suites run as
 * the test superuser, so this one starts the app with that role to prove staff edits need no extra database rights.
 * Regression: changing a staff role (e.g. to Sub Admin) failed in production with "Something went wrong" because the
 * code deleted the old role row and sgk_app_role has no DELETE on identity.staff_user_roles (2026-12-11).
 */
describe('Staff management under the production database role', () => {
  let app: INestApplication;
  let pool: Pool;
  let jar: Record<string, string>;
  const saved = process.env.TEST_DATABASE_URL;

  beforeAll(async () => {
    pool = testPool();
    const admin = await createStaff(pool, 'ADMIN');
    const url = testDatabaseUrl();
    process.env.TEST_DATABASE_URL = `${url}${url.includes('?') ? '&' : '?'}options=${encodeURIComponent('-c role=sgk_app_role')}`;
    app = await createTestApp();
    process.env.TEST_DATABASE_URL = saved;
    jar = await loginStaff(app, admin.email);
  });
  afterAll(async () => {
    process.env.TEST_DATABASE_URL = saved;
    await app.close();
    await pool.end();
  });

  it('really runs as sgk_app_role', async () => {
    const db = await (app.get<Pool>(PG_POOL)).query('SELECT current_user AS u, pg_has_role(current_user, \'sgk_app_role\', \'MEMBER\') AS m');
    expect(db.rows[0].m).toBe(true);
    await expect((app.get<Pool>(PG_POOL)).query('DELETE FROM identity.staff_user_roles WHERE false')).rejects.toThrow(/permission denied/);
  });

  it.each([['RECEPTION', 'SUB_ADMIN'], ['MD', 'SUB_ADMIN'], ['SUB_ADMIN', 'BDM'], ['BDM', 'RECEPTION']])('changes %s to %s', async (from, to) => {
    const mobile = uniqueMobile();
    const http = () => request(app.getHttpServer());
    const c = await http().post('/api/v1/admin/staff').set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf)
      .send({ fullName: 'Role Change', email: `rc.${Date.now()}.${from}@sgk.test`, password: STRONG_PASSWORD, role: from, mobile });
    expect(c.status).toBe(201);
    const r = await http().patch(`/api/v1/admin/staff/${c.body.id}`).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf)
      .send({ fullName: 'Role Change', mobile, role: to, subAdminAccess: false });
    expect([r.status, r.body.role]).toEqual([200, to]);
    const rows = await pool.query('SELECT count(*)::int AS n FROM identity.staff_user_roles WHERE staff_user_id = $1', [c.body.id]);
    expect(rows.rows[0].n).toBe(1);
  });

  it('Admin deletes a staff account: gone from the list, cannot sign in, email and mobile reusable, history kept', async () => {
    const http = () => request(app.getHttpServer());
    const as = (r: request.Test) => r.set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf);
    const mobile = uniqueMobile();
    const email = `del.${Date.now()}@sgk.test`;
    const c = await as(http().post('/api/v1/admin/staff')).send({ fullName: 'To Delete', email, password: STRONG_PASSWORD, role: 'SUB_ADMIN', mobile });
    expect(c.status).toBe(201);
    const victimJar = await loginStaff(app, email);

    const d = await as(http().delete(`/api/v1/admin/staff/${c.body.id}`));
    expect([d.status, d.body]).toEqual([200, { deleted: true }]);
    const list = await as(http().get('/api/v1/admin/staff'));
    expect(list.body.items.map((x: { id: string }) => x.id)).not.toContain(c.body.id);
    expect((await http().get('/api/v1/auth/me').set('Cookie', cookieHeader(victimJar))).status).toBe(401);
    expect((await http().post('/api/v1/auth/staff/login').send({ login: email, password: STRONG_PASSWORD })).status).toBe(401);
    expect((await as(http().delete(`/api/v1/admin/staff/${c.body.id}`))).status).toBe(404);
    expect((await as(http().patch(`/api/v1/admin/staff/${c.body.id}`)).send({ isActive: true })).status).toBe(404);

    // The row (and so its history) is still there, with its name; the audit keeps the original details.
    const row = (await pool.query('SELECT full_name, mobile_e164, deleted_at FROM identity.staff_users WHERE id = $1', [c.body.id])).rows[0];
    expect(row).toMatchObject({ full_name: 'To Delete', mobile_e164: null });
    expect(row.deleted_at).not.toBeNull();
    const audit = (await pool.query(`SELECT before_state AS before FROM platform.audit_events WHERE action = 'STAFF_DELETED' AND entity_id = $1`, [c.body.id])).rows[0];
    expect(audit.before).toMatchObject({ email, mobile: `+91${mobile}`, role: 'SUB_ADMIN' });

    // Same email and mobile can be used again.
    const again = await as(http().post('/api/v1/admin/staff')).send({ fullName: 'New Person', email, password: STRONG_PASSWORD, role: 'MD', mobile });
    expect(again.status).toBe(201);
  });

  it('Admin accounts cannot be deleted', async () => {
    const other = await createStaff(pool, 'ADMIN');
    const r = await request(app.getHttpServer()).delete(`/api/v1/admin/staff/${other.id}`).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf);
    expect(r.status).toBe(403);
  });
  it('Admin ticks and unticks PRM actions, and changes PRM settings, with the production role (GP PRM 0049)', async () => {
    const http = () => request(app.getHttpServer());
    const as = (r: request.Test) => r.set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf);
    const staff = await createStaff(pool, 'RECEPTION');
    const on = await as(http().patch(`/api/v1/admin/staff/${staff.id}`)).send({ prmPermissions: ['prm.kyc.verify', 'prm.close'] });
    expect([on.status, on.body.prmPermissions]).toEqual([200, ['prm.view', 'prm.kyc.verify', 'prm.close']]);
    const off = await as(http().patch(`/api/v1/admin/staff/${staff.id}`)).send({ prmPermissions: ['prm.view'] });
    expect([off.status, off.body.prmPermissions]).toEqual([200, ['prm.view']]);
    const office = await as(http().post('/api/v1/admin/prm/settings/offices')).send({ name: `LP office ${Date.now()}`, address: '1, Residency Road, Bengaluru' });
    expect(office.status).toBe(201);
    expect((await as(http().patch(`/api/v1/admin/prm/settings/offices/${office.body.id}`)).send({ isActive: false })).status).toBe(200);
    expect((await as(http().put('/api/v1/admin/prm/settings/tds')).send({ tdsPercent: 2 })).status).toBe(200);
    expect((await as(http().post('/api/v1/admin/prm/settings/slabs')).send({ dealType: 'GPI', minValueRupees: 900_000_000_000, maxValueRupees: null, percent: 2 })).status).toBe(201);
  });
});
