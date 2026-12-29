import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request, { Response } from 'supertest';
import { authenticator } from 'otplib';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { hashPassword } from '../src/auth/password';
import { OtpDeliveryService } from '../src/auth/otp-delivery';
import { testDatabaseUrl } from './test-db';
import { CLOCK } from '../src/availability/clock';

/** A clock the test controls (Phase 4 availability is time-dependent). */
export class TestClock {
  constructor(public t: Date) {}
  now = (): Date => this.t;
  /** Sets the time from an IST wall-clock string, e.g. "2026-10-05 11:30". */
  setIst(s: string): void {
    this.t = new Date(`${s.replace(' ', 'T')}:00+05:30`);
  }
}

export async function createTestApp(clock?: TestClock): Promise<INestApplication> {
  // TEST_APP_DB_ROLE: run the app (not the test's own fixtures) as the production least-privilege role.
  const role = process.env.TEST_APP_DB_ROLE;
  process.env.DATABASE_URL = role ? `${testDatabaseUrl()}${testDatabaseUrl().includes('?') ? '&' : '?'}options=${encodeURIComponent(`-c role=${role}`)}` : testDatabaseUrl();
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (clock) builder = builder.overrideProvider(CLOCK).useValue(clock);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();
  return app;
}

export type Jar = Record<string, string>;

export function setCookies(res: Response): string[] {
  const raw = res.headers['set-cookie'] as unknown;
  return Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
}

/** Collects cookies from a response into a jar (ignores cleared cookies). */
export function absorb(jar: Jar, res: Response): Jar {
  for (const c of setCookies(res)) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    const name = pair.slice(0, i);
    const value = pair.slice(i + 1);
    if (value === '' || /Expires=Thu, 01 Jan 1970/i.test(c)) delete jar[name];
    else jar[name] = value;
  }
  return jar;
}

export const cookieHeader = (jar: Jar): string => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');

let counter = 0;
/** A unique valid Indian mobile number per call. */
export function uniqueMobile(): string {
  counter += 1;
  return `9${String(Date.now() % 1_000_000).padStart(6, '0')}${String(counter).padStart(3, '0')}`.slice(0, 10);
}

export const STRONG_PASSWORD = 'Correct-Horse-42!';

export async function createStaff(pool: Pool, role: string, opts: { active?: boolean; email?: string } = {}) {
  const email = opts.email ?? `${role.toLowerCase()}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@sgk.test`;
  const secondFactor = ['ADMIN', 'SUB_ADMIN', 'MD', 'CEO', 'BDM'].includes(role);
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO identity.staff_users (full_name, email, password_hash, second_factor_required, is_active)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [`Test ${role}`, email, await hashPassword(STRONG_PASSWORD), secondFactor, opts.active ?? true],
  );
  await pool.query(
    `INSERT INTO identity.staff_user_roles (staff_user_id, role_id) SELECT $1, id FROM identity.roles WHERE code = $2`,
    [rows[0].id, role],
  );
  return { id: rows[0].id, email, role };
}

export async function createPartner(pool: Pool, mobileDigits: string, status: 'PENDING_ACTIVATION' | 'ACTIVE' = 'ACTIVE') {
  const n = status === 'ACTIVE' ? (await pool.query(`SELECT nextval('partner.gp_number_seq') AS n`)).rows[0].n : null;
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO partner.growth_partners
       (full_name, mobile_e164, email, age, gender, category_id, profile_image_key, status, kyc_status, gp_number, gp_id, activated_at,
        email_verified_at)
     VALUES ('Test Partner', $1, $2, 40, 'MALE', 1, 'test/profile', $3, $4, $5,
             CASE WHEN $5::bigint IS NULL THEN NULL ELSE 'SGP-GP-' || lpad($5::text, 6, '0') END,
             CASE WHEN $5::bigint IS NULL THEN NULL ELSE now() END,
             now()) -- Phase 13: a test partner's email counts as verified (as after registration)
     RETURNING id`,
    [`+91${mobileDigits}`, `gp${mobileDigits}@example.invalid`, status, status === 'ACTIVE' ? 'VERIFIED' : 'SUBMITTED_AWAITING_REVIEW', n],
  );
  return rows[0].id;
}

/** Full staff login, including authenticator enrolment for roles that need it. Returns the cookie jar. */
export async function loginStaff(app: INestApplication, email: string, password = STRONG_PASSWORD): Promise<Jar> {
  const jar: Jar = {};
  const res = await request(app.getHttpServer()).post('/api/v1/auth/staff/login').send({ email, password });
  if (res.status !== 200) throw new Error(`staff login failed: ${res.status} ${JSON.stringify(res.body)}`);
  absorb(jar, res);
  if (!res.body.secondFactorRequired) return jar;
  let secret = (globalThis as Record<string, unknown>)[`totp:${email}`] as string | undefined;
  if (res.body.enrolmentRequired) {
    const setup = await request(app.getHttpServer()).post('/api/v1/auth/staff/second-factor/setup').set('Cookie', cookieHeader(jar));
    secret = setup.body.secret;
    (globalThis as Record<string, unknown>)[`totp:${email}`] = secret;
  }
  const done = await request(app.getHttpServer())
    .post('/api/v1/auth/staff/second-factor')
    .set('Cookie', cookieHeader(jar))
    .send({ code: authenticator.generate(secret!) });
  if (done.status !== 200) throw new Error(`second factor failed: ${done.status} ${JSON.stringify(done.body)}`);
  return absorb(jar, done);
}

export async function loginPartner(app: INestApplication, mobileDigits: string): Promise<Jar> {
  const jar: Jar = {};
  const req = await request(app.getHttpServer()).post('/api/v1/auth/gp/request-otp').send({ mobile: mobileDigits });
  const code = app.get(OtpDeliveryService).testOutbox.get(`+91${mobileDigits}`)!;
  const res = await request(app.getHttpServer()).post('/api/v1/auth/gp/verify-otp').send({ challengeId: req.body.challengeId, code });
  if (res.status !== 200) throw new Error(`partner login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return absorb(jar, res);
}
