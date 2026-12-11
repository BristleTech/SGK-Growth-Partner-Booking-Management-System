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
});
