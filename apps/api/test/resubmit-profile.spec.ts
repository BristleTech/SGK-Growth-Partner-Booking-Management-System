import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { ensureActivePartner } from '../src/partners/active-partner';
import { JPEG, PDF, PNG, register } from './fixtures';
import { cookieHeader, createPartner, createStaff, createTestApp, Jar, loginStaff, uniqueMobile } from './helpers';
import { testPool } from './test-db';

describe('Phase 3 — resubmission and profile', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  const http = () => request(app.getHttpServer());

  const reject = (id: string) =>
    http().post(`/api/v1/admin/growth-partners/${id}/reject`).set('Cookie', cookieHeader(admin)).set('X-CSRF-Token', admin.sgk_csrf).send({ reasonCode: 'DOCUMENT_UNCLEAR' });

  function resubmit(jar: Jar, fields: Record<string, string>, files: Record<string, { buf: Buffer; name: string }> = {}, csrf = true) {
    let r = http().post('/api/v1/growth-partners/me/resubmit').set('Cookie', cookieHeader(jar));
    if (csrf) r = r.set('X-CSRF-Token', jar.sgk_csrf);
    const base = { fullName: 'Ravi K', email: `r${Date.now()}${Math.random().toString(36).slice(2, 6)}@example.test`, age: '43', gender: 'MALE', categoryId: '2', consent: 'true' };
    for (const [k, v] of Object.entries({ ...base, ...fields })) r = r.field(k, v);
    for (const [k, f] of Object.entries(files)) r = r.attach(k, f.buf, { filename: f.name });
    return r;
  }

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    admin = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('only a rejected partner can resubmit', async () => {
    const { jar } = await register(app);
    const res = await resubmit(jar, {});
    expect(res.body.error.code).toBe('NOT_ALLOWED_IN_STATUS');
  });

  it('corrects details and KYC, keeps the mobile, and goes back to review as "Resubmitted · awaiting review" (P3-6 = A)', async () => {
    const { res, jar, mobile } = await register(app);
    const id = res.body.partner.id;
    await reject(id);
    // Phase 13: the verified email stays the same (a verified address cannot be replaced at resubmission)
    const r = await resubmit(jar, { fullName: 'Ravi Kumar Reddy', email: `ravi.${mobile}@example.test`, removeKycTypes: 'AADHAAR', mobile: '9999999999' },
      { kyc_PAN: { buf: PDF, name: 'pan-clear.pdf' }, kyc_VOTER_ID: { buf: PNG, name: 'v.png' }, profileImage: { buf: JPEG, name: 'new.jpg' } });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'PENDING_ACTIVATION', kycStatus: 'RESUBMITTED_AWAITING_REVIEW' });
    const p = (await pool.query('SELECT full_name, mobile_e164, resubmission_count, category_id FROM partner.growth_partners WHERE id = $1', [id])).rows[0];
    expect(p).toEqual({ full_name: 'Ravi Kumar Reddy', mobile_e164: `+91${mobile}`, resubmission_count: 1, category_id: 2 });
    const docs = (await pool.query('SELECT document_type, is_current, replaced_at IS NOT NULL AS replaced FROM partner.kyc_documents WHERE growth_partner_id = $1 ORDER BY document_type, uploaded_at', [id])).rows;
    // bank proof and signature (registration V2) are kept as they are
    expect(docs).toEqual([
      { document_type: 'AADHAAR', is_current: false, replaced: true },
      { document_type: 'PAN', is_current: false, replaced: true },
      { document_type: 'PAN', is_current: true, replaced: false },
      { document_type: 'VOTER_ID', is_current: true, replaced: false },
      { document_type: 'BANK_PROOF', is_current: true, replaced: false },
      { document_type: 'SIGNATURE', is_current: true, replaced: false },
    ]);
    const actions = (await pool.query(`SELECT action FROM platform.audit_events WHERE entity_id = $1::uuid OR metadata->>'partnerId' = $1::text ORDER BY id`, [id])).rows.map((x) => x.action);
    expect(actions).toEqual(expect.arrayContaining(['PARTNER_REJECTED', 'KYC_REPLACED', 'KYC_REMOVED', 'PARTNER_RESUBMITTED']));
  });

  it('still needs 2 KYC types, consent and the CSRF header on resubmission', async () => {
    const { res, jar } = await register(app);
    await reject(res.body.partner.id);
    expect((await resubmit(jar, { removeKycTypes: 'PAN' })).body.error.details.fields.kyc).toMatch(/at least 2/);
    expect((await resubmit(jar, { consent: 'false' })).body.error.details.fields.consent).toBeDefined();
    expect((await resubmit(jar, {}, {}, false)).status).toBe(403);
  });

  it('gives the generic answer if the new email belongs to someone else (P3-1)', async () => {
    const other = await register(app);
    const { res, jar } = await register(app);
    await reject(res.body.partner.id);
    // Phase 13: only an account without a verified email (created before email OTP) can still change its email
    await pool.query('UPDATE partner.growth_partners SET email_verified_at = NULL WHERE id = $1', [res.body.partner.id]);
    const r = await resubmit(jar, { email: `ravi.${other.mobile}@example.test` });
    expect(r.body.error.code).toBe('REGISTRATION_NOT_COMPLETED');
  });

  it('has no resubmission limit by default, and applies one if the setting is changed (D07)', async () => {
    const { res, jar, mobile } = await register(app);
    const id = res.body.partner.id;
    const same = { email: `ravi.${mobile}@example.test` }; // Phase 13: the verified email is kept
    for (let i = 0; i < 2; i++) {
      await reject(id);
      expect((await resubmit(jar, same)).status).toBe(200);
    }
    await pool.query(`UPDATE platform.system_settings SET value = '2' WHERE key = 'gp_resubmission_limit'`);
    try {
      await reject(id);
      const blocked = await resubmit(jar, same);
      expect(blocked.body.error).toMatchObject({ code: 'NOT_ALLOWED_IN_STATUS', details: { reason: 'RESUBMISSION_LIMIT_REACHED' } });
    } finally {
      await pool.query(`UPDATE platform.system_settings SET value = 'null' WHERE key = 'gp_resubmission_limit'`);
    }
  });

  it('lets a partner edit only company, designation and location (D03, P3-5)', async () => {
    const { jar } = await register(app);
    const patch = (body: object) => http().patch('/api/v1/growth-partners/me').set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf).send(body);
    const ok = await patch({ company: 'Reddy Estates', designation: 'Director', location: 'Hyderabad' });
    expect(ok.body).toMatchObject({ company: 'Reddy Estates', designation: 'Director', location: 'Hyderabad' });
    expect((await patch({ mobile: '9876500000' })).status).toBe(400);
    expect((await patch({ fullName: 'Someone Else' })).status).toBe(400);
    expect((await patch({ company: 'x'.repeat(121) })).status).toBe(400);
    const audit = await pool.query(`SELECT count(*)::int AS n FROM platform.audit_events WHERE action = 'PROFILE_UPDATED' AND entity_id = $1`, [ok.body.id]);
    expect(audit.rows[0].n).toBe(1);
  });

  it('shows the partner their own profile picture through a private link of the right type', async () => {
    const { jar } = await register(app);
    const me = await http().get('/api/v1/growth-partners/me').set('Cookie', cookieHeader(jar));
    const img = await http().get(me.body.profileImageUrl);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
  });

  it('keeps partner endpoints for partners only', async () => {
    const r = await loginStaff(app, (await createStaff(pool, 'RECEPTION')).email);
    expect((await http().get('/api/v1/growth-partners/me').set('Cookie', cookieHeader(r))).status).toBe(403);
  });

  it('blocks anything that needs an ACTIVE partner until activation (PRD §08, used by booking in Phase 5)', async () => {
    const pending = await createPartner(pool, uniqueMobile(), 'PENDING_ACTIVATION');
    const active = await createPartner(pool, uniqueMobile(), 'ACTIVE');
    await expect(ensureActivePartner(pool, pending)).rejects.toMatchObject({ code: 'GP_NOT_ACTIVE' });
    await expect(ensureActivePartner(pool, active)).resolves.toBeUndefined();
  });
});
