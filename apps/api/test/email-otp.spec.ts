import { INestApplication, Logger } from '@nestjs/common';
import { AddressInfo } from 'node:net';
import { Pool } from 'pg';
import { SMTPServer } from 'smtp-server';
import request from 'supertest';
import { loadConfig } from '../src/config/app-config';
import { OTP_EMAIL_SUBJECT, OtpDeliveryService, deliveryFailureCategory, isDeliverableEmail, maskEmail, otpEmailBody, otpLifetimeText } from '../src/auth/otp-delivery';
import { JPEG, PDF, PNG } from './fixtures';
import { cookieHeader, createPartner, createStaff, createTestApp, Jar, loginStaff, uniqueMobile } from './helpers';
import { testPool } from './test-db';

/**
 * Phase 13 — partner OTP by email (SGK: email first; WhatsApp and SMS later). The API runs in "email" mode against a
 * LOCAL SMTP stub on 127.0.0.1 that keeps messages in memory: no real email is ever sent. Checks delivery only to the
 * verified address, the unchanged OTP rules, safe failure, and that no code or SMTP secret reaches logs or audit data.
 */
const SMTP_USER = 'otp-sender@example.test';
const SMTP_PASSWORD = 'stub-smtp-password-7f3a9c'; // the stub's own password, used only inside this test file
type Mail = { to: string[]; raw: string };

function codeIn(mail: Mail): string {
  const m = /one-time code [^:]*:\s+(\d{6})\s/.exec(mail.raw.replace(/=\r?\n/g, ''));
  if (!m) throw new Error('no code in the email');
  return m[1];
}

describe('Phase 13 — email OTP delivery', () => {
  let app: INestApplication;
  let pool: Pool;
  let smtp: SMTPServer;
  let port = 0;
  let rejectAuth = false;
  const mails: Mail[] = [];
  const logs: string[] = [];
  const keepEnv = { ...process.env };
  const writes = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
  const http = () => request(app.getHttpServer());

  /** Waits for the background send (email mode answers first, then sends). */
  async function mailsTo(address: string, count = 1, ms = 5_000): Promise<Mail[]> {
    const until = Date.now() + ms;
    for (;;) {
      const got = mails.filter((m) => m.to.includes(address.toLowerCase()));
      if (got.length >= count || Date.now() > until) return got;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  /** Waits for an audit row about a challenge (written after the response). */
  async function auditFor(entityId: string, action: string, ms = 5_000) {
    const until = Date.now() + ms;
    for (;;) {
      const r = (await pool.query(`SELECT action, metadata FROM platform.audit_events WHERE entity_id = $1 AND action = $2`, [entityId, action])).rows;
      if (r.length || Date.now() > until) return r;
      await new Promise((res) => setTimeout(res, 50));
    }
  }
  const quiet = (ms = 600) => new Promise((r) => setTimeout(r, ms));
  const askLogin = (mobile: string, extra: Record<string, unknown> = {}) => http().post('/api/v1/auth/gp/request-otp').send({ mobile, ...extra });
  const verify = (challengeId: string, code: string) => http().post('/api/v1/auth/gp/verify-otp').send({ challengeId, code });
  const backdate = (mobile: string) => pool.query(`UPDATE identity.otp_challenges SET created_at = now() - interval '2 minutes' WHERE mobile_e164 = $1`, [`+91${mobile}`]);
  async function verifiedPartner(): Promise<{ mobile: string; email: string; id: string }> {
    const mobile = uniqueMobile();
    const id = await createPartner(pool, mobile);
    return { mobile, email: `gp${mobile}@example.invalid`, id };
  }

  beforeAll(async () => {
    smtp = new SMTPServer({
      secure: false, authOptional: false, allowInsecureAuth: true, disabledCommands: ['STARTTLS'], logger: false,
      onAuth(auth, _s, cb) {
        if (rejectAuth || auth.username !== SMTP_USER || auth.password !== SMTP_PASSWORD) return cb(new Error('Invalid credentials'));
        cb(null, { user: auth.username });
      },
      onData(stream, session, cb) {
        let raw = '';
        stream.on('data', (c: Buffer) => { raw += c.toString(); });
        stream.on('end', () => { mails.push({ to: session.envelope.rcptTo.map((r) => r.address.toLowerCase()), raw }); cb(); });
      },
    });
    await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', () => r()));
    port = (smtp.server.address() as AddressInfo).port;
    Object.assign(process.env, {
      OTP_DELIVERY_MODE: 'email', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_SECURE: 'false', SMTP_REQUIRE_TLS: 'false',
      SMTP_USER, SMTP_PASSWORD, OTP_EMAIL_FROM: 'SGK Growth Partners <otp-sender@example.test>',
      OTP_TEST_OUTBOX_FILE: '/tmp/must-not-be-written-in-email-mode.txt',
    });
    // capture everything the API prints, to prove no code or secret is logged
    process.stdout.write = ((c: string | Uint8Array, ...a: unknown[]) => { logs.push(String(c)); return (writes.out as (...x: unknown[]) => boolean)(c, ...a); }) as typeof process.stdout.write;
    process.stderr.write = ((c: string | Uint8Array, ...a: unknown[]) => { logs.push(String(c)); return (writes.err as (...x: unknown[]) => boolean)(c, ...a); }) as typeof process.stderr.write;
    // …and every line the application asks its Nest loggers to print (Nest's test harness would otherwise drop
    // log / warn lines, so the "never logged" checks below would prove nothing)
    for (const m of ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const) {
      jest.spyOn(Logger.prototype, m).mockImplementation((...args: unknown[]) => { logs.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(a))).join(' ')); });
    }
    app = await createTestApp();
    pool = testPool();
  });
  afterAll(async () => {
    jest.restoreAllMocks();
    process.stdout.write = writes.out as typeof process.stdout.write;
    process.stderr.write = writes.err as typeof process.stderr.write;
    await app.close();
    await pool.end();
    await new Promise<void>((r) => smtp.close(() => r()));
    process.env = keepEnv;
  });

  it('a verified partner: the code is emailed to their verified address only, works once, and is never logged', async () => {
    const p = await verifiedPartner();
    // an address in the request is ignored: the code goes only to the partner's own verified address
    const r = await askLogin(p.mobile, { email: 'attacker@example.test' });
    expect(r.status).toBe(200);
    const got = await mailsTo(p.email);
    expect(got).toHaveLength(1);
    expect(got[0].to).toEqual([p.email.toLowerCase()]);
    expect(got[0].raw).toMatch(/Subject: Your SGK Growth Partner one-time code/);
    expect(got[0].raw).toMatch(/From: SGK Growth Partners <otp-sender@example\.test>/);
    expect(got[0].raw).not.toMatch(/=\r?\n/); // short lines: the code is never split by a soft line break
    expect(await mailsTo('attacker@example.test', 1, 300)).toHaveLength(0);
    const code = codeIn(got[0]);
    expect(app.get(OtpDeliveryService).testOutbox.size).toBe(0); // no test-mode outbox in email mode
    const ok = await verify(r.body.challengeId, code);
    expect(ok.status).toBe(200);
    expect((await verify(r.body.challengeId, code)).body.error.code).toBe('OTP_INVALID'); // one-time use
    const audit = await auditFor(r.body.challengeId, 'OTP_EMAIL_SENT');
    expect(audit[0].metadata).toEqual({ purpose: 'GP_LOGIN', to: maskEmail(p.email) });
    expect(JSON.stringify(audit)).not.toContain(code);
    expect(logs.join('')).not.toContain(code);
  });

  it('unregistered and unverified numbers get the same answer and no email; the unverified case is audited', async () => {
    const unknown = uniqueMobile();
    const p = await verifiedPartner();
    await pool.query('UPDATE partner.growth_partners SET email_verified_at = NULL WHERE id = $1', [p.id]);
    const a = await askLogin(unknown);
    const b = await askLogin(p.mobile);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(Object.keys(a.body).sort()).toEqual(Object.keys(b.body).sort());
    await quiet();
    expect(await mailsTo(p.email, 1, 300)).toHaveLength(0);
    const audit = (await pool.query(`SELECT metadata FROM platform.audit_events WHERE entity_id = $1 AND action = 'OTP_NOT_DELIVERED'`, [p.id])).rows;
    expect(audit.map((x) => x.metadata)).toEqual([{ purpose: 'GP_LOGIN', reason: 'NO_VERIFIED_EMAIL' }]);
    for (const c of ['000000', '123456']) expect((await verify(b.body.challengeId, c)).body.error.code).toBe('OTP_INVALID');
  });

  it('SMTP refuses the login: same answer, no code anywhere, failure audited with a safe reason only', async () => {
    const p = await verifiedPartner();
    rejectAuth = true;
    try {
      const r = await askLogin(p.mobile);
      expect(r.status).toBe(200);
      const audit = await auditFor(r.body.challengeId, 'OTP_DELIVERY_FAILED');
      expect(audit).toHaveLength(1);
      expect(audit[0].metadata).toMatchObject({ purpose: 'GP_LOGIN', channel: 'EMAIL' });
      expect(audit[0].metadata.reason).toMatch(/^EAUTH( \d{3})?$/);
      expect(await mailsTo(p.email, 1, 200)).toHaveLength(0);
    } finally {
      rejectAuth = false;
    }
    const all = logs.join('');
    expect(all).toMatch(/OTP email not sent for challenge [0-9a-f-]{36}: EAUTH/);
    expect(all).not.toContain(SMTP_PASSWORD);
    expect(all).not.toContain('Invalid credentials'); // the SMTP server's own text is not logged
    const { existsSync } = await import('node:fs');
    expect(existsSync('/tmp/must-not-be-written-in-email-mode.txt')).toBe(false); // never falls back to the outbox
  });

  it('SMTP unreachable: safe failure category, no fallback', async () => {
    const svc = app.get(OtpDeliveryService) as unknown as { config: { smtp: { port: number } }; transport: unknown };
    const realPort = svc.config.smtp.port;
    svc.config.smtp.port = 1; // nothing listens on port 1
    svc.transport = null;
    try {
      const p = await verifiedPartner();
      const r = await askLogin(p.mobile);
      expect(r.status).toBe(200);
      const audit = await auditFor(r.body.challengeId, 'OTP_DELIVERY_FAILED');
      expect(audit[0].metadata.reason).toMatch(/^(ESOCKET|ECONNECTION|ETIMEDOUT)/);
    } finally {
      svc.config.smtp.port = realPort;
      svc.transport = null;
    }
  });

  it('keeps the 60-second resend wait (one email), and a new code replaces the old one', async () => {
    const p = await verifiedPartner();
    const first = await askLogin(p.mobile);
    const again = await askLogin(p.mobile);
    expect(again.status).toBe(429);
    expect(again.body.error.code).toBe('OTP_RESEND_COOLDOWN');
    expect(Date.parse(again.body.error.details.resendAfter)).toBeGreaterThan(Date.now() + 50_000);
    const one = await mailsTo(p.email);
    await quiet(300);
    expect(await mailsTo(p.email, 2, 200)).toHaveLength(1);
    await backdate(p.mobile);
    const second = await askLogin(p.mobile);
    const two = await mailsTo(p.email, 2);
    expect(two).toHaveLength(2);
    expect((await verify(first.body.challengeId, codeIn(one[0]))).body.error.code).toBe('OTP_INVALID'); // replaced
    expect((await verify(second.body.challengeId, codeIn(two[1]))).status).toBe(200);
  });

  it('the code lives exactly 5 minutes (baseline setting): same value in the setting, the challenge, the API reply and the email', async () => {
    const setting = (await pool.query(`SELECT value FROM platform.system_settings WHERE key = 'otp_ttl_seconds'`)).rows[0].value;
    expect(setting).toBe(300); // seeded by migration 0005; unchanged by Phase 13
    const p = await verifiedPartner();
    const before = Date.now();
    const r = await askLogin(p.mobile);
    const after = Date.now();
    const row = (await pool.query(`SELECT EXTRACT(EPOCH FROM expires_at - created_at)::int AS ttl FROM identity.otp_challenges WHERE id = $1`, [r.body.challengeId])).rows[0];
    expect(row.ttl).toBe(300);
    const replyExpires = new Date(r.body.expiresAt).getTime();
    expect(replyExpires).toBeGreaterThanOrEqual(before + 300_000 - 2_000);
    expect(replyExpires).toBeLessThanOrEqual(after + 300_000 + 2_000);
    const mail = (await mailsTo(p.email))[0];
    expect(mail.raw).toContain('The code expires in 5 minutes and can be used only once.');
    expect(mail.raw).not.toMatch(/expires in (?!5 minutes)/);
  });

  describe('a code cannot be used once its 5 minutes have passed', () => {
    /** Moves a challenge back in time by `seconds` (both timestamps, as if that much time had passed). */
    const age = (id: string, seconds: number) =>
      pool.query(`UPDATE identity.otp_challenges SET created_at = created_at - make_interval(secs => $2), expires_at = expires_at - make_interval(secs => $2) WHERE id = $1`, [id, seconds]);

    it('login: still valid at 4 min 50 s, refused at 5 min 1 s, and nothing is issued', async () => {
      const p = await verifiedPartner();
      const r = await askLogin(p.mobile);
      const code = codeIn((await mailsTo(p.email))[0]);
      await age(r.body.challengeId, 290);
      const ok = await verify(r.body.challengeId, code);
      expect(ok.status).toBe(200);

      await backdate(p.mobile);
      const r2 = await askLogin(p.mobile);
      const code2 = codeIn((await mailsTo(p.email, 2))[1]);
      await age(r2.body.challengeId, 301);
      const late = await verify(r2.body.challengeId, code2);
      expect(late.status).toBe(401);
      expect(late.body.error.code).toBe('OTP_EXPIRED');
      expect(late.headers['set-cookie']).toBeUndefined(); // no session
      const consumed = (await pool.query('SELECT consumed_at FROM identity.otp_challenges WHERE id = $1', [r2.body.challengeId])).rows[0].consumed_at;
      expect(consumed).toBeNull();
      expect((await verify(r2.body.challengeId, code2)).body.error.code).toBe('OTP_EXPIRED'); // still refused on retry
    });

    it('registration: an expired code cannot create the account', async () => {
      const mobile = uniqueMobile();
      const email = `late.${mobile}@example.test`;
      const r = await http().post('/api/v1/growth-partners/register/request-otp').send({ mobile, email });
      const code = codeIn((await mailsTo(email))[0]);
      await age(r.body.challengeId, 301);
      let req = http().post('/api/v1/growth-partners/register');
      for (const [k, v] of Object.entries({ challengeId: r.body.challengeId, code, fullName: 'Late Test', email, age: '40', gender: 'MALE', categoryId: '1', consent: 'true' })) req = req.field(k, v);
      const done = await req.attach('profileImage', PNG, 'me.png').attach('kyc_AADHAAR', PDF, 'a.pdf').attach('kyc_PAN', JPEG, 'p.jpg');
      expect(done.status).toBe(401);
      expect(done.body.error.code).toBe('OTP_EXPIRED');
      expect((await pool.query('SELECT 1 FROM partner.growth_partners WHERE mobile_e164 = $1', [`+91${mobile}`])).rows).toHaveLength(0);
    });
  });

  it('keeps expiry, the 5-attempt limit and the 30-minute lockout (no email while locked)', async () => {
    const p = await verifiedPartner();
    const r = await askLogin(p.mobile);
    const code = codeIn((await mailsTo(p.email))[0]);
    await pool.query(`UPDATE identity.otp_challenges SET expires_at = now() - interval '1 second' WHERE id = $1`, [r.body.challengeId]);
    expect((await verify(r.body.challengeId, code)).body.error.code).toBe('OTP_EXPIRED');

    await backdate(p.mobile);
    const r2 = await askLogin(p.mobile);
    const code2 = codeIn((await mailsTo(p.email, 2))[1]);
    const wrong = code2 === '000000' ? '111111' : '000000';
    const outcomes: string[] = [];
    for (let i = 0; i < 5; i++) outcomes.push((await verify(r2.body.challengeId, wrong)).body.error.code);
    expect(outcomes).toEqual(['OTP_INVALID', 'OTP_INVALID', 'OTP_INVALID', 'OTP_INVALID', 'OTP_ATTEMPTS_EXCEEDED']);
    await backdate(p.mobile);
    expect((await askLogin(p.mobile)).body.error.code).toBe('ACCOUNT_LOCKED');
    await quiet(300);
    expect(await mailsTo(p.email, 3, 200)).toHaveLength(2);
  });

  describe('registration verifies the email address', () => {
    const askReg = (mobile: string, email: unknown) => http().post('/api/v1/growth-partners/register/request-otp').send({ mobile, email });
    function submit(challengeId: string, code: string, email: string) {
      let r = http().post('/api/v1/growth-partners/register');
      for (const [k, v] of Object.entries({ challengeId, code, fullName: 'Email Test', email, age: '40', gender: 'MALE', categoryId: '1', consent: 'true' })) r = r.field(k, v);
      return r.attach('profileImage', PNG, 'me.png').attach('kyc_AADHAAR', PDF, 'a.pdf').attach('kyc_PAN', JPEG, 'p.jpg');
    }

    it('the code goes to the entered address; registering proves it (verified), and later logins use it', async () => {
      const mobile = uniqueMobile();
      const email = `new.${mobile}@example.test`;
      const r = await askReg(mobile, email);
      expect(r.status).toBe(200);
      const code = codeIn((await mailsTo(email))[0]);
      const done = await submit(r.body.challengeId, code, email);
      expect(done.status).toBe(201);
      const row = (await pool.query('SELECT email_verified_at FROM partner.growth_partners WHERE mobile_e164 = $1', [`+91${mobile}`])).rows[0];
      expect(row.email_verified_at).toBeInstanceOf(Date);
      await backdate(mobile);
      await askLogin(mobile);
      expect(await mailsTo(email, 2)).toHaveLength(2);
    });

    it('a code sent to one address cannot register a different address (counts as a wrong code)', async () => {
      const mobile = uniqueMobile();
      const email = `mine.${mobile}@example.test`;
      const r = await askReg(mobile, email);
      const code = codeIn((await mailsTo(email))[0]);
      const other = await submit(r.body.challengeId, code, `victim.${mobile}@example.test`);
      expect(other.status).toBe(401);
      expect(other.body.error.code).toBe('OTP_INVALID');
      expect((await pool.query('SELECT 1 FROM partner.growth_partners WHERE mobile_e164 = $1', [`+91${mobile}`])).rows).toHaveLength(0);
      const attempts = (await pool.query('SELECT attempts FROM identity.otp_challenges WHERE id = $1', [r.body.challengeId])).rows[0].attempts;
      expect(attempts).toBe(1);
    });

    it('only a single plain address is accepted (no lists or headers); one address cannot be flooded by rotating numbers', async () => {
      const mobile = uniqueMobile();
      for (const bad of ['a@x.com,b@y.com', 'a@x.com b@y.com', 'Name <a@x.com>', 'a@x.com\r\nBcc: b@y.com', '', null]) {
        const res = await askReg(mobile, bad);
        expect([bad, res.status, res.body.error.code]).toEqual([bad, 400, 'VALIDATION_FAILED']);
      }
      const target = `flood.${mobile}@example.test`;
      expect((await askReg(uniqueMobile(), target)).status).toBe(200);
      const second = await askReg(uniqueMobile(), target.toUpperCase());
      expect([second.status, second.body.error.code]).toEqual([429, 'OTP_RESEND_COOLDOWN']);
      await quiet(300);
      expect(await mailsTo(target, 2, 200)).toHaveLength(1);
    });

    describe('a verified email cannot be lost through resubmission (no "change my email" flow yet)', () => {
      let admin: Jar;
      const resubmit = (jar: Jar, email: string, fullName = 'Email Test') => {
        let r = http().post('/api/v1/growth-partners/me/resubmit').set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf);
        for (const [k, v] of Object.entries({ fullName, email, age: '41', gender: 'MALE', categoryId: '1', consent: 'true' })) r = r.field(k, v);
        return r;
      };
      const row = async (id: string) => (await pool.query('SELECT email, email_verified_at, status, full_name FROM partner.growth_partners WHERE id = $1', [id])).rows[0];
      /** Registers through the email flow (address verified), signs in, and is rejected by Admin so it may resubmit. */
      async function rejected(): Promise<{ id: string; jar: Jar; email: string; mobile: string }> {
        admin ??= await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
        const mobile = uniqueMobile();
        const email = `re.${mobile}@example.test`;
        const r = await askReg(mobile, email);
        const res = await submit(r.body.challengeId, codeIn((await mailsTo(email))[0]), email);
        const jar: Jar = {};
        for (const c of res.headers['set-cookie'] as unknown as string[]) { const [kv] = c.split(';'); const [k, v] = kv.split('='); jar[k] = v; }
        await http().post(`/api/v1/admin/growth-partners/${res.body.partner.id}/reject`).set('Cookie', cookieHeader(admin)).set('X-CSRF-Token', admin.sgk_csrf).send({ reasonCode: 'DOCUMENT_UNCLEAR' });
        return { id: res.body.partner.id, jar, email, mobile };
      }

      it('replacing a verified address is refused; nothing changes; login codes still go to the verified address', async () => {
        const a = await rejected();
        const before = await row(a.id);
        const me = await http().get('/api/v1/growth-partners/me').set('Cookie', cookieHeader(a.jar));
        expect(me.body).toMatchObject({ email: a.email, emailVerified: true });
        const res = await resubmit(a.jar, `attacker.${a.mobile}@example.test`, 'Changed Name');
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_FAILED');
        expect(res.body.error.details.fields).toEqual({ email: "Your verified email address can't be changed here. To change it, contact SGK." });
        expect(await row(a.id)).toEqual(before); // email, verification, status and every other field untouched
        await backdate(a.mobile);
        expect((await askLogin(a.mobile)).status).toBe(200);
        expect(await mailsTo(a.email, 2)).toHaveLength(2); // the registration code + this login code
        expect(await mailsTo(`attacker.${a.mobile}@example.test`, 1, 300)).toHaveLength(0);
      });

      it('resubmitting the same verified address (any letter case) is accepted and stays verified', async () => {
        const a = await rejected();
        const res = await resubmit(a.jar, a.email.toUpperCase());
        expect(res.status).toBe(200);
        const r = await row(a.id);
        expect(r.status).toBe('PENDING_ACTIVATION');
        expect(r.email_verified_at).toBeInstanceOf(Date);
      });

      it('repeated or replayed attempts cannot get round it: resubmitting again, or reusing the registration code', async () => {
        const a = await rejected();
        for (let i = 0; i < 3; i++) expect((await resubmit(a.jar, `other${i}.${a.mobile}@example.test`)).body.error.details.fields.email).toMatch(/can't be changed here/);
        // the code that verified the address is used up: it can neither register again nor "verify" another address
        const used = (await pool.query(`SELECT id FROM identity.otp_challenges WHERE mobile_e164 = $1 AND purpose = 'GP_REGISTRATION' ORDER BY created_at LIMIT 1`, [`+91${a.mobile}`])).rows[0].id;
        const code = codeIn((await mailsTo(a.email))[0]);
        const replay = await submit(used, code, `other.${a.mobile}@example.test`);
        expect(replay.body.error.code).toBe('OTP_INVALID');
        expect((await row(a.id)).email).toBe(a.email);
      });

      it('an account without a verified email (created before email OTP) may still correct it; it stays unverified', async () => {
        const a = await rejected();
        await pool.query('UPDATE partner.growth_partners SET email_verified_at = NULL WHERE id = $1', [a.id]);
        const next = `fixed.${a.mobile}@example.test`;
        expect((await resubmit(a.jar, next)).status).toBe(200);
        const r = await row(a.id);
        expect([r.email, r.email_verified_at]).toEqual([next, null]);
        await backdate(a.mobile);
        expect((await askLogin(a.mobile)).status).toBe(200); // same answer, but no code to an unverified address
        await quiet();
        expect(await mailsTo(next, 1, 200)).toHaveLength(0);
      });
    });
  });

  it('nothing printed during these tests contains the SMTP password, and the log capture itself works', () => {
    expect(logs.join('')).toMatch(/OTP email not sent/); // proves the capture saw the API's own log lines
    expect(logs.join('')).not.toContain(SMTP_PASSWORD);
  });
});

describe('Phase 13 — email OTP configuration and helpers', () => {
  const base = {
    APP_ENV: 'staging', PUBLIC_WEB_URL: 'https://staging.example.test', OTP_DELIVERY_MODE: 'email', NOTIFY_SMS_DRIVER: 'none', NOTIFY_WHATSAPP_DRIVER: 'none', NOTIFY_EMAIL_DRIVER: 'none',
    SMTP_HOST: 'smtp.example.test', SMTP_PORT: '465', SMTP_SECURE: 'true', SMTP_USER: 'otp@example.test', SMTP_PASSWORD: 'cfg-secret-9d2e7b', OTP_EMAIL_FROM: 'SGK <otp@example.test>',
  };
  function withEnv(extra: Record<string, string | undefined>, fn: () => void) {
    const keep = { ...process.env };
    try {
      Object.assign(process.env, base);
      delete process.env.RATE_LIMIT_SCALE; // as on a server: the test-only raised request limits are refused in staging
      for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      fn();
    } finally {
      process.env = keep;
    }
  }
  const err = (extra: Record<string, string | undefined>): string => {
    let msg = '';
    withEnv(extra, () => { try { loadConfig(); } catch (e) { msg = (e as Error).message; } });
    return msg;
  };

  it('staging accepts email OTP over TLS', () => {
    withEnv({ OTP_TEST_OUTBOX_FILE: undefined }, () => {
      const c = loadConfig();
      expect(c.otpDeliveryMode).toBe('email');
      expect(c.smtp).toMatchObject({ host: 'smtp.example.test', port: 465, secure: true, requireTls: true, rejectUnauthorized: true });
      expect(c.otpTestOutboxFile).toBeUndefined();
    });
  });

  it('staging refuses test mode, an outbox file, plaintext SMTP, unchecked certificates, and WhatsApp/SMS modes', () => {
    expect(err({ OTP_DELIVERY_MODE: 'test' })).toMatch(/OTP_DELIVERY_MODE=test is not allowed in staging/);
    expect(err({ OTP_TEST_OUTBOX_FILE: '/tmp/x' })).toMatch(/OTP_TEST_OUTBOX_FILE is not allowed in staging/);
    expect(err({ SMTP_SECURE: 'false', SMTP_REQUIRE_TLS: 'false' })).toMatch(/SMTP_REQUIRE_TLS=false is not allowed in staging/);
    expect(err({ SMTP_TLS_REJECT_UNAUTHORIZED: 'false' })).toMatch(/SMTP_TLS_REJECT_UNAUTHORIZED=false is not allowed in staging/);
    for (const m of ['sms', 'whatsapp']) expect(err({ OTP_DELIVERY_MODE: m })).toMatch(/must be "email" or "test"/);
    expect(err({ APP_ENV: 'production', OTP_DELIVERY_MODE: 'test' })).toMatch(/OTP_DELIVERY_MODE=test is not allowed in production/);
  });

  it('missing or malformed SMTP settings are named, and no message ever contains the password', () => {
    for (const k of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'OTP_EMAIL_FROM']) expect(err({ [k]: undefined })).toMatch(new RegExp(`${k} is not set`));
    expect(err({ SMTP_PORT: '99999' })).toMatch(/SMTP_PORT must be a port number/);
    expect(err({ SMTP_HOST: 'smtp.example.test; rm -rf' })).toMatch(/SMTP_HOST must be a host name/);
    for (const bad of ['a@x.com, b@y.com', 'a@x.com b@y.com', 'SGK <a@x.com>, <b@y.com>', '"SGK" <a@x.com>', 'SGK <a@x.com>\r\nBcc: b@y.com', 'SGK'])
      expect([bad, err({ OTP_EMAIL_FROM: bad })]).toEqual([bad, 'OTP_EMAIL_FROM must be an email address, optionally with a display name']);
    for (const ok of ['otp@example.com', 'SGK Growth Partners <no-reply@shrigurukeshavprojects.com>']) expect([ok, err({ OTP_EMAIL_FROM: ok })]).toEqual([ok, '']);
    expect(err({ SMTP_SECURE: 'yes' })).toMatch(/SMTP_SECURE must be "true" or "false"/);
    for (const extra of [{ SMTP_PORT: 'x' }, { SMTP_SECURE: 'yes' }, { OTP_EMAIL_FROM: 'bad' }, { SMTP_HOST: undefined }]) expect(err(extra)).not.toContain('cfg-secret-9d2e7b');
  });

  it('development and test keep test mode; plain SMTP without TLS is allowed only there (local stub servers)', () => {
    withEnv({ APP_ENV: 'development', OTP_DELIVERY_MODE: 'test', PUBLIC_WEB_URL: 'http://localhost:3000' }, () => expect(loadConfig().otpDeliveryMode).toBe('test'));
    withEnv({ APP_ENV: 'test', SMTP_SECURE: 'false', SMTP_REQUIRE_TLS: 'false', PUBLIC_WEB_URL: 'http://localhost:3000' }, () => expect(loadConfig().smtp?.requireTls).toBe(false));
  });

  it('the OTP email text (subject and body, as proposed for approval): short lines, code on its own line', () => {
    expect(OTP_EMAIL_SUBJECT).toBe('Your SGK Growth Partner one-time code');
    expect(otpEmailBody('123456', 'GP_LOGIN', 300)).toBe([
      'Hello,', '', 'Use this one-time code to log in to your SGK Growth Partner account:', '', '    123456', '',
      'The code expires in 5 minutes and can be used only once.', 'Do not share this code with anyone. SGK staff will never ask for it.', '',
      'If you did not request this code, you can safely ignore this email.', '', 'Shri Gurukeshav Projects', 'This is an automated email. Please do not reply.',
    ].join('\n'));
    expect(otpEmailBody('123456', 'GP_REGISTRATION', 300)).toContain('Use this one-time code to finish your SGK Growth Partner registration:');
    for (const p of ['GP_LOGIN', 'GP_REGISTRATION'] as const) for (const line of otpEmailBody('123456', p, 300).split('\n')) expect(line.length).toBeLessThan(76);
  });

  it('the stated lifetime is rounded down, so the email never promises more time than the code has', () => {
    expect(otpLifetimeText(300)).toBe('5 minutes');
    expect(otpLifetimeText(359)).toBe('5 minutes'); // not "6 minutes"
    expect(otpLifetimeText(60)).toBe('1 minute');
    expect(otpLifetimeText(119)).toBe('1 minute');
    expect(otpLifetimeText(59)).toBe('less than a minute');
    expect(otpLifetimeText(Number.NaN)).toBe('less than a minute');
  });

  it('address checks, masking and safe failure categories', () => {
    for (const ok of ['a@example.com', 'first.last+tag@sub.example.co.in', 'A_B-c%d@x-y.example.org']) expect([ok, isDeliverableEmail(ok)]).toEqual([ok, true]);
    for (const bad of ['a@x.com,b@y.com', 'a@x.com b@y.com', '<a@x.com>', 'a@x', 'a@-x.com', 'a"b@x.com', 'a@x.com\n', `${'a'.repeat(65)}@x.com`, 42, null]) {
      expect([bad, isDeliverableEmail(bad)]).toEqual([bad, false]);
    }
    expect(maskEmail('ravi.kumar@example.com')).toBe('r•••@example.com');
    expect(deliveryFailureCategory({ code: 'EAUTH', responseCode: 535, response: '535 5.7.8 Authentication failed for otp@example.test' })).toBe('EAUTH 535');
    expect(deliveryFailureCategory({ code: 'weird code with spaces' })).toBe('UNKNOWN');
    expect(deliveryFailureCategory(new Error('connect ECONNREFUSED'))).toBe('UNKNOWN');
  });
});
