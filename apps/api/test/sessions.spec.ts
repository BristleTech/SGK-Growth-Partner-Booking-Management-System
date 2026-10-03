import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { absorb, cookieHeader, createPartner, createStaff, createTestApp, loginPartner, loginStaff, uniqueMobile } from './helpers';
import { testPool } from './test-db';

describe('Phase 2 — sessions', () => {
  let app: INestApplication;
  let pool: Pool;
  const http = () => request(app.getHttpServer());
  const sessionOf = async (jar: Record<string, string>) => (await http().get('/api/v1/auth/me').set('Cookie', cookieHeader(jar)));

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('refuses requests without a session', async () => {
    const res = await http().get('/api/v1/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('refuses a tampered access token', async () => {
    const r = await createStaff(pool, 'RECEPTION');
    const jar = await loginStaff(app, r.email);
    jar.sgk_at = jar.sgk_at.slice(0, -2) + (jar.sgk_at.endsWith('A') ? 'BB' : 'AA');
    expect((await sessionOf(jar)).status).toBe(401);
  });

  it('gives staff a 12-hour session', async () => {
    const r = await createStaff(pool, 'RECEPTION');
    const res = await http().post('/api/v1/auth/staff/login').send({ email: r.email, password: 'Correct-Horse-42!' });
    const hours = (new Date(res.body.sessionExpiresAt).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(11.9);
    expect(hours).toBeLessThanOrEqual(12);
  });

  it('ends a staff session after 30 minutes of inactivity', async () => {
    const r = await createStaff(pool, 'RECEPTION');
    const jar = await loginStaff(app, r.email);
    expect((await sessionOf(jar)).status).toBe(200);
    await pool.query(`UPDATE identity.sessions SET last_used_at = now() - interval '31 minutes' WHERE subject_id = $1`, [r.id]);
    const res = await sessionOf(jar);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('SESSION_REVOKED');
    const { rows } = await pool.query('SELECT revoke_reason FROM identity.sessions WHERE subject_id = $1', [r.id]);
    expect(rows[0].revoke_reason).toBe('INACTIVITY');
  });

  it('does not apply the 30-minute inactivity limit to partners (30-day session)', async () => {
    const m = uniqueMobile();
    const id = await createPartner(pool, m);
    const jar = await loginPartner(app, m);
    await pool.query(`UPDATE identity.sessions SET last_used_at = now() - interval '3 days' WHERE subject_id = $1`, [id]);
    expect((await sessionOf(jar)).status).toBe(200);
  });

  it('ends any session at its absolute expiry', async () => {
    const r = await createStaff(pool, 'RECEPTION');
    const jar = await loginStaff(app, r.email);
    await pool.query(`UPDATE identity.sessions SET expires_at = now() - interval '1 second' WHERE subject_id = $1`, [r.id]);
    expect((await sessionOf(jar)).status).toBe(401);
  });

  it('rotates the refresh token; the old one stops working; CSRF header required', async () => {
    const r = await createStaff(pool, 'RECEPTION');
    const jar = await loginStaff(app, r.email);
    const noCsrf = await http().post('/api/v1/auth/refresh').set('Cookie', cookieHeader(jar));
    expect(noCsrf.status).toBe(403);
    const old = { ...jar };
    const ok = await http().post('/api/v1/auth/refresh').set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf);
    expect(ok.status).toBe(200);
    absorb(jar, ok);
    expect(jar.sgk_rt).not.toBe(old.sgk_rt);
    const reuse = await http().post('/api/v1/auth/refresh').set('Cookie', cookieHeader(old)).set('X-CSRF-Token', old.sgk_csrf);
    expect(reuse.status).toBe(401);
    expect((await sessionOf(jar)).status).toBe(200);
  });

  it('logs out: the session stops working and a SECURITY LOGOUT event is recorded', async () => {
    const r = await createStaff(pool, 'RECEPTION');
    const jar = await loginStaff(app, r.email);
    const out = await http().post('/api/v1/auth/logout').set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf);
    expect(out.status).toBe(204);
    expect((await sessionOf(jar)).status).toBe(401);
    const { rows } = await pool.query(`SELECT category FROM platform.audit_events WHERE action = 'LOGOUT' AND actor_id = $1`, [r.id]);
    expect(rows).toEqual([{ category: 'SECURITY' }]);
  });
});
