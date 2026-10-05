import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { authenticator } from 'otplib';
import { STRONG_PASSWORD, absorb, cookieHeader, createStaff, createTestApp, loginStaff, setCookies } from './helpers';
import { testPool } from './test-db';

describe('Phase 2 — staff login and authenticator second factor', () => {
  let app: INestApplication;
  let pool: Pool;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('logs Reception in with email and password only (no second factor, C11)', async () => {
    const r = await createStaff(pool, 'RECEPTION');
    const res = await http().post('/api/v1/auth/staff/login').send({ email: r.email, password: STRONG_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.secondFactorRequired).toBe(false);
    const me = await http().get('/api/v1/auth/me').set('Cookie', cookieHeader(absorb({}, res)));
    expect(me.body).toMatchObject({ actorType: 'STAFF', role: 'RECEPTION', permissions: ['booking.no_show', 'checkin.create', 'meeting.complete'] }); // R2 (Phase 10)
  });

  it.each(['ADMIN', 'MD', 'CEO', 'BDM'])('requires the authenticator app for %s (C11)', async (role) => {
    const s = await createStaff(pool, role);
    const res = await http().post('/api/v1/auth/staff/login').send({ email: s.email, password: STRONG_PASSWORD });
    expect(res.body).toEqual({ secondFactorRequired: true, enrolmentRequired: true });
    expect(setCookies(res).some((c) => c.startsWith('sgk_at='))).toBe(false); // no session yet
  });

  it('enrols the authenticator, rejects a wrong code, then signs in; next time only the code is needed', async () => {
    const a = await createStaff(pool, 'ADMIN');
    const jar = absorb({}, await http().post('/api/v1/auth/staff/login').send({ email: a.email, password: STRONG_PASSWORD }));
    const setup = await http().post('/api/v1/auth/staff/second-factor/setup').set('Cookie', cookieHeader(jar));
    expect(setup.status).toBe(200);
    expect(setup.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    const stored = await pool.query('SELECT totp_secret_encrypted FROM identity.staff_users WHERE id = $1', [a.id]);
    expect(stored.rows[0].totp_secret_encrypted.toString('latin1')).not.toContain(setup.body.secret);

    const wrong = await http().post('/api/v1/auth/staff/second-factor').set('Cookie', cookieHeader(jar)).send({ code: '000000' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('OTP_INVALID');

    const ok = await http().post('/api/v1/auth/staff/second-factor').set('Cookie', cookieHeader(jar)).send({ code: authenticator.generate(setup.body.secret) });
    expect(ok.status).toBe(200);
    expect(ok.body.staff).toMatchObject({ role: 'ADMIN' });

    const again = await http().post('/api/v1/auth/staff/login').send({ email: a.email, password: STRONG_PASSWORD });
    expect(again.body).toEqual({ secondFactorRequired: true, enrolmentRequired: false });
    const reSetup = await http().post('/api/v1/auth/staff/second-factor/setup').set('Cookie', cookieHeader(absorb({}, again)));
    expect(reSetup.status).toBe(403); // cannot replace an enrolled authenticator from the login screen
  });

  it('refuses the second-factor step without a correct password first', async () => {
    const res = await http().post('/api/v1/auth/staff/second-factor').send({ code: '123456' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('locks a staff account for 30 minutes after 5 failed attempts (P2-4)', async () => {
    const r = await createStaff(pool, 'RECEPTION');
    const codes: string[] = [];
    for (let i = 0; i < 5; i++) {
      codes.push((await http().post('/api/v1/auth/staff/login').send({ email: r.email, password: 'wrong-password-123' })).body.error.code);
    }
    expect(codes).toEqual(['INVALID_CREDENTIALS', 'INVALID_CREDENTIALS', 'INVALID_CREDENTIALS', 'INVALID_CREDENTIALS', 'ACCOUNT_LOCKED']);
    const right = await http().post('/api/v1/auth/staff/login').send({ email: r.email, password: STRONG_PASSWORD });
    expect(right.status).toBe(423);
    const { rows } = await pool.query(`SELECT round(extract(epoch FROM locked_until - now()) / 60) AS mins FROM identity.staff_users WHERE id = $1`, [r.id]);
    expect(Number(rows[0].mins)).toBe(30);
  });

  it('refuses inactive and unknown accounts with the same message', async () => {
    const r = await createStaff(pool, 'RECEPTION', { active: false });
    const inactive = await http().post('/api/v1/auth/staff/login').send({ email: r.email, password: STRONG_PASSWORD });
    const unknown = await http().post('/api/v1/auth/staff/login').send({ email: 'nobody@sgk.test', password: STRONG_PASSWORD });
    expect(inactive.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(unknown.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('stores passwords only as Argon2id hashes', async () => {
    const r = await createStaff(pool, 'RECEPTION');
    const { rows } = await pool.query('SELECT password_hash FROM identity.staff_users WHERE id = $1', [r.id]);
    expect(rows[0].password_hash).toMatch(/^\$argon2id\$/);
    expect(rows[0].password_hash).not.toContain(STRONG_PASSWORD);
    await expect(pool.query(`UPDATE identity.staff_users SET password_hash = 'plain' WHERE id = $1`, [r.id])).rejects.toThrow(/staff_password_is_argon2id/);
  });

  it('records staff logins, failures and lockouts as SECURITY audit events', async () => {
    const m = await createStaff(pool, 'MD');
    await loginStaff(app, m.email);
    const { rows } = await pool.query(
      `SELECT DISTINCT action FROM platform.audit_events WHERE category = 'SECURITY' AND metadata->>'channel' = 'STAFF' ORDER BY action`,
    );
    expect(rows.map((r) => r.action)).toEqual(['ACCOUNT_LOCKED', 'LOGIN_FAILED', 'LOGIN_SUCCEEDED']);
  });
});
