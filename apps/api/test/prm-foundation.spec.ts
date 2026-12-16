import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { activePartner } from './booking-helpers';
import { Jar, cookieHeader, createStaff, createTestApp, loginStaff } from './helpers';
import { testPool } from './test-db';

/** GP PRM Phase 1 — Foundation (migration 0049, founder-approved plan of 2026-12-16). */
describe('GP PRM Phase 1 — foundation', () => {
  let app: INestApplication;
  let pool: Pool;
  let adminJar: Jar;
  const http = () => request(app.getHttpServer());
  const as = (jar: Jar, method: 'get' | 'post' | 'patch' | 'put', url: string) =>
    (http()[method](url) as request.Test).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '');
  const perms = async (jar: Jar): Promise<string[]> => (await as(jar, 'get', '/api/v1/auth/me')).body.permissions ?? [];
  const prmOnly = (p: string[]) => p.filter((c) => c.startsWith('prm.')).sort();

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    adminJar = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  describe('partner sign-in', () => {
    it('lasts 7 days for the whole partner panel', async () => {
      const gp = await activePartner(app, pool);
      const { rows } = await pool.query(
        `SELECT extract(epoch FROM expires_at - created_at)::int AS s FROM identity.sessions
          WHERE subject_type = 'GROWTH_PARTNER' AND subject_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [gp.id],
      );
      expect(Math.round(rows[0].s / 86_400)).toBe(7);
    });
  });

  describe('deal statuses and IDs (enforced by PostgreSQL)', () => {
    let partnerId: string;
    beforeAll(async () => {
      partnerId = (await activePartner(app, pool)).id;
    });
    const newDeal = async (type: 'GPL' | 'GPI') => (await pool.query<{ id: string; code: string }>(
      `INSERT INTO prm.deals (code, deal_type, growth_partner_id, name, status) VALUES (prm.next_deal_code($1), $1, $2, 'Test', 'SUBMITTED') RETURNING id, code`,
      [type, partnerId],
    )).rows[0];
    const move = (id: string, status: string) => pool.query('UPDATE prm.deals SET status = $2 WHERE id = $1', [id, status]);
    const walk = async (id: string, path: string[]) => {
      for (const s of path) await move(id, s);
    };

    it('numbers deals per type, GPL-0001 style, never reusing a number', async () => {
      const a = await newDeal('GPL');
      const b = await newDeal('GPL');
      const c = await newDeal('GPI');
      expect(a.code).toMatch(/^GPL-\d{4}$/);
      expect(Number(b.code.slice(4))).toBe(Number(a.code.slice(4)) + 1);
      expect(c.code).toMatch(/^GPI-\d{4}$/);
      await walk(a.id, ['INTERNAL_REVIEW', 'REJECTED']);
      expect(Number((await newDeal('GPL')).code.slice(4))).toBe(Number(b.code.slice(4)) + 1);
    });

    it('a land deal (GPL) runs the full path, with Registration', async () => {
      const d = await newDeal('GPL');
      await walk(d.id, ['INTERNAL_REVIEW', 'CHANGES_REQUESTED', 'RESUBMITTED', 'INTERNAL_REVIEW', 'LEGAL_REVIEW',
        'AWAITING_FINAL_APPROVAL', 'GO_AHEAD_SENT', 'PARTNER_CONFIRMED', 'ADVANCE_DONE', 'REGISTRATION_DONE', 'AGREEMENT_DONE',
        'CLOSED', 'COMMISSION_PAID']);
      expect((await pool.query('SELECT status FROM prm.deals WHERE id = $1', [d.id])).rows[0].status).toBe('COMMISSION_PAID');
    });

    it('an investment (GPI) has no Registration and may skip legal review', async () => {
      const d = await newDeal('GPI');
      await walk(d.id, ['INTERNAL_REVIEW', 'AWAITING_FINAL_APPROVAL', 'GO_AHEAD_SENT', 'PARTNER_CONFIRMED', 'ADVANCE_DONE']);
      await expect(move(d.id, 'REGISTRATION_DONE')).rejects.toThrow(/PRM_INVALID_STATUS_MOVE/);
      await move(d.id, 'AGREEMENT_DONE');
    });

    it('refuses moves that are not on the list', async () => {
      const gpl = await newDeal('GPL');
      await expect(move(gpl.id, 'GO_AHEAD_SENT')).rejects.toThrow(/PRM_INVALID_STATUS_MOVE/);
      await walk(gpl.id, ['INTERNAL_REVIEW']);
      // A land deal always needs the legal review.
      await expect(move(gpl.id, 'AWAITING_FINAL_APPROVAL')).rejects.toThrow(/PRM_INVALID_STATUS_MOVE/);
      await walk(gpl.id, ['LEGAL_REVIEW', 'AWAITING_FINAL_APPROVAL', 'GO_AHEAD_SENT', 'PARTNER_CONFIRMED', 'ADVANCE_DONE']);
      // No withdrawing after the Advance.
      await expect(move(gpl.id, 'WITHDRAWN')).rejects.toThrow(/PRM_INVALID_STATUS_MOVE/);
      await expect(move(gpl.id, 'AGREEMENT_DONE')).rejects.toThrow(/PRM_INVALID_STATUS_MOVE/);
    });

    it('a new deal starts as Draft or Submitted; a submitted deal must have its ID; the type never changes', async () => {
      await expect(pool.query(`INSERT INTO prm.deals (code, deal_type, growth_partner_id, status) VALUES ('GPL-9999', 'GPL', $1, 'CLOSED')`, [partnerId]))
        .rejects.toThrow(/PRM_INVALID_STATUS_MOVE/);
      await expect(pool.query(`INSERT INTO prm.deals (deal_type, growth_partner_id, status) VALUES ('GPL', $1, 'SUBMITTED')`, [partnerId]))
        .rejects.toThrow(/deal_code_once_submitted/);
      const draft = (await pool.query(`INSERT INTO prm.deals (deal_type, growth_partner_id) VALUES ('GPL', $1) RETURNING id`, [partnerId])).rows[0];
      await expect(pool.query(`UPDATE prm.deals SET deal_type = 'GPI' WHERE id = $1`, [draft.id])).rejects.toThrow(/PRM_DEAL_TYPE_FIXED/);
    });
  });

  describe('staff permissions', () => {
    it('Admin has every PRM action; Sub Admin all but settings and clear Aadhaar; MD/CEO/BDM view only; Reception none', async () => {
      const all = ['prm.aadhaar.clear', 'prm.appointment', 'prm.approve', 'prm.close', 'prm.kyc.verify', 'prm.payment.record',
        'prm.publish', 'prm.review.internal', 'prm.review.legal', 'prm.settings', 'prm.stage.record', 'prm.view'];
      expect(prmOnly(await perms(adminJar))).toEqual(all);
      const sub = await loginStaff(app, (await createStaff(pool, 'SUB_ADMIN')).email);
      expect(prmOnly(await perms(sub))).toEqual(all.filter((p) => p !== 'prm.settings' && p !== 'prm.aadhaar.clear'));
      for (const role of ['MD', 'CEO', 'BDM']) {
        expect(prmOnly(await perms(await loginStaff(app, (await createStaff(pool, role)).email)))).toEqual(['prm.view']);
      }
      expect(prmOnly(await perms(await loginStaff(app, (await createStaff(pool, 'RECEPTION')).email)))).toEqual([]);
    });

    it('lists the actions Admin can tick per person (never final approval, settings or clear Aadhaar)', async () => {
      const res = await as(adminJar, 'get', '/api/v1/admin/staff/prm-permissions');
      expect(res.status).toBe(200);
      const codes = res.body.items.map((i: { code: string }) => i.code);
      expect(codes).toEqual(['prm.view', 'prm.kyc.verify', 'prm.review.internal', 'prm.review.legal', 'prm.appointment',
        'prm.payment.record', 'prm.stage.record', 'prm.close', 'prm.publish']);
      expect(res.body.items[0].description).toBeTruthy();
    });

    it('Admin ticks PRM actions for a staff member; they apply at once; View is added automatically; untick removes them', async () => {
      const staff = await createStaff(pool, 'RECEPTION');
      const jar = await loginStaff(app, staff.email);
      expect((await as(jar, 'get', '/api/v1/admin/prm/deals')).status).toBe(403);

      const res = await as(adminJar, 'patch', `/api/v1/admin/staff/${staff.id}`).send({ prmPermissions: ['prm.review.legal'] });
      expect(res.status).toBe(200);
      expect(res.body.prmPermissions).toEqual(['prm.view', 'prm.review.legal']);
      // Same session, no sign-out needed; booking permissions untouched.
      expect(prmOnly(await perms(jar))).toEqual(['prm.review.legal', 'prm.view']);
      expect(await perms(jar)).toContain('checkin.create');
      expect((await as(jar, 'get', '/api/v1/admin/prm/deals')).status).toBe(200);
      expect((await as(jar, 'get', '/api/v1/admin/prm/settings')).status).toBe(200);
      expect((await as(jar, 'post', '/api/v1/admin/prm/settings/offices').send({ name: 'X', address: 'Somewhere in Bengaluru' })).status).toBe(403);

      const list = await as(adminJar, 'get', '/api/v1/admin/staff');
      expect(list.body.items.find((s: { id: string }) => s.id === staff.id).prmPermissions).toEqual(['prm.view', 'prm.review.legal']);
      const audit = await pool.query(`SELECT action FROM platform.audit_events WHERE entity_id = $1 ORDER BY id DESC LIMIT 1`, [staff.id]);
      expect(audit.rows[0].action).toBe('STAFF_PRM_PERMISSIONS_CHANGED');

      expect((await as(adminJar, 'patch', `/api/v1/admin/staff/${staff.id}`).send({ prmPermissions: [] })).body.prmPermissions).toEqual([]);
      expect(prmOnly(await perms(jar))).toEqual([]);
      expect((await as(jar, 'get', '/api/v1/admin/prm/deals')).status).toBe(403);
    });

    it('final approval, settings and clear Aadhaar can never be ticked for a person', async () => {
      const staff = await createStaff(pool, 'RECEPTION');
      for (const code of ['prm.approve', 'prm.settings', 'prm.aadhaar.clear', 'booking.confirm', 'nonsense']) {
        const res = await as(adminJar, 'patch', `/api/v1/admin/staff/${staff.id}`).send({ prmPermissions: [code] });
        expect([code, res.status, Object.keys(res.body.error?.details?.fields ?? {})]).toEqual([code, 400, ['prmPermissions']]);
      }
      // The database refuses it too.
      await expect(pool.query(
        `INSERT INTO identity.staff_user_permissions (staff_user_id, permission_id, granted_by) SELECT $1, id, $1 FROM identity.permissions WHERE code = 'prm.approve'`,
        [staff.id],
      )).rejects.toThrow(/PERMISSION_NOT_GRANTABLE/);
    });
  });

  describe('PRM settings (Admin)', () => {
    it('suggestion lists: add, refuse duplicates (any case), rename and switch off', async () => {
      const label = `Stage ${Date.now()}`;
      const add = await as(adminJar, 'post', '/api/v1/admin/prm/settings/options').send({ listKey: 'PROJECT_STAGE', label });
      expect([add.status, add.body.label, add.body.isActive]).toEqual([201, label, true]);
      const dup = await as(adminJar, 'post', '/api/v1/admin/prm/settings/options').send({ listKey: 'PROJECT_STAGE', label: label.toUpperCase() });
      expect([dup.status, dup.body.error.details.fields.label]).toEqual([400, 'This option is already in the list']);
      expect((await as(adminJar, 'post', '/api/v1/admin/prm/settings/options').send({ listKey: 'OTHER', label: 'x' })).status).toBe(400);
      const off = await as(adminJar, 'patch', `/api/v1/admin/prm/settings/options/${add.body.id}`).send({ isActive: false, label: `${label} (old)` });
      expect([off.status, off.body.isActive, off.body.label]).toEqual([200, false, `${label} (old)`]);
      const read = await as(adminJar, 'get', '/api/v1/admin/prm/settings');
      expect(read.body.options.find((o: { id: string }) => o.id === add.body.id).isActive).toBe(false);
    });

    it('offices need a full address', async () => {
      const name = `Head office ${Date.now()}`;
      expect((await as(adminJar, 'post', '/api/v1/admin/prm/settings/offices').send({ name, address: 'short' })).status).toBe(400);
      const ok = await as(adminJar, 'post', '/api/v1/admin/prm/settings/offices').send({ name, address: '12, MG Road, Bengaluru 560001' });
      expect(ok.status).toBe(201);
      const upd = await as(adminJar, 'patch', `/api/v1/admin/prm/settings/offices/${ok.body.id}`).send({ isActive: false });
      expect(upd.body.isActive).toBe(false);
    });

    it('commission slabs: one table per type, no overlaps, numbers never edited', async () => {
      const add = (b: object) => as(adminJar, 'post', '/api/v1/admin/prm/settings/slabs').send(b);
      const a = await add({ dealType: 'GPL', minValueRupees: 0, maxValueRupees: 30_000_000, percent: 3 });
      expect(a.status).toBe(201);
      const b = await add({ dealType: 'GPL', minValueRupees: 30_000_000, maxValueRupees: null, percent: 4 });
      expect(b.status).toBe(201);
      // Same band for GPI is fine (separate table per type).
      expect((await add({ dealType: 'GPI', minValueRupees: 0, maxValueRupees: 30_000_000, percent: 1.5 })).status).toBe(201);
      const clash = await add({ dealType: 'GPL', minValueRupees: 10_000_000, maxValueRupees: 40_000_000, percent: 2 });
      expect([clash.status, clash.body.error.details.fields.minValueRupees]).toEqual([400, expect.stringMatching(/^Overlaps the GPL slab/)]);
      expect((await add({ dealType: 'GPL', minValueRupees: 5, maxValueRupees: 5, percent: 2 })).status).toBe(400);
      expect((await add({ dealType: 'GPL', minValueRupees: 0, maxValueRupees: 1, percent: 0 })).status).toBe(400);
      expect((await add({ dealType: 'GPL', minValueRupees: 1.5, maxValueRupees: 10, percent: 1 })).status).toBe(400);

      expect((await as(adminJar, 'patch', `/api/v1/admin/prm/settings/slabs/${a.body.id}`).send({ percent: 9 })).status).toBe(400);
      expect((await as(adminJar, 'patch', `/api/v1/admin/prm/settings/slabs/${a.body.id}`).send({ isActive: false })).body.isActive).toBe(false);
      expect((await add({ dealType: 'GPL', minValueRupees: 0, maxValueRupees: 30_000_000, percent: 3.25 })).status).toBe(201);
      // The old slab cannot come back while a new one covers its band.
      expect((await as(adminJar, 'patch', `/api/v1/admin/prm/settings/slabs/${a.body.id}`).send({ isActive: true })).status).toBe(400);
    });

    it('TDS rate starts unset and can be set by Admin', async () => {
      const set = await as(adminJar, 'put', '/api/v1/admin/prm/settings/tds').send({ tdsPercent: 5 });
      expect([set.status, set.body.tdsPercent]).toEqual([200, 5]);
      expect((await as(adminJar, 'get', '/api/v1/admin/prm/settings')).body.tdsPercent).toBe(5);
      expect((await as(adminJar, 'put', '/api/v1/admin/prm/settings/tds').send({ tdsPercent: 60 })).status).toBe(400);
      expect((await as(adminJar, 'put', '/api/v1/admin/prm/settings/tds').send({ tdsPercent: null })).body.tdsPercent).toBe(null);
    });
  });

  describe('partner Projects home', () => {
    it('asks once for WhatsApp updates, records the answer with its wording, shows only own deals', async () => {
      const gp = await activePartner(app, pool);
      const other = await activePartner(app, pool);
      await pool.query(`INSERT INTO prm.deals (code, deal_type, growth_partner_id, name, status) VALUES (prm.next_deal_code('GPL'), 'GPL', $1, 'Other partner land', 'SUBMITTED')`, [other.id]);
      const home = await as(gp.jar, 'get', '/api/v1/prm/home');
      expect(home.status).toBe(200);
      expect(home.body.whatsapp).toEqual({ answered: false, optIn: null, consentText: expect.stringContaining('WhatsApp') });
      expect(home.body.deals).toEqual([]);

      expect((await as(gp.jar, 'put', '/api/v1/prm/whatsapp-preference').send({ optIn: 'yes' })).status).toBe(400);
      const set = await as(gp.jar, 'put', '/api/v1/prm/whatsapp-preference').send({ optIn: true });
      expect(set.body).toEqual({ answered: true, optIn: true });
      expect((await as(gp.jar, 'get', '/api/v1/prm/home')).body.whatsapp.answered).toBe(true);
      const row = await pool.query('SELECT whatsapp_opt_in, consent_text FROM prm.partner_preferences WHERE growth_partner_id = $1', [gp.id]);
      expect(row.rows[0].whatsapp_opt_in).toBe(true);
      expect(row.rows[0].consent_text).toMatch(/Login codes still come by email/);
      // Changing the answer later is allowed and recorded.
      await as(gp.jar, 'put', '/api/v1/prm/whatsapp-preference').send({ optIn: false });
      const audit = await pool.query(`SELECT count(*)::int AS n FROM platform.audit_events WHERE action = 'PRM_WHATSAPP_PREFERENCE_SET' AND actor_id = $1`, [gp.id]);
      expect(audit.rows[0].n).toBe(2);
    });

    it('staff see submitted deals with the partner name, never drafts', async () => {
      const gp = await activePartner(app, pool);
      await pool.query(`INSERT INTO prm.deals (deal_type, growth_partner_id, name) VALUES ('GPL', $1, 'A draft')`, [gp.id]);
      const sub = (await pool.query(`INSERT INTO prm.deals (code, deal_type, growth_partner_id, name, status) VALUES (prm.next_deal_code('GPI'), 'GPI', $1, 'Sent in', 'SUBMITTED') RETURNING id`, [gp.id])).rows[0];
      const res = await as(adminJar, 'get', '/api/v1/admin/prm/deals?type=GPI');
      const mine = res.body.items.filter((d: { partnerName: string; id: string }) => d.id === sub.id);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ dealType: 'GPI', status: 'SUBMITTED', partnerName: 'Test Partner' });
      expect(res.body.items.some((d: { name: string }) => d.name === 'A draft')).toBe(false);
    });
  });
});
