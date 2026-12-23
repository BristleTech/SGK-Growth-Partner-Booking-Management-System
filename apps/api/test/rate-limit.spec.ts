import { INestApplication, Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import Redis from 'ioredis';
import { Pool } from 'pg';
import request from 'supertest';
import { loadConfig } from '../src/config/app-config';
import { RATE_LIMIT_RULES, RateLimitService, clientAddress, identityValue, limitSubject } from '../src/security/rate-limit';
import { createTestApp, uniqueMobile } from './helpers';
import { testPool } from './test-db';

/**
 * Pre-launch hardening — request limits on the public sign-in and registration addresses, with the REAL limits
 * (RATE_LIMIT_SCALE=1). Counters are in Redis (REDIS_URL, as in CI), shared by every API instance.
 *
 * The test client connects from 127.0.0.1, which the API trusts as its proxy (as Caddy / Next.js are on the server), so
 * X-Forwarded-For here plays the part of the visitor address Caddy reports. Every test uses fresh random addresses from
 * the IPv6 documentation range, so runs never share a counter.
 */
/** A fresh visitor: a random IPv6 /64 network in the documentation range (IPv6 is counted per /64). */
const visitor = () => `2001:db8:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}::${randomBytes(2).toString('hex')}`;
const email = () => `rl.${randomBytes(5).toString('hex')}@example.invalid`;

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const keep: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) { keep[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  return fn().finally(() => { for (const k of Object.keys(keep)) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; } });
}

describe('Pre-launch — request limits (Redis-backed, spoof-resistant)', () => {
  let app: INestApplication;
  let pool: Pool;
  let redis: Redis;
  const http = () => request(app.getHttpServer());
  const askOtp = (ip: string, mobile = uniqueMobile(), extra: Record<string, string> = {}) =>
    http().post('/api/v1/auth/gp/request-otp').set('X-Forwarded-For', ip).set(extra).send({ mobile });

  beforeAll(async () => {
    if (!process.env.REDIS_URL) throw new Error('REDIS_URL is required for the request-limit tests (CI sets it)');
    app = await withEnv({ RATE_LIMIT_SCALE: '1' }, () => createTestApp());
    pool = testPool();
    redis = new Redis(process.env.REDIS_URL);
    // wait until the API's own Redis connection is ready, so the checks below exercise the shared store
    const svc = app.get(RateLimitService);
    for (let i = 0; i < 50 && (svc as unknown as { redis: Redis }).redis.status !== 'ready'; i++) await new Promise((r) => setTimeout(r, 50));
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
    redis.disconnect();
  });

  it('the limits are the approved ones (documented values; a change must be deliberate)', () => {
    expect(RATE_LIMIT_RULES).toEqual({
      'gp-otp-request': [{ dimension: 'ip', limit: 20, windowSeconds: 900 }, { dimension: 'mobile', limit: 8, windowSeconds: 3600 }],
      'gp-otp-verify': [{ dimension: 'ip', limit: 30, windowSeconds: 900 }],
      // IRM investor sign-in: same limits as the partner code
      'investor-otp-request': [{ dimension: 'ip', limit: 20, windowSeconds: 900 }, { dimension: 'mobile', limit: 8, windowSeconds: 3600 }],
      'investor-otp-verify': [{ dimension: 'ip', limit: 30, windowSeconds: 900 }],
      'registration-otp': [{ dimension: 'ip', limit: 10, windowSeconds: 900 }, { dimension: 'mobile', limit: 5, windowSeconds: 3600 }, { dimension: 'email', limit: 5, windowSeconds: 3600 }],
      'registration-submit': [{ dimension: 'ip', limit: 10, windowSeconds: 3600 }],
      'staff-login': [{ dimension: 'ip', limit: 20, windowSeconds: 900 }, { dimension: 'email', limit: 10, windowSeconds: 900 }],
      'staff-second-factor': [{ dimension: 'ip', limit: 20, windowSeconds: 900 }],
      'staff-change-password': [{ dimension: 'ip', limit: 10, windowSeconds: 900 }],
      'staff-password-reset-request': [{ dimension: 'ip', limit: 10, windowSeconds: 900 }, { dimension: 'email', limit: 5, windowSeconds: 3600 }],
      'staff-password-reset': [{ dimension: 'ip', limit: 20, windowSeconds: 900 }],
      'session-refresh': [{ dimension: 'ip', limit: 300, windowSeconds: 900 }],
    });
  });

  it('partner OTP requests: 20 per address per 15 minutes, then 429 RATE_LIMITED with Retry-After; one audit entry; other addresses unaffected', async () => {
    const ip = visitor();
    for (let i = 0; i < 20; i++) expect((await askOtp(ip)).status).toBe(200);
    const blocked = await askOtp(ip);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(blocked.body.error.message).toBe('Too many requests. Try again later.');
    const retry = Number(blocked.headers['retry-after']);
    expect(retry).toBeGreaterThan(800);
    expect(retry).toBeLessThanOrEqual(900);
    expect(blocked.body.error.details.retryAfterSeconds).toBe(retry);
    expect((await askOtp(ip)).status).toBe(429);
    const audits = (await pool.query(`SELECT metadata FROM platform.audit_events WHERE action = 'RATE_LIMITED' AND ip_address = $1::inet`, [ip])).rows;
    expect(audits).toHaveLength(1); // only when the limit is first passed, not for every blocked request
    expect(audits[0].metadata).toEqual({ rule: 'gp-otp-request', dimension: 'ip', windowSeconds: 900 });
    expect((await askOtp(visitor())).status).toBe(200);
  });

  it('forged forwarding headers cannot get round the limit (the address the proxy reports is the one counted)', async () => {
    const ip = visitor();
    for (let i = 0; i < 20; i++) expect((await askOtp(ip)).status).toBe(200);
    // a visitor adding addresses of their own in front of the real one, or other address headers, is still this visitor
    const tricks = [
      { 'X-Forwarded-For': `${visitor()}, ${ip}` },
      { 'X-Forwarded-For': `10.0.0.1, 192.168.0.1, ${ip}` },
    ];
    for (const t of tricks) {
      const r = await http().post('/api/v1/auth/gp/request-otp').set(t).set({ 'X-Real-IP': visitor(), Forwarded: `for="[${visitor()}]"`, 'True-Client-IP': visitor(), 'CF-Connecting-IP': visitor() }).send({ mobile: uniqueMobile() });
      expect([t, r.status]).toEqual([t, 429]);
    }
  });

  it('IPv6: addresses in one /64 network share a limit (rotating the last 64 bits does not help); IPv4 counts per address', async () => {
    const net = `2001:db8:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}`;
    const rotate = () => `${net}:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}`;
    for (let i = 0; i < 20; i++) expect((await askOtp(rotate())).status).toBe(200);
    expect((await askOtp(rotate())).body.error.code).toBe('RATE_LIMITED');
    const v4 = `198.51.100.${1 + (randomBytes(1)[0] % 250)}`;
    const other = `203.0.113.${1 + (randomBytes(1)[0] % 250)}`;
    for (let i = 0; i < 20; i++) await askOtp(v4);
    expect((await askOtp(v4)).body.error.code).toBe('RATE_LIMITED');
    expect((await askOtp(other)).status).toBe(200);
  });

  it('per mobile number: 8 code requests per hour from any number of addresses (on top of the 60-second wait)', async () => {
    const mobile = uniqueMobile();
    const codes: string[] = [];
    for (let i = 0; i < 9; i++) codes.push((await askOtp(visitor(), mobile)).body?.error?.code ?? 'OK');
    expect(codes.slice(0, 8).every((c) => c !== 'RATE_LIMITED')).toBe(true); // the approved 60-second wait answers these
    expect(codes[8]).toBe('RATE_LIMITED');
    // spelling variants of the same number count together
    expect((await askOtp(visitor(), `+91 ${mobile.slice(0, 5)} ${mobile.slice(5)}`)).body.error.code).toBe('RATE_LIMITED');
  });

  it('registration codes: 5 per email address per hour, whatever the mobile and address (no mail-bombing one inbox)', async () => {
    const to = email();
    const codes: string[] = [];
    for (let i = 0; i < 6; i++) {
      const r = await http().post('/api/v1/growth-partners/register/request-otp').set('X-Forwarded-For', visitor()).send({ mobile: uniqueMobile(), email: i % 2 ? to.toUpperCase() : to });
      codes.push(r.body?.error?.code ?? 'OK');
    }
    expect(codes.slice(0, 5).includes('RATE_LIMITED')).toBe(false);
    expect(codes[5]).toBe('RATE_LIMITED');
  });

  it('registration codes: 10 per address per 15 minutes (no sending codes to many inboxes from one place)', async () => {
    const ip = visitor();
    for (let i = 0; i < 10; i++) {
      const r = await http().post('/api/v1/growth-partners/register/request-otp').set('X-Forwarded-For', ip).send({ mobile: uniqueMobile(), email: email() });
      expect(r.body?.error?.code).not.toBe('RATE_LIMITED');
    }
    expect((await http().post('/api/v1/growth-partners/register/request-otp').set('X-Forwarded-For', ip).send({ mobile: uniqueMobile(), email: email() })).body.error.code).toBe('RATE_LIMITED');
  });

  it('registration form: 10 per address per hour, and a blocked request is refused before any uploaded file is read', async () => {
    const ip = visitor();
    for (let i = 0; i < 10; i++) {
      const r = await http().post('/api/v1/growth-partners/register').set('X-Forwarded-For', ip).field('challengeId', 'x');
      expect(r.status).not.toBe(429);
    }
    const big = Buffer.alloc(9 * 1024 * 1024, 1);
    const t0 = Date.now();
    const r = await http().post('/api/v1/growth-partners/register').set('X-Forwarded-For', ip).field('challengeId', 'x').attach('profileImage', big, 'me.png');
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('RATE_LIMITED');
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it('staff password step: 10 per email per 15 minutes from any number of addresses; 20 per address', async () => {
    const who = email();
    const codes: string[] = [];
    for (let i = 0; i < 11; i++) codes.push((await http().post('/api/v1/auth/staff/login').set('X-Forwarded-For', visitor()).send({ email: who, password: 'Wrong-password-1' })).body.error.code);
    expect(codes.slice(0, 10)).toEqual(Array(10).fill('INVALID_CREDENTIALS'));
    expect(codes[10]).toBe('RATE_LIMITED');
    const ip = visitor();
    for (let i = 0; i < 20; i++) expect((await http().post('/api/v1/auth/staff/login').set('X-Forwarded-For', ip).send({ email: email(), password: 'Wrong-password-1' })).body.error.code).toBe('INVALID_CREDENTIALS');
    expect((await http().post('/api/v1/auth/staff/login').set('X-Forwarded-For', ip).send({ email: email(), password: 'Wrong-password-1' })).body.error.code).toBe('RATE_LIMITED');
  });

  it('partner code entry and the staff authenticator step are limited per address (30 and 20 per 15 minutes)', async () => {
    const ip = visitor();
    for (let i = 0; i < 30; i++) expect((await http().post('/api/v1/auth/gp/verify-otp').set('X-Forwarded-For', ip).send({ challengeId: '00000000-0000-0000-0000-000000000000', code: '000000' })).status).not.toBe(429);
    expect((await http().post('/api/v1/auth/gp/verify-otp').set('X-Forwarded-For', ip).send({ challengeId: '00000000-0000-0000-0000-000000000000', code: '000000' })).body.error.code).toBe('RATE_LIMITED');
    const ip2 = visitor();
    for (let i = 0; i < 20; i++) expect((await http().post('/api/v1/auth/staff/second-factor').set('X-Forwarded-For', ip2).send({ code: '000000' })).status).not.toBe(429);
    expect((await http().post('/api/v1/auth/staff/second-factor').set('X-Forwarded-For', ip2).send({ code: '000000' })).body.error.code).toBe('RATE_LIMITED');
    expect((await http().post('/api/v1/auth/staff/second-factor/setup').set('X-Forwarded-For', ip2).send({})).body.error.code).toBe('RATE_LIMITED');
  });

  it('several API instances share one limit through Redis', async () => {
    const second = await withEnv({ RATE_LIMIT_SCALE: '1' }, () => createTestApp());
    try {
      const svc2 = second.get(RateLimitService) as unknown as { redis: Redis };
      for (let i = 0; i < 50 && svc2.redis.status !== 'ready'; i++) await new Promise((r) => setTimeout(r, 50));
      const ip = visitor();
      const servers = [app.getHttpServer(), second.getHttpServer()];
      for (let i = 0; i < 20; i++) expect((await request(servers[i % 2]).post('/api/v1/auth/gp/request-otp').set('X-Forwarded-For', ip).send({ mobile: uniqueMobile() })).status).toBe(200);
      // the 21st, on either instance, is refused: neither instance saw more than 10 of them itself
      expect((await request(servers[0]).post('/api/v1/auth/gp/request-otp').set('X-Forwarded-For', ip).send({ mobile: uniqueMobile() })).body.error.code).toBe('RATE_LIMITED');
      expect((await request(servers[1]).post('/api/v1/auth/gp/request-otp').set('X-Forwarded-For', ip).send({ mobile: uniqueMobile() })).body.error.code).toBe('RATE_LIMITED');
    } finally {
      await second.close();
    }
  });

  it('Redis keeps no mobile number, email or address in clear (keys are keyed hashes)', async () => {
    const mobile = uniqueMobile();
    const to = email();
    const ip = visitor();
    await http().post('/api/v1/growth-partners/register/request-otp').set('X-Forwarded-For', ip).send({ mobile, email: to });
    const keys = await redis.keys('sgk:rl:v1:*');
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      expect(k).toMatch(/^sgk:rl:v1:[a-z-]+:(ip|mobile|email):[0-9a-f]{32}$/);
      expect(k).not.toContain(mobile);
      expect(k).not.toContain(to);
      expect(k).not.toContain(ip);
    }
  });

  it('Redis unreachable: requests are still served and still limited (this instance\'s counters), with one warning that has no connection details', async () => {
    const warnings: string[] = [];
    const spy = jest.spyOn(Logger.prototype, 'warn').mockImplementation((m: unknown) => { warnings.push(String(m)); });
    const down = await withEnv({ RATE_LIMIT_SCALE: '1', REDIS_URL: 'redis://:not-the-password@127.0.0.1:1/0' }, () => createTestApp());
    try {
      const ip = visitor();
      for (let i = 0; i < 20; i++) expect((await request(down.getHttpServer()).post('/api/v1/auth/gp/request-otp').set('X-Forwarded-For', ip).send({ mobile: uniqueMobile() })).status).toBe(200);
      expect((await request(down.getHttpServer()).post('/api/v1/auth/gp/request-otp').set('X-Forwarded-For', ip).send({ mobile: uniqueMobile() })).body.error.code).toBe('RATE_LIMITED');
      const mine = warnings.filter((w) => w.includes('request limits'));
      expect(mine).toHaveLength(1);
      expect(mine[0]).not.toMatch(/not-the-password|redis:\/\/|127\.0\.0\.1/);
    } finally {
      spy.mockRestore();
      await down.close();
    }
  });

  it('addresses and identities are read the safe way', () => {
    expect(clientAddress({ ip: '::ffff:203.0.113.9', socket: {} as never })).toBe('203.0.113.9');
    expect(clientAddress({ ip: '2001:db8::1', socket: {} as never })).toBe('2001:db8::1');
    expect(limitSubject('203.0.113.9')).toBe('203.0.113.9');
    expect(limitSubject('2001:db8:aa:bb:1:2:3:4')).toBe('2001:db8:aa:bb::/64');
    expect(limitSubject('2001:0DB8:00AA:00bb::ffff')).toBe('2001:db8:aa:bb::/64');
    expect(limitSubject('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(limitSubject('::1')).toBe('0:0:0:0::/64');
    expect(limitSubject('fe80::1:2')).toBe('fe80:0:0:0::/64');
    expect(identityValue('mobile', { mobile: '+91 98765 43210' })).toBe('+919876543210');
    expect(identityValue('mobile', { mobile: '12345' })).toBeNull();
    expect(identityValue('email', { email: '  Ravi@Example.COM ' })).toBe('ravi@example.com');
    expect(identityValue('email', { email: 42 })).toBeNull();
    // Staff `login` (email or mobile number) counts per account too.
    expect(identityValue('email', { login: '98765 43210' })).toBe('+919876543210');
    expect(identityValue('email', { login: 'Ravi@Example.COM' })).toBe('ravi@example.com');
  });

  it('servers always use the approved limits: RATE_LIMIT_SCALE is refused in staging, and must be a sensible number', async () => {
    const base = { APP_ENV: 'staging', OTP_DELIVERY_MODE: 'email', SMTP_HOST: 'smtp.example.test', SMTP_PORT: '465', SMTP_SECURE: 'true', SMTP_USER: 'otp@example.test', SMTP_PASSWORD: 'x-not-real', OTP_EMAIL_FROM: 'otp@example.test', PUBLIC_WEB_URL: 'https://staging.example.test', OTP_TEST_OUTBOX_FILE: undefined };
    await withEnv({ ...base, RATE_LIMIT_SCALE: '1' }, async () => expect(loadConfig().rateLimitScale).toBe(1));
    await withEnv({ ...base, RATE_LIMIT_SCALE: undefined }, async () => expect(loadConfig().rateLimitScale).toBe(1));
    await withEnv({ ...base, RATE_LIMIT_SCALE: '50' }, async () => expect(() => loadConfig()).toThrow(/RATE_LIMIT_SCALE is not allowed in staging/));
    for (const bad of ['0', '0.5', '-1', 'abc', '1e9', '']) {
      await withEnv({ APP_ENV: 'test', RATE_LIMIT_SCALE: bad }, async () => expect(() => loadConfig()).toThrow(/RATE_LIMIT_SCALE must be a number from 1 to 10000/));
    }
  });
});
