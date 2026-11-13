import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { Jar, STRONG_PASSWORD, cookieHeader, createStaff, createTestApp, loginStaff } from './helpers';
import { testPool } from './test-db';

describe('Staff change their own password', () => {
  let app: INestApplication;
  let pool: Pool;
  const http = () => request(app.getHttpServer());
  const change = (jar: Jar, body: object) =>
    http().post('/api/v1/auth/staff/change-password').set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(body);

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('checks the current password and the new one, then changes it and signs out the other sessions only', async () => {
    const a = await createStaff(pool, 'ADMIN');
    const here = await loginStaff(app, a.email);
    const elsewhere = await loginStaff(app, a.email);

    const wrong = await change(here, { currentPassword: 'not-my-password', newPassword: 'A-brand-new-password' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.details.fields.currentPassword).toMatch(/incorrect/);

    const short = await change(here, { currentPassword: STRONG_PASSWORD, newPassword: 'short' });
    expect(short.body.error.details.fields.newPassword).toMatch(/12 characters/);

    const same = await change(here, { currentPassword: STRONG_PASSWORD, newPassword: STRONG_PASSWORD });
    expect(same.body.error.details.fields.newPassword).toMatch(/different/);

    const ok = await change(here, { currentPassword: STRONG_PASSWORD, newPassword: 'A-brand-new-password' });
    expect(ok.status).toBe(204);

    expect((await http().get('/api/v1/auth/me').set('Cookie', cookieHeader(here))).status).toBe(200);
    expect((await http().get('/api/v1/auth/me').set('Cookie', cookieHeader(elsewhere))).status).toBe(401);

    const oldPw = await http().post('/api/v1/auth/staff/login').send({ email: a.email, password: STRONG_PASSWORD });
    expect(oldPw.status).toBe(401);
    const newPw = await http().post('/api/v1/auth/staff/login').send({ email: a.email, password: 'A-brand-new-password' });
    expect(newPw.status).toBe(200);

    const { rows } = await pool.query(`SELECT category FROM platform.audit_events WHERE entity_id = $1 AND action = 'STAFF_PASSWORD_CHANGED'`, [a.id]);
    expect(rows.map((r) => r.category)).toEqual(['SECURITY']);
  });

  it('refuses without a staff session or without the CSRF header', async () => {
    expect((await http().post('/api/v1/auth/staff/change-password').send({})).status).toBe(401);
    const r = await createStaff(pool, 'RECEPTION');
    const jar = await loginStaff(app, r.email);
    const noCsrf = await http().post('/api/v1/auth/staff/change-password').set('Cookie', cookieHeader(jar)).send({ currentPassword: STRONG_PASSWORD, newPassword: 'A-brand-new-password' });
    expect(noCsrf.status).toBe(403);
  });
});
