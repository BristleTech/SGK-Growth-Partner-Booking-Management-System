import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { activePartner } from './booking-helpers';
import { Jar, STRONG_PASSWORD, cookieHeader, createPartner, createStaff, createTestApp, loginPartner, loginStaff, uniqueMobile } from './helpers';
import { testPool } from './test-db';
import { canOpen } from '../src/prm/prm-files.service';

/**
 * GP PRM (Layer 2) Phase 1 — foundation: PRM roles and per-person actions, 7-day partner sign-in, deal IDs, the one
 * status list, PRM settings, PRM files (who may open a full Aadhaar), the partner Projects overview and the Review queue.
 */
jest.setTimeout(30_000);

describe('GP PRM Phase 1 — foundation', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  let subAdmin: Jar;
  let md: Jar;
  const http = () => request(app.getHttpServer());
  const as = (jar: Jar) => ({
    get: (u: string) => http().get(u).set('Cookie', cookieHeader(jar)),
    post: (u: string, b: object = {}) => http().post(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    patch: (u: string, b: object = {}) => http().patch(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    put: (u: string, b: object = {}) => http().put(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
  });
  const email = (p: string) => `${p}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@sgk.test`;
  const perms = async (jar: Jar): Promise<string[]> => (await as(jar).get('/api/v1/auth/me')).body.permissions;

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    admin = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
    subAdmin = await loginStaff(app, (await createStaff(pool, 'SUB_ADMIN')).email);
    md = await loginStaff(app, (await createStaff(pool, 'MD')).email);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  describe('roles and permissions', () => {
    it('Admin has every PRM action; Sub Admin all but PRM settings; MD, CEO view only; BDM view + coordinate; Reception none', async () => {
      const a = (await perms(admin)).filter((p) => p.startsWith('prm.'));
      expect(a).toHaveLength(15);
      const s = (await perms(subAdmin)).filter((p) => p.startsWith('prm.'));
      expect(s).toContain('prm.final_approve');
      expect(s).not.toContain('prm.settings');
      expect(s).toHaveLength(14);
      expect((await perms(md)).filter((p) => p.startsWith('prm.'))).toEqual(['prm.view']);
      // BDM is the partners' point of contact: sees PRM and coordinates (notes, send to a team), never approves (18 Dec 2026).
      const bdm = await loginStaff(app, (await createStaff(pool, 'BDM')).email);
      expect((await perms(bdm)).filter((p) => p.startsWith('prm.')).sort()).toEqual(['prm.coordinate', 'prm.view']);
      const rec = await loginStaff(app, (await createStaff(pool, 'RECEPTION')).email);
      expect((await perms(rec)).filter((p) => p.startsWith('prm.'))).toEqual([]);
    });

    it('Admin creates a PRM team member with only the actions ticked; they set up the authenticator and get exactly those', async () => {
      const e = email('internal');
      const res = await as(admin).post('/api/v1/admin/staff', {
        fullName: 'Priya S.', email: e, role: 'INTERNAL', password: STRONG_PASSWORD, prmPermissions: ['prm.review.internal', 'prm.kyc.verify'],
      });
      expect(res.status).toBe(201);
      expect(res.body.role).toBe('INTERNAL');
      expect(res.body.secondFactorRequired).toBe(true);
      expect(res.body.prmPermissions.sort()).toEqual(['prm.kyc.verify', 'prm.review.internal']);
      const jar = await loginStaff(app, e);
      expect((await perms(jar)).sort()).toEqual(['prm.kyc.verify', 'prm.review.internal', 'prm.view']);
      // No booking screens for PRM teams.
      expect((await as(jar).get('/api/v1/admin/bookings')).status).toBe(403);

      // Changing the actions signs the person out, so the new set applies at once; the change is audited.
      const upd = await as(admin).patch(`/api/v1/admin/staff/${res.body.id}`, { prmPermissions: ['prm.legal.checklist'] });
      expect(upd.status).toBe(200);
      expect(upd.body.prmPermissions).toEqual(['prm.legal.checklist']);
      expect((await as(jar).get('/api/v1/auth/me')).status).toBe(401);
      const jar2 = await loginStaff(app, e);
      expect((await perms(jar2)).sort()).toEqual(['prm.legal.checklist', 'prm.view']);
      const audit = await pool.query(`SELECT before_state, after_state FROM platform.audit_events WHERE action = 'STAFF_PRM_PERMISSIONS_CHANGED' AND entity_id = $1`, [res.body.id]);
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0].after_state.prmPermissions).toEqual(['prm.legal.checklist']);
    });

    it('final approval, PRM settings and view cannot be given per person; leaders and Reception cannot get PRM actions', async () => {
      for (const p of ['prm.final_approve', 'prm.settings', 'prm.view', 'booking.confirm', 'nope']) {
        const r = await as(admin).post('/api/v1/admin/staff', { fullName: 'X', email: email('x'), role: 'LEGAL', password: STRONG_PASSWORD, prmPermissions: [p] });
        expect([p, r.status, r.body.error?.details?.fields?.prmPermissions ? 'field' : '']).toEqual([p, 400, 'field']);
      }
      for (const role of ['MD', 'RECEPTION', 'SUB_ADMIN']) {
        const r = await as(admin).post('/api/v1/admin/staff', {
          fullName: 'X', email: email('y'), role, password: STRONG_PASSWORD, mobile: uniqueMobile(), prmPermissions: ['prm.review.internal'],
        });
        expect([role, r.status]).toEqual([role, 400]);
      }
    });

    it('moving a PRM team member to another role removes their PRM actions', async () => {
      const r = await as(admin).post('/api/v1/admin/staff', { fullName: 'A', email: email('acc'), role: 'ACCOUNTS', password: STRONG_PASSWORD, prmPermissions: ['prm.close'] });
      const moved = await as(admin).patch(`/api/v1/admin/staff/${r.body.id}`, { role: 'RECEPTION' });
      expect(moved.status).toBe(200);
      expect(moved.body.prmPermissions).toEqual([]);
      expect((await pool.query('SELECT count(*)::int AS n FROM identity.staff_user_permissions WHERE staff_user_id = $1', [r.body.id])).rows[0].n).toBe(0);
    });

    it('Sub Admins cannot manage staff (unchanged)', async () => {
      expect((await as(subAdmin).get('/api/v1/admin/staff')).status).toBe(403);
    });
  });

  describe('partner sign-in lasts 7 days (decision 1, cabin booking included)', () => {
    it('a new partner session ends 7 days after sign-in', async () => {
      const m = uniqueMobile();
      const id = await createPartner(pool, m, 'ACTIVE');
      await loginPartner(app, m);
      const { rows } = await pool.query(
        `SELECT extract(epoch FROM expires_at - created_at) / 86400 AS days FROM identity.sessions WHERE subject_id = $1 ORDER BY created_at DESC LIMIT 1`, [id],
      );
      expect(Math.round(Number(rows[0].days))).toBe(7);
    });
  });

  describe('deal IDs and the one status list', () => {
    it('GPL-0001 style IDs, per type, four digits at least; the database refuses a sent deal without an ID', async () => {
      const a = (await pool.query(`SELECT prm.next_deal_code('GPL') AS c`)).rows[0].c;
      const b = (await pool.query(`SELECT prm.next_deal_code('GPI') AS c`)).rows[0].c;
      expect(a).toMatch(/^GPL-\d{4,}$/);
      expect(b).toMatch(/^GPI-\d{4,}$/);
      const p = await createPartner(pool, uniqueMobile(), 'ACTIVE');
      await expect(pool.query(`INSERT INTO prm.deals (deal_type, growth_partner_id, title, status) VALUES ('GPL', $1, 'x', 'SUBMITTED')`, [p])).rejects.toThrow(/deals_code_when_sent/);
      await expect(pool.query(`INSERT INTO prm.deals (deal_type, deal_code, growth_partner_id, title, status) VALUES ('GPL', 'GPI-0009', $1, 'x', 'SUBMITTED')`, [p])).rejects.toThrow(/deals_code_type/);
      const statuses = (await pool.query(`SELECT unnest(enum_range(NULL::prm.deal_status))::text AS s`)).rows.map((r) => r.s);
      expect(statuses).toEqual([
        'DRAFT', 'SUBMITTED', 'RESUBMITTED', 'INTERNAL_REVIEW', 'CHANGES_REQUESTED', 'LEGAL_REVIEW', 'AWAITING_FINAL_APPROVAL', 'GO_AHEAD_SENT',
        'PARTNER_CONFIRMED', 'ADVANCE_DONE', 'REGISTRATION_DONE', 'AGREEMENT_DONE', 'CLOSED', 'COMMISSION_PAID', 'REJECTED', 'WITHDRAWN',
      ]);
    });
  });

  describe('PRM settings (Admin only)', () => {
    it('suggestion lists and offices: add, rename, hide; duplicates refused; every change audited', async () => {
      const add = await as(admin).post('/api/v1/prm/settings/suggestions', { listKey: 'PROJECT_STAGE', label: `Raw land ${Date.now()}` });
      expect(add.status).toBe(201);
      expect((await as(admin).post('/api/v1/prm/settings/suggestions', { listKey: 'PROJECT_STAGE', label: add.body.label.toUpperCase() })).status).toBe(400);
      expect((await as(admin).patch(`/api/v1/prm/settings/suggestions/${add.body.id}`, { isActive: false })).status).toBe(200);
      const off = await as(admin).post('/api/v1/prm/settings/offices', { name: `SGK Head Office ${Date.now()}`, address: '2nd Floor, Devanahalli Road, Bengaluru 562110', mapUrl: 'https://maps.google.com/?q=sgk' });
      expect(off.status).toBe(201);
      expect((await as(admin).post('/api/v1/prm/settings/offices', { name: 'Y', address: 'Z', mapUrl: 'javascript:alert(1)' })).status).toBe(400);
      const v = await as(admin).get('/api/v1/prm/settings');
      expect(v.body.suggestions.find((s: { id: string }) => s.id === add.body.id).isActive).toBe(false);
      expect(v.body.offices.find((o: { id: string }) => o.id === off.body.id).mapUrl).toBe('https://maps.google.com/?q=sgk');
      const n = (await pool.query(`SELECT count(*)::int AS n FROM platform.audit_events WHERE entity_id = ANY($1) AND action LIKE 'PRM_%'`, [[add.body.id, off.body.id]])).rows[0].n;
      expect(n).toBe(3);
    });

    it('commission slabs must start at ₹0 with no gaps and an open last slab; TDS 0–50%', async () => {
      const good = [
        { dealType: 'GPL', minAmount: 0, maxAmount: 30000000, ratePercent: 3 }, { dealType: 'GPL', minAmount: 30000000, maxAmount: null, ratePercent: 4 },
        { dealType: 'GPI', minAmount: 0, maxAmount: null, ratePercent: 1.5 },
      ];
      const ok = await as(admin).put('/api/v1/prm/settings/commission', { slabs: good, tdsPercent: 5 });
      expect(ok.status).toBe(200);
      expect(ok.body.slabs).toHaveLength(3);
      const gap = await as(admin).put('/api/v1/prm/settings/commission', { slabs: [...good.slice(0, 1), { dealType: 'GPL', minAmount: 40000000, maxAmount: null, ratePercent: 4 }, good[2]], tdsPercent: 5 });
      expect(gap.status).toBe(400);
      expect(gap.body.error.details.fields.slabsGPL).toBeDefined();
      expect((await as(admin).put('/api/v1/prm/settings/commission', { slabs: good, tdsPercent: 80 })).status).toBe(400);
      // back to the designs' values for the other tests
      await as(admin).put('/api/v1/prm/settings/commission', {
        slabs: [...good.slice(0, 2), { dealType: 'GPI', minAmount: 0, maxAmount: 30000000, ratePercent: 1.5 }, { dealType: 'GPI', minAmount: 30000000, maxAmount: null, ratePercent: 2 }],
        tdsPercent: 5,
      });
    });

    it('Sub Admin, MD and partners cannot open PRM settings', async () => {
      expect((await as(subAdmin).get('/api/v1/prm/settings')).status).toBe(403);
      expect((await as(md).get('/api/v1/prm/settings')).status).toBe(403);
      expect((await as((await activePartner(app, pool)).jar).get('/api/v1/prm/settings')).status).toBe(403);
    });
  });

  describe('partner Projects', () => {
    it('only ACTIVE partners; overview shows zero counts, the commission rates and the WhatsApp choice (asked once)', async () => {
      const pending = uniqueMobile();
      await createPartner(pool, pending, 'PENDING_ACTIVATION');
      const pj = await loginPartner(app, pending);
      expect((await as(pj).get('/api/v1/prm/me')).body.error.code).toBe('GP_NOT_ACTIVE');

      const p = await activePartner(app, pool);
      const o = await as(p.jar).get('/api/v1/prm/me');
      expect(o.status).toBe(200);
      expect(o.body.whatsappOptIn).toBeNull();
      expect(o.body.counts).toEqual({ DRAFT: 0, IN_REVIEW: 0, ACTION_NEEDED: 0, IN_PROGRESS: 0, CLOSED: 0, NOT_APPROVED: 0 });
      expect(o.body.slabs.filter((s: { dealType: string }) => s.dealType === 'GPL').map((s: { ratePercent: number }) => s.ratePercent)).toEqual([3, 4]);
      expect((await as(p.jar).post('/api/v1/prm/me/whatsapp', { optIn: 'yes' })).status).toBe(400);
      expect((await as(p.jar).post('/api/v1/prm/me/whatsapp', { optIn: true })).body).toEqual({ whatsappOptIn: true });
      expect((await as(p.jar).get('/api/v1/prm/me')).body.whatsappOptIn).toBe(true);
      expect((await as(p.jar).get('/api/v1/prm/deals')).body.items).toEqual([]);
      expect((await as(p.jar).get('/api/v1/prm/admin/queue')).status).toBe(403);
    });
  });

  describe('PRM files: who may open a full Aadhaar (answered 17 Dec 2026)', () => {
    it('rules: staff with Verify KYC only; partner only while their own deal is a draft; other files for PRM staff and the owner', () => {
      const staff = (p: string[]) => ({ kind: 'STAFF' as const, permissions: p, isOwner: false, isDraft: false });
      expect(canOpen('OWNER_AADHAAR', staff(['prm.view', 'prm.kyc.verify']))).toBe(true);
      expect(canOpen('OWNER_AADHAAR', staff(['prm.view']))).toBe(false);
      expect(canOpen('CO_INVESTOR_AADHAAR', staff(['prm.view', 'prm.final_approve']))).toBe(false);
      expect(canOpen('SITE_PHOTO', staff(['prm.view']))).toBe(true);
      expect(canOpen('SITE_PHOTO', staff([]))).toBe(false);
      const partner = (isOwner: boolean, isDraft: boolean) => ({ kind: 'PARTNER' as const, permissions: [], isOwner, isDraft });
      expect(canOpen('OWNER_AADHAAR', partner(true, true))).toBe(true);
      expect(canOpen('OWNER_AADHAAR', partner(true, false))).toBe(false);
      expect(canOpen('LAND_DOCUMENT', partner(true, false))).toBe(true);
      expect(canOpen('LAND_DOCUMENT', partner(false, false))).toBe(false);
    });

    it('view links: full Aadhaar for Admin (logged by name); masked for MD; the owner partner after submit cannot; another partner gets 404', async () => {
      const owner = await activePartner(app, pool);
      const other = await activePartner(app, pool);
      const code = (await pool.query(`SELECT prm.next_deal_code('GPL') AS c`)).rows[0].c;
      const deal = (await pool.query(
        `INSERT INTO prm.deals (deal_type, deal_code, growth_partner_id, title, status, submitted_at) VALUES ('GPL', $1, $2, 'Test land', 'SUBMITTED', now()) RETURNING id`,
        [code, owner.id],
      )).rows[0].id;
      const file = async (kind: string, last4: string | null) => (await pool.query(
        `INSERT INTO prm.files (deal_id, growth_partner_id, kind, storage_key, mime_type, original_filename, size_bytes, sha256, aadhaar_last4, uploaded_by_type, uploaded_by_id)
         VALUES ($1, $2, $3, 'prm/' || gen_random_uuid() || '/' || gen_random_uuid(), 'image/jpeg', 'x.jpg', 10, repeat('a', 64), $4, 'GROWTH_PARTNER', $2) RETURNING id`,
        [deal, owner.id, kind, last4],
      )).rows[0].id;
      const aadhaar = await file('OWNER_AADHAAR', '4821');
      const photo = await file('SITE_PHOTO', null);

      const a = await as(admin).get(`/api/v1/prm/files/${aadhaar}/url`);
      expect(a.status).toBe(200);
      expect(a.body.url).toMatch(/^\/api\/v1\/files\//);
      const log = await pool.query(`SELECT actor_role, metadata FROM platform.audit_events WHERE action = 'PRM_AADHAAR_OPENED' AND entity_id = $1`, [aadhaar]);
      expect(log.rows).toHaveLength(1);
      expect(log.rows[0].metadata.dealCode).toBe(code);

      expect((await as(md).get(`/api/v1/prm/files/${aadhaar}/url`)).status).toBe(403);
      expect((await as(md).get(`/api/v1/prm/files/${photo}/url`)).status).toBe(200);
      expect((await as(owner.jar).get(`/api/v1/prm/files/${aadhaar}/url`)).status).toBe(403);
      expect((await as(owner.jar).get(`/api/v1/prm/files/${photo}/url`)).status).toBe(200);
      expect((await as(other.jar).get(`/api/v1/prm/files/${photo}/url`)).status).toBe(404);
      const rec = await loginStaff(app, (await createStaff(pool, 'RECEPTION')).email);
      expect((await as(rec).get(`/api/v1/prm/files/${photo}/url`)).status).toBe(403);

      // The Review queue lists the sent deal; "Waiting on me" for Admin includes it (internal review is theirs).
      const q = await as(admin).get('/api/v1/prm/admin/queue?chip=WAITING_ON_ME');
      expect(q.status).toBe(200);
      expect(q.body.items.map((r: { dealCode: string }) => r.dealCode)).toContain(code);
      expect((await as(md).get('/api/v1/prm/admin/queue?chip=WAITING_ON_ME')).body.items.map((r: { dealCode: string }) => r.dealCode)).not.toContain(code);
      expect((await as(owner.jar).get('/api/v1/prm/deals')).body.items[0]).toMatchObject({ dealCode: code, group: 'IN_REVIEW' });
    });
  });
});
