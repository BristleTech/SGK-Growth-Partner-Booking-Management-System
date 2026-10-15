import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { OtpDeliveryService } from '../src/auth/otp-delivery';
import { CONSENT_TEXT } from '../src/partners/consent';
import { DEFAULT_KYC, JPEG, PDF, PNG, TEXT_AS_PDF, register } from './fixtures';
import { cookieHeader, createPartner, createTestApp, uniqueMobile } from './helpers';
import { testPool } from './test-db';

function filesOnDisk(): number {
  const root = process.env.FILE_STORAGE_DIR!;
  if (!existsSync(root)) return 0;
  let n = 0;
  const walk = (d: string) => readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(join(d, e.name)) : n++));
  walk(root);
  return n;
}

describe('Phase 3 — registration', () => {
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

  it('serves exactly the 29 categories, with "Please specify" only for Others', async () => {
    const res = await http().get('/api/v1/categories');
    expect(res.body).toHaveLength(29);
    expect(res.body[28]).toEqual({ id: 29, label: 'Others', requiresSpecify: true });
    expect(res.body.filter((c: { requiresSpecify: boolean }) => c.requiresSpecify)).toHaveLength(1);
  });

  it('answers the same for new and registered numbers, and sends a code only to new ones (P3-1)', async () => {
    const existing = uniqueMobile();
    await createPartner(pool, existing);
    const fresh = uniqueMobile();
    const a = await http().post('/api/v1/growth-partners/register/request-otp').send({ mobile: existing, email: `a${existing}@example.test` });
    const b = await http().post('/api/v1/growth-partners/register/request-otp').send({ mobile: fresh, email: `b${fresh}@example.test` });
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(Object.keys(a.body).sort()).toEqual(Object.keys(b.body).sort());
    const outbox = app.get(OtpDeliveryService).testOutbox;
    expect(outbox.has(`+91${fresh}`)).toBe(true);
    expect(outbox.has(`+91${existing}`)).toBe(false);
  });

  it('registers a partner as Pending activation with no GP ID, KYC "Submitted · awaiting review" and documents "Uploaded"', async () => {
    const { res, jar, mobile } = await register(app);
    expect(res.status).toBe(201);
    expect(res.body.partner).toMatchObject({ gpId: null, status: 'PENDING_ACTIVATION', kycStatus: 'SUBMITTED_AWAITING_REVIEW' });
    const p = (await pool.query('SELECT * FROM partner.growth_partners WHERE mobile_e164 = $1', [`+91${mobile}`])).rows[0];
    expect(p.gp_id).toBeNull();
    expect(p.consent_text).toBe(CONSENT_TEXT);
    expect(p.consent_given_at).toBeInstanceOf(Date);
    const docs = (await pool.query('SELECT document_type, verification_status, mime_type FROM partner.kyc_documents WHERE growth_partner_id = $1 ORDER BY document_type', [p.id])).rows;
    expect(docs).toEqual([
      { document_type: 'AADHAAR', verification_status: 'UPLOADED', mime_type: 'application/pdf' },
      { document_type: 'PAN', verification_status: 'UPLOADED', mime_type: 'image/jpeg' },
    ]);
    const me = await http().get('/api/v1/growth-partners/me').set('Cookie', cookieHeader(jar));
    expect(me.body).toMatchObject({ status: 'PENDING_ACTIVATION', gpId: null, kycDocumentCount: 2, categoryLabel: 'Lawyer' });
    expect(JSON.stringify(me.body)).not.toMatch(/storage_key|kyc\/[0-9a-f-]{36}\//);
  });

  it('stores files encrypted in private storage, not readable as the original file', async () => {
    const { res } = await register(app);
    const doc = (await pool.query(`SELECT storage_key FROM partner.kyc_documents WHERE growth_partner_id = $1 AND document_type = 'AADHAAR'`, [res.body.partner.id])).rows[0];
    const raw = readFileSync(join(process.env.FILE_STORAGE_DIR!, `${doc.storage_key}.bin`));
    expect(raw.includes(Buffer.from('%PDF-'))).toBe(false);
  });

  it('requires every field, the age range 18–100, "Please specify" for Others, and consent', async () => {
    const empty = await register(app, { fields: { fullName: '', email: 'bad', age: '17', gender: 'X', categoryId: '30' }, consent: false, profile: null, kyc: {} });
    expect(empty.res.status).toBe(400);
    expect(Object.keys(empty.res.body.error.details.fields).sort()).toEqual(['age', 'category', 'consent', 'email', 'fullName', 'gender', 'kyc', 'profileImage']);
    const old = await register(app, { fields: { age: '101' } });
    expect(old.res.body.error.details.fields.age).toBe('Enter your age (18–100)');
    const others = await register(app, { fields: { categoryId: '29' } });
    expect(others.res.body.error.details.fields.categoryOther).toBe('Please specify your category');
    const ok = await register(app, { fields: { categoryId: '29', categoryOther: 'Agricultural land aggregator', age: '18' } });
    expect(ok.res.status).toBe(201);
  });

  it('needs at least 2 different KYC documents: 0 and 1 refused; 2, 3 and 4 accepted (PRD §06)', async () => {
    const one = await register(app, { kyc: { PAN: { buf: PDF, name: 'pan.pdf' } } });
    expect(one.res.body.error.details.fields.kyc).toBe('Upload 1 more identity document — any 2 are required');
    const three = await register(app, { kyc: { ...DEFAULT_KYC, VOTER_ID: { buf: PNG, name: 'v.png' } } });
    expect(three.res.status).toBe(201);
    const four = await register(app, { kyc: { ...DEFAULT_KYC, VOTER_ID: { buf: PNG, name: 'v.png' }, DRIVING_LICENCE: { buf: PDF, name: 'dl.pdf' } } });
    expect(four.res.status).toBe(201);
  });

  it('checks files by content and size, and never saves an invalid file (D04, P3-5)', async () => {
    const before = filesOnDisk();
    const renamed = await register(app, { kyc: { AADHAAR: { buf: TEXT_AS_PDF, name: 'aadhaar.pdf' }, PAN: { buf: PDF, name: 'pan.pdf' } } });
    expect(renamed.res.body.error.details.fields.kyc_AADHAAR).toMatch(/PDF, JPG or PNG/);
    const pdfPhoto = await register(app, { profile: { buf: PDF, name: 'me.png' } });
    expect(pdfPhoto.res.body.error.details.fields.profileImage).toMatch(/JPG or PNG/);
    const big = Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]);
    const tooBig = await register(app, { kyc: { AADHAAR: { buf: big, name: 'a.pdf' }, PAN: { buf: PDF, name: 'p.pdf' } } });
    expect(tooBig.res.body.error.details.fields.kyc_AADHAAR).toMatch(/5 MB/);
    const huge = await register(app, { kyc: { AADHAAR: { buf: Buffer.concat([PDF, Buffer.alloc(11 * 1024 * 1024)]), name: 'a.pdf' }, PAN: { buf: PDF, name: 'p.pdf' } } });
    expect(huge.res.status).toBe(400);
    expect(huge.res.body.error.code).toBe('FILE_TOO_LARGE');
    expect(filesOnDisk()).toBe(before);
  });

  it('gives the same generic answer for an email already in use (P3-1)', async () => {
    const first = await register(app);
    expect(first.res.status).toBe(201);
    // Phase 13: the 60-second resend wait also applies per email address (any letter case) — let it pass first
    await pool.query(`UPDATE identity.otp_challenges SET created_at = now() - interval '2 minutes' WHERE mobile_e164 = $1`, [`+91${first.mobile}`]);
    const dup = await register(app, { email: `RAVI.${first.mobile}@EXAMPLE.TEST` });
    expect(dup.res.status).toBe(422);
    expect(dup.res.body.error.code).toBe('REGISTRATION_NOT_COMPLETED');
    expect(dup.res.body.error.message).not.toMatch(/email|mobile/i);
  });

  it('cannot register a mobile number that already has an account (no code is ever sent to it)', async () => {
    const m = uniqueMobile();
    await createPartner(pool, m);
    const { res } = await register(app, { mobile: m, code: '123456' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('OTP_INVALID');
  });

  it('applies the same OTP rules as login: 60-second resend, wrong code, lockout after 5 (P3-14)', async () => {
    const m = uniqueMobile();
    const ask = () => http().post('/api/v1/growth-partners/register/request-otp').send({ mobile: m, email: `x${m}@example.test` });
    const first = await ask();
    expect((await ask()).body.error.code).toBe('OTP_RESEND_COOLDOWN');
    const real = app.get(OtpDeliveryService).testOutbox.get(`+91${m}`)!;
    const wrong = real === '000000' ? '111111' : '000000';
    const submit = () =>
      http().post('/api/v1/growth-partners/register').field('challengeId', first.body.challengeId).field('code', wrong)
        .field('fullName', 'Ravi Kumar').field('email', `x${m}@example.test`).field('age', '40').field('gender', 'MALE').field('categoryId', '1').field('consent', 'true')
        .attach('profileImage', PNG, 'p.png').attach('kyc_AADHAAR', PDF, 'a.pdf').attach('kyc_PAN', JPEG, 'b.jpg');
    const codes: string[] = [];
    for (let i = 0; i < 5; i++) codes.push((await submit()).body.error.code);
    expect(codes).toEqual(['OTP_INVALID', 'OTP_INVALID', 'OTP_INVALID', 'OTP_INVALID', 'OTP_ATTEMPTS_EXCEEDED']);
    await pool.query(`UPDATE identity.otp_challenges SET created_at = now() - interval '2 minutes' WHERE mobile_e164 = $1`, [`+91${m}`]);
    expect((await ask()).body.error.code).toBe('ACCOUNT_LOCKED');
  });

  it('records registration and each uploaded document as BUSINESS audit events', async () => {
    const { res } = await register(app);
    const { rows } = await pool.query(
      `SELECT action FROM platform.audit_events WHERE category = 'BUSINESS' AND (entity_id = $1 OR metadata->>'partnerId' = $1::text) ORDER BY id`,
      [res.body.partner.id],
    );
    expect(rows.map((r) => r.action)).toEqual(['PARTNER_REGISTERED', 'KYC_UPLOADED', 'KYC_UPLOADED']);
  });
});
