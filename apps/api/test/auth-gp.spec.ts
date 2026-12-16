import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { OtpDeliveryService } from '../src/auth/otp-delivery';
import { normaliseIndianMobile } from '../src/common/mobile';
import { absorb, cookieHeader, createPartner, createTestApp, setCookies, uniqueMobile } from './helpers';
import { testPool } from './test-db';

describe('Phase 2 — Growth Partner OTP login (test mode)', () => {
  let app: INestApplication;
  let pool: Pool;
  let outbox: Map<string, string>;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    outbox = app.get(OtpDeliveryService).testOutbox;
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('normalises Indian mobile numbers to +91', () => {
    expect(normaliseIndianMobile('98480 12345')).toBe('+919848012345');
    expect(normaliseIndianMobile('09848012345')).toBe('+919848012345');
    expect(normaliseIndianMobile('+91-98480-12345')).toBe('+919848012345');
    expect(normaliseIndianMobile('12345')).toBeNull();
    expect(normaliseIndianMobile('5848012345')).toBeNull();
  });

  it('gives the same answer for registered and unregistered numbers (P2-5), and sends a code only to registered ones', async () => {
    const registered = uniqueMobile();
    const unknown = uniqueMobile();
    await createPartner(pool, registered);
    const a = await http().post('/api/v1/auth/gp/request-otp').send({ mobile: registered });
    const b = await http().post('/api/v1/auth/gp/request-otp').send({ mobile: unknown });
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(Object.keys(a.body).sort()).toEqual(Object.keys(b.body).sort());
    expect(Object.keys(a.body).sort()).toEqual(['challengeId', 'expiresAt', 'resendAfter']);
    expect(outbox.has(`+91${registered}`)).toBe(true);
    expect(outbox.has(`+91${unknown}`)).toBe(false);
  });

  it('never stores the code in readable form, and the code is valid for 5 minutes', async () => {
    const m = uniqueMobile();
    await createPartner(pool, m);
    const res = await http().post('/api/v1/auth/gp/request-otp').send({ mobile: m });
    const code = outbox.get(`+91${m}`)!;
    const { rows } = await pool.query('SELECT row_to_json(o)::text AS j, expires_at - created_at AS ttl FROM identity.otp_challenges o WHERE id = $1', [res.body.challengeId]);
    expect(rows[0].j).not.toContain(code);
    expect(rows[0].ttl.minutes).toBe(5);
  });

  it('logs a partner in with the right code and sets secure cookies; session lasts 7 days (GP PRM, 0049)', async () => {
    const m = uniqueMobile();
    const id = await createPartner(pool, m);
    const req = await http().post('/api/v1/auth/gp/request-otp').send({ mobile: m });
    const res = await http().post('/api/v1/auth/gp/verify-otp').send({ challengeId: req.body.challengeId, code: outbox.get(`+91${m}`) });
    expect(res.status).toBe(200);
    expect(res.body.partner).toMatchObject({ id, status: 'ACTIVE' });
    const cookies = setCookies(res);
    const at = cookies.find((c) => c.startsWith('sgk_at='))!;
    const rt = cookies.find((c) => c.startsWith('sgk_rt='))!;
    const csrf = cookies.find((c) => c.startsWith('sgk_csrf='))!;
    for (const c of [at, rt]) expect(c).toMatch(/HttpOnly/);
    for (const c of [at, rt, csrf]) {
      expect(c).toMatch(/Secure/);
      expect(c).toMatch(/SameSite=Lax/);
    }
    expect(csrf).not.toMatch(/HttpOnly/);
    const days = (new Date(res.body.sessionExpiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
    const me = await http().get('/api/v1/auth/me').set('Cookie', cookieHeader(absorb({}, res)));
    expect(me.body).toMatchObject({ actorType: 'GROWTH_PARTNER', id, status: 'ACTIVE' });
  });

  it('lets a pending partner log in too (they can see their status)', async () => {
    const m = uniqueMobile();
    await createPartner(pool, m, 'PENDING_ACTIVATION');
    const req = await http().post('/api/v1/auth/gp/request-otp').send({ mobile: m });
    const res = await http().post('/api/v1/auth/gp/verify-otp').send({ challengeId: req.body.challengeId, code: outbox.get(`+91${m}`) });
    expect(res.status).toBe(200);
    expect(res.body.partner).toMatchObject({ status: 'PENDING_ACTIVATION', gpId: null });
  });

  it('rejects a wrong code and an expired code', async () => {
    const m = uniqueMobile();
    await createPartner(pool, m);
    const req = await http().post('/api/v1/auth/gp/request-otp').send({ mobile: m });
    const right = outbox.get(`+91${m}`)!;
    const wrong = right === '000000' ? '111111' : '000000';
    const bad = await http().post('/api/v1/auth/gp/verify-otp').send({ challengeId: req.body.challengeId, code: wrong });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('OTP_INVALID');
    await pool.query(`UPDATE identity.otp_challenges SET expires_at = now() - interval '1 second' WHERE id = $1`, [req.body.challengeId]);
    const expired = await http().post('/api/v1/auth/gp/verify-otp').send({ challengeId: req.body.challengeId, code: right });
    expect(expired.body.error.code).toBe('OTP_EXPIRED');
  });

  it('locks the number for 30 minutes after 5 wrong codes', async () => {
    const m = uniqueMobile();
    await createPartner(pool, m);
    const req = await http().post('/api/v1/auth/gp/request-otp').send({ mobile: m });
    const right = outbox.get(`+91${m}`)!;
    const wrong = right === '000000' ? '111111' : '000000';
    const codes: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await http().post('/api/v1/auth/gp/verify-otp').send({ challengeId: req.body.challengeId, code: wrong });
      codes.push(r.body.error.code);
    }
    expect(codes).toEqual(['OTP_INVALID', 'OTP_INVALID', 'OTP_INVALID', 'OTP_INVALID', 'OTP_ATTEMPTS_EXCEEDED']);
    const after = await http().post('/api/v1/auth/gp/verify-otp').send({ challengeId: req.body.challengeId, code: right });
    expect(after.body.error.code).toBe('ACCOUNT_LOCKED');
    await pool.query(`UPDATE identity.otp_challenges SET created_at = now() - interval '2 minutes' WHERE mobile_e164 = $1`, [`+91${m}`]);
    const again = await http().post('/api/v1/auth/gp/request-otp').send({ mobile: m });
    expect(again.status).toBe(423);
    expect(again.body.error.code).toBe('ACCOUNT_LOCKED');
    // After 30 minutes the lock is gone.
    await pool.query(`UPDATE identity.otp_challenges SET consumed_at = now() - interval '31 minutes', created_at = now() - interval '32 minutes' WHERE mobile_e164 = $1`, [`+91${m}`]);
    expect((await http().post('/api/v1/auth/gp/request-otp').send({ mobile: m })).status).toBe(200);
  });

  it('refuses a new code within 60 seconds', async () => {
    const m = uniqueMobile();
    await createPartner(pool, m);
    expect((await http().post('/api/v1/auth/gp/request-otp').send({ mobile: m })).status).toBe(200);
    const again = await http().post('/api/v1/auth/gp/request-otp').send({ mobile: m });
    expect(again.status).toBe(429);
    expect(again.body.error.code).toBe('OTP_RESEND_COOLDOWN');
    await pool.query(`UPDATE identity.otp_challenges SET created_at = now() - interval '61 seconds' WHERE mobile_e164 = $1`, [`+91${m}`]);
    expect((await http().post('/api/v1/auth/gp/request-otp').send({ mobile: m })).status).toBe(200);
  });

  it('rejects an invalid mobile number', async () => {
    const res = await http().post('/api/v1/auth/gp/request-otp').send({ mobile: '12345' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_MOBILE_FORMAT');
  });

  it('never logs in an unregistered number', async () => {
    const m = uniqueMobile();
    const req = await http().post('/api/v1/auth/gp/request-otp').send({ mobile: m });
    const res = await http().post('/api/v1/auth/gp/verify-otp').send({ challengeId: req.body.challengeId, code: '123456' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('OTP_INVALID');
  });

  it('records partner logins and failures as SECURITY audit events', async () => {
    const { rows } = await pool.query(
      `SELECT DISTINCT action FROM platform.audit_events WHERE category = 'SECURITY' AND metadata->>'channel' = 'GP_OTP' ORDER BY action`,
    );
    expect(rows.map((r) => r.action)).toEqual(['ACCOUNT_LOCKED', 'LOGIN_FAILED', 'LOGIN_SUCCEEDED']);
  });
});
