import { execSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { loadConfig } from '../src/config/app-config';
import { api } from './booking-helpers';
import { TestClock, cookieHeader, createTestApp } from './helpers';
import { A, activePartner, confirmed } from './ops-helpers';
import { testPool } from './test-db';
import { Staff, request as bookReq, staffJars } from './workflow-helpers';

/** Phase 12 — in-repo security testing (TS §37, T2 = A). Clock: 7 Dec 2026 IST. Dates used: 8–10 Dec 2026. */
describe('Phase 12 — security', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  const clock = new TestClock(new Date('2026-12-07T09:00:00+05:30'));
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('secure HTTP headers on every API response (TS §37)', async () => {
    for (const url of ['/api/v1/health', '/api/v1/auth/me', '/api/v1/categories']) {
      const r = await http().get(url);
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(r.headers['referrer-policy']).toBe('no-referrer');
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.headers['x-powered-by']).toBeUndefined();
    }
  });

  it('CSRF: every state-changing request without the token is refused, for partners and staff', async () => {
    const p = await activePartner(app, pool);
    const cases: Array<[Record<string, string>, string, string]> = [
      [p.jar, 'post', '/api/v1/booking-holds'], [p.jar, 'post', '/api/v1/bookings'], [p.jar, 'post', '/api/v1/notifications/read-all'],
      [s.admin, 'post', '/api/v1/admin/cabin-blocks'], [s.admin, 'put', '/api/v1/admin/settings'], [s.admin, 'post', '/api/v1/admin/staff'],
      [s.RECEPTION, 'post', '/api/v1/reception/qr/verify'], [s.MD, 'post', '/api/v1/leadership/requests/00000000-0000-4000-8000-000000000001/approve'],
    ];
    for (const [jar, m, url] of cases) {
      const r = await (http() as any)[m](url).set('Cookie', cookieHeader(jar)).send({});
      expect([url, r.status, r.body.error?.code, r.body.error?.details?.reason]).toEqual([url, 403, 'FORBIDDEN', 'CSRF']);
      const wrong = await (http() as any)[m](url).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', 'not-the-token').send({});
      expect([url, wrong.status]).toEqual([url, 403]);
    }
  });

  it('SQL-injection strings in every search box: no error, no extra data, no change', async () => {
    const r = await confirmed(app, pool, s, { date: '2026-12-08', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'NONE' });
    const evil = ["' OR '1'='1", "'; DROP TABLE booking.bookings; --", '%', '_', "\\' UNION SELECT * FROM identity.staff_users --", '" OR ""="'];
    const before = Number((await pool.query('SELECT count(*) FROM booking.bookings')).rows[0].count);
    for (const q of evil) {
      const e = encodeURIComponent(q);
      for (const [jar, url] of [
        [s.admin, `/api/v1/admin/bookings?tab=all&q=${e}`], [s.admin, `/api/v1/admin/guests?q=${e}`], [s.admin, `/api/v1/admin/growth-partners?q=${e}`],
        [s.admin, `/api/v1/admin/audit?entity=${e}&actor=${e}`], [s.admin, `/api/v1/admin/notifications?q=${e}`], [s.RECEPTION, `/api/v1/reception/bookings/search?q=${e}`],
      ] as Array<[Record<string, string>, string]>) {
        const res = await A(app, jar).get(url);
        expect([url, res.status < 500]).toEqual([url, true]);
        const items = res.body.items ?? [];
        if (q === "' OR '1'='1") expect([url, items.some((x: { referenceId?: string }) => x.referenceId === r.ref)]).toEqual([url, false]);
      }
    }
    expect(Number((await pool.query('SELECT count(*) FROM booking.bookings')).rows[0].count)).toBe(before);
  });

  it('XSS: script text is stored as plain text and the web app never injects raw HTML except the generated QR image', async () => {
    const p = await activePartner(app, pool);
    const xss = '<script>alert(1)</script><img src=x onerror=alert(2)>';
    const h = await api(app, p.jar).post('/api/v1/booking-holds', { date: '2026-12-09', cabinCode: 'CAB-NANDI', slotCode: 'SGK-02' });
    const b = await api(app, p.jar).post('/api/v1/bookings', { holdId: h.body.holdId, guests: [{ name: xss, mobile: '9876577001' }], purposeCode: 'OTHER', purposeOtherText: xss,
      agenda: `${xss} plus enough ordinary words to pass the fifty character minimum.`, requestedDecisionMaker: 'NONE', specialRequirements: [], specialInstructions: xss });
    expect(b.status).toBe(201);
    const d = await api(app, p.jar).get(`/api/v1/bookings/${b.body.referenceId}`);
    expect(d.body.agenda).toContain('<script>'); // returned verbatim as data; React escapes it on render
    const web = join(__dirname, '../../web');
    const files: string[] = [];
    const walk = (dir: string) => { for (const f of readdirSync(dir)) { const fp = join(dir, f); if (statSync(fp).isDirectory()) { if (!['node_modules', '.next', 'e2e'].includes(f)) walk(fp); } else if (/\.tsx?$/.test(f)) files.push(fp); } };
    walk(join(web, 'app')); walk(join(web, 'components'));
    const inject = files.filter((f) => /dangerouslySetInnerHTML|innerHTML\s*=/.test(readFileSync(f, 'utf8')));
    expect(inject.map((f) => f.replace(web, ''))).toEqual(['/app/bookings/[ref]/pass/page.tsx']); // the qrcode-library SVG only
  });

  it('file links: unknown, malformed and path-traversal tokens are refused; no directory access', async () => {
    for (const t of ['../../etc/passwd', '..%2F..%2Fetc%2Fpasswd', 'abc', 'a'.repeat(500)]) {
      const r = await http().get(`/api/v1/files/${t}`);
      expect([t, r.status]).toEqual([t, 404]);
    }
  });

  it('oversized request bodies are refused cleanly (no 500)', async () => {
    const p = await activePartner(app, pool);
    const r = await api(app, p.jar).post('/api/v1/booking-holds', { date: '2026-12-09', pad: 'x'.repeat(2_000_000) });
    expect(r.status).toBe(413);
    expect(r.body.error.code).toBe('REQUEST_TOO_LARGE');
    const bad = await http().post('/api/v1/auth/gp/request-otp').set('Content-Type', 'application/json').send('{"mobile": ');
    expect([bad.status, bad.body.error.code]).toEqual([400, 'VALIDATION_FAILED']);
  });

  it('no secrets or keys committed to the repository', () => {
    const root = join(__dirname, '../../..');
    const out = execSync(`git -C "${root}" grep -nIE "(BEGIN (RSA|EC|OPENSSH) PRIVATE KEY|AKIA[0-9A-Z]{16}|xox[baprs]-|ghp_[A-Za-z0-9]{30,}|sk_live_|QR_SIGNING_KEYS=1:[A-Za-z0-9+/]{20})" -- . ':!*.md' ':!apps/api/test/security.spec.ts' || true`).toString(); // this file holds the search patterns themselves
    expect(out.trim()).toBe('');
  });

  it('production and staging refuse unsafe settings (test OTP, test notification drivers, http links)', () => {
    const keep = { ...process.env };
    try {
      for (const env of ['production', 'staging']) {
        Object.assign(process.env, { APP_ENV: env, OTP_DELIVERY_MODE: 'test', NOTIFY_SMS_DRIVER: 'none', PUBLIC_WEB_URL: 'https://x.test' });
        expect(() => loadConfig()).toThrow();
        Object.assign(process.env, { OTP_DELIVERY_MODE: 'sms', NOTIFY_EMAIL_DRIVER: 'test' });
        expect(() => loadConfig()).toThrow();
      }
      Object.assign(process.env, { APP_ENV: 'staging', NOTIFY_EMAIL_DRIVER: 'none', PUBLIC_WEB_URL: 'http://x.test' });
      expect(() => loadConfig()).toThrow();
    } finally {
      process.env = keep;
    }
  });

  it('least privilege: the application role cannot change or delete protected history', async () => {
    const g = (await pool.query(`SELECT table_schema || '.' || table_name AS t, string_agg(privilege_type, ',' ORDER BY privilege_type) AS p
        FROM information_schema.role_table_grants WHERE grantee = 'sgk_app_role'
         AND table_schema || '.' || table_name IN ('platform.audit_events', 'booking.qr_passes', 'platform.notifications', 'platform.notification_attempts', 'booking.check_ins', 'booking.meeting_outcomes')
        GROUP BY 1 ORDER BY 1`)).rows;
    for (const r of g) expect([r.t, /DELETE/.test(r.p)]).toEqual([r.t, false]);
    expect(g.find((r) => r.t === 'platform.audit_events')!.p).not.toMatch(/UPDATE/);
    expect(g.find((r) => r.t === 'booking.check_ins')!.p).not.toMatch(/UPDATE/);
  });

  it('IDOR: another partner, another leader and Reception cannot reach data that is not theirs', async () => {
    const r = await bookReq(app, pool, { date: '2026-12-10', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03', dm: 'CEO' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/route`);
    const other = await activePartner(app, pool);
    for (const u of [`/api/v1/bookings/${r.ref}`, `/api/v1/bookings/${r.ref}/qr-pass`]) expect((await api(app, other.jar).get(u)).status).toBe(404);
    expect((await api(app, other.jar).post(`/api/v1/bookings/${r.ref}/cancel`)).status).toBe(404);
    expect([403, 404]).toContain((await A(app, s.MD).get(`/api/v1/leadership/requests/${r.id}`)).status);
    expect([403, 404]).toContain((await A(app, s.MD).post(`/api/v1/leadership/requests/${r.id}/approve`)).status);
    expect((await A(app, s.RECEPTION).get(`/api/v1/reception/bookings/${r.id}`)).status).toBe(404); // not in the four Reception statuses
    const kycProbe = await A(app, s.RECEPTION).get(`/api/v1/admin/growth-partners/${other.id}`);
    expect(kycProbe.status).toBe(403);
  });
});
