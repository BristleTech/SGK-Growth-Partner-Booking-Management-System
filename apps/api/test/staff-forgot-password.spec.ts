import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { OtpDeliveryService, otpEmailBody } from '../src/auth/otp-delivery';
import { STRONG_PASSWORD, cookieHeader, createStaff, createTestApp, loginStaff } from './helpers';
import { testPool } from './test-db';

describe('Staff "Forgot password" by emailed code', () => {
  let app: INestApplication;
  let pool: Pool;
  let outbox: Map<string, string>;
  const http = () => request(app.getHttpServer());
  const forgot = (email: unknown) => http().post('/api/v1/auth/staff/forgot-password').send({ email });
  const reset = (email: string, code: string, newPassword: string) => http().post('/api/v1/auth/staff/reset-password').send({ email, code, newPassword });
  const codeFor = (email: string) => outbox.get(email.toLowerCase()) as string;
  const backdate = (staffId: string) => pool.query(`UPDATE identity.staff_password_resets SET created_at = created_at - interval '2 minutes' WHERE staff_user_id = $1`, [staffId]);

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    outbox = app.get(OtpDeliveryService).testOutbox;
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('emails a code to the staff address; the code and a new password reset it, clear the lockout and sign out everywhere', async () => {
    const r = await createStaff(pool, 'RECEPTION');
    const jar = await loginStaff(app, r.email);
    await pool.query(`UPDATE identity.staff_users SET failed_login_count = 3, locked_until = now() + interval '20 minutes' WHERE id = $1`, [r.id]);

    const res = await forgot(r.email.toUpperCase());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sent: true });
    const code = codeFor(r.email);
    expect(code).toMatch(/^\d{6}$/);
    expect(app.get(OtpDeliveryService).testDestinations.get(r.email.toLowerCase())).toBe(r.email);
    const stored = await pool.query('SELECT code_hash FROM identity.staff_password_resets WHERE staff_user_id = $1', [r.id]);
    expect(stored.rows[0].code_hash).not.toContain(code);

    const short = await reset(r.email, code, 'short');
    expect(short.body.error.details.fields.newPassword).toMatch(/12 characters/);
    const wrong = await reset(r.email, code === '000000' ? '111111' : '000000', 'A-brand-new-password');
    expect(wrong.body.error.code).toBe('OTP_INVALID');

    expect((await reset(r.email, code, 'A-brand-new-password')).status).toBe(204);
    expect((await reset(r.email, code, 'Another-new-password')).body.error.code).toBe('OTP_INVALID'); // used up

    expect((await http().get('/api/v1/auth/me').set('Cookie', cookieHeader(jar))).status).toBe(401);
    expect((await http().post('/api/v1/auth/staff/login').send({ email: r.email, password: STRONG_PASSWORD })).status).toBe(401);
    expect((await http().post('/api/v1/auth/staff/login').send({ email: r.email, password: 'A-brand-new-password' })).status).toBe(200);

    const { rows } = await pool.query(
      `SELECT action, category FROM platform.audit_events WHERE entity_id = $1 AND action LIKE 'STAFF_PASSWORD_RESET%' ORDER BY id`, [r.id]);
    expect(rows.map((x) => x.action)).toEqual(['STAFF_PASSWORD_RESET_REQUESTED', 'STAFF_PASSWORD_RESET_FAILED', 'STAFF_PASSWORD_RESET']);
    expect(rows.every((x) => x.category === 'SECURITY')).toBe(true);
  });

  it('gives the same answer for unknown and inactive addresses, and sends nothing', async () => {
    const off = await createStaff(pool, 'RECEPTION', { active: false });
    const before = outbox.size;
    expect((await forgot('nobody.here@sgk.test')).body).toEqual({ sent: true });
    expect((await forgot(off.email)).body).toEqual({ sent: true });
    expect(outbox.size).toBe(before);
    expect((await reset('nobody.here@sgk.test', '123456', 'A-brand-new-password')).body.error.code).toBe('OTP_INVALID');
    expect((await forgot('not an email')).status).toBe(400);
  });

  it('sends at most one code per minute, and a new code replaces the old one', async () => {
    const r = await createStaff(pool, 'RECEPTION');
    await forgot(r.email);
    const first = codeFor(r.email);
    await forgot(r.email); // inside the wait: same answer, no new code
    expect(codeFor(r.email)).toBe(first);
    expect((await pool.query('SELECT count(*)::int AS n FROM identity.staff_password_resets WHERE staff_user_id = $1', [r.id])).rows[0].n).toBe(1);
    await backdate(r.id);
    await forgot(r.email);
    const second = codeFor(r.email);
    if (second !== first) expect((await reset(r.email, first, 'A-brand-new-password')).body.error.code).toBe('OTP_INVALID');
    expect((await reset(r.email, second, 'A-brand-new-password')).status).toBe(204);
  });

  it('uses up a code after 5 wrong tries, and refuses an expired code', async () => {
    const r = await createStaff(pool, 'RECEPTION');
    await forgot(r.email);
    const code = codeFor(r.email);
    const bad = code === '000000' ? '111111' : '000000';
    const codes: string[] = [];
    for (let i = 0; i < 5; i++) codes.push((await reset(r.email, bad, 'A-brand-new-password')).body.error.code);
    expect(codes).toEqual(['OTP_INVALID', 'OTP_INVALID', 'OTP_INVALID', 'OTP_INVALID', 'OTP_ATTEMPTS_EXCEEDED']);
    expect((await reset(r.email, code, 'A-brand-new-password')).body.error.code).toBe('OTP_INVALID');

    await backdate(r.id);
    await forgot(r.email);
    await pool.query(`UPDATE identity.staff_password_resets SET expires_at = now() - interval '1 second' WHERE staff_user_id = $1 AND consumed_at IS NULL`, [r.id]);
    expect((await reset(r.email, codeFor(r.email), 'A-brand-new-password')).body.error.code).toBe('OTP_EXPIRED');
  });

  it('keeps the authenticator step for Admin after a reset', async () => {
    const a = await createStaff(pool, 'ADMIN');
    await forgot(a.email);
    expect((await reset(a.email, codeFor(a.email), 'A-brand-new-password')).status).toBe(204);
    const res = await http().post('/api/v1/auth/staff/login').send({ email: a.email, password: 'A-brand-new-password' });
    expect(res.body.secondFactorRequired).toBe(true);
  });

  it('the email wording names the staff password reset', () => {
    const body = otpEmailBody('123456', 'STAFF_PASSWORD_RESET', 900);
    expect(body).toContain('set a new password for your SGK staff account');
    expect(body).toContain('15 minutes');
  });
});
