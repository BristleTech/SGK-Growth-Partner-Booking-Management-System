import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { cookieHeader, createPartner, createStaff, createTestApp, loginPartner, loginStaff, uniqueMobile } from './helpers';
import { testPool } from './test-db';

/** Schema V1.2 §14.2 as approved. Unassigned: booking.override, Reception booking.create (C04). meeting.complete and booking.no_show granted to Admin and Reception in Phase 10 (C17, R2). */
const EXPECTED: Record<string, string[]> = {
  ADMIN: [
    'audit.view', 'booking.cancel', 'booking.confirm', 'booking.create', 'booking.modify', 'booking.no_show', 'booking.reject', 'booking.route',
    'booking.view.all', 'cabin.block', 'checkin.create', 'guest.view.all',
    // IRM (0064): Admin has every irm.* action.
    'irm.bank.verify', 'irm.dates.change', 'irm.investor.manage', 'irm.payment.record', 'irm.payout.record', 'irm.project.setup',
    'irm.settings', 'irm.update.post', 'irm.update.publish', 'irm.view',
    'kyc.view', 'meeting.complete', 'partner.activate', 'partner.reject',
    'partner.view',
    // PRM (0051): Admin has every prm.* action; Sub Admin all but prm.settings.
    'prm.appointment.book', 'prm.close', 'prm.commission.payout', 'prm.coordinate', 'prm.final_approve', 'prm.kyc.verify', 'prm.legal.checklist',
    'prm.projects.publish', 'prm.record.payments', 'prm.record.registration', 'prm.reports', 'prm.review.internal', 'prm.schedule.manage',
    'prm.settings', 'prm.view',
    'records.delete', 'reports.view', 'settings.manage', 'staff.manage', // + booking.no_show, meeting.complete: R2 (Phase 10)
  ],
  // Project Manager (0066–0067): sees IRM and posts site updates only.
  PROJECT_MANAGER: ['irm.update.post', 'irm.view'],
  // Sub Admin (0046–0047): Admin minus staff.manage, settings.manage, audit.view and records.delete (0073).
  SUB_ADMIN: [
    'booking.cancel', 'booking.confirm', 'booking.create', 'booking.modify', 'booking.no_show', 'booking.reject', 'booking.route',
    'booking.view.all', 'cabin.block', 'checkin.create', 'guest.view.all',
    // IRM (0064): Sub Admin all but irm.settings and irm.dates.change.
    'irm.bank.verify', 'irm.investor.manage', 'irm.payment.record', 'irm.payout.record', 'irm.project.setup',
    'irm.update.post', 'irm.update.publish', 'irm.view',
    'kyc.view', 'meeting.complete', 'partner.activate', 'partner.reject',
    'partner.view',
    // PRM (0051): Admin has every prm.* action; Sub Admin all but prm.settings.
    'prm.appointment.book', 'prm.close', 'prm.commission.payout', 'prm.coordinate', 'prm.final_approve', 'prm.kyc.verify', 'prm.legal.checklist',
    'prm.projects.publish', 'prm.record.payments', 'prm.record.registration', 'prm.reports', 'prm.review.internal', 'prm.schedule.manage',
    'prm.view',
    'reports.view',
  ],
  RECEPTION: ['booking.no_show', 'checkin.create', 'meeting.complete'], // R2 (Phase 10)
  MD: ['booking.view.routed', 'irm.view', 'leadership.md.decide', 'prm.view'], // irm.view: IRM read-only (0064)
  CEO: ['booking.view.routed', 'irm.view', 'leadership.ceo.decide', 'prm.view'],
  BDM: ['booking.view.routed', 'irm.view', 'leadership.bdm.decide', 'prm.coordinate', 'prm.view'],
  // PRM roles (0050–0051): view only by role; extra actions are ticked per person.
  INTERNAL: ['prm.view'],
  LEGAL: ['prm.view'],
  ACCOUNTS: ['prm.view'],
};

describe('Phase 2 — roles and permissions', () => {
  let app: INestApplication;
  let pool: Pool;
  let adminJar: Record<string, string>;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    const a = await createStaff(pool, 'ADMIN');
    adminJar = await loginStaff(app, a.email);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('stores exactly the approved role → permission table', async () => {
    const { rows } = await pool.query(
      `SELECT r.code, array_agg(p.code ORDER BY p.code) AS perms FROM identity.roles r
         LEFT JOIN identity.role_permissions rp ON rp.role_id = r.id LEFT JOIN identity.permissions p ON p.id = rp.permission_id
        GROUP BY r.code`,
    );
    const actual = Object.fromEntries(rows.map((r) => [r.code, r.perms]));
    expect(actual).toEqual(EXPECTED);
  });

  it('keeps each leader to their own decision permission only', () => {
    expect(EXPECTED.MD).not.toContain('leadership.ceo.decide');
    expect(EXPECTED.MD).not.toContain('leadership.bdm.decide');
    expect(EXPECTED.CEO).not.toContain('leadership.md.decide');
    expect(EXPECTED.BDM).not.toContain('leadership.md.decide');
    expect(EXPECTED.BDM).not.toContain('leadership.ceo.decide');
  });

  it('allows only one role per staff person (C41)', async () => {
    const r = await createStaff(pool, 'RECEPTION');
    await expect(
      pool.query(`INSERT INTO identity.staff_user_roles (staff_user_id, role_id) SELECT $1, id FROM identity.roles WHERE code = 'MD'`, [r.id]),
    ).rejects.toThrow(/ux_staff_user_roles_one_role/);
  });

  it('lets only an Admin use staff management', async () => {
    expect((await http().get('/api/v1/admin/staff')).status).toBe(401);
    for (const role of ['RECEPTION', 'MD', 'CEO', 'BDM']) {
      const s = await createStaff(pool, role);
      const jar = await loginStaff(app, s.email);
      const res = await http().get('/api/v1/admin/staff').set('Cookie', cookieHeader(jar));
      expect([role, res.status]).toEqual([role, 403]);
    }
    const m = uniqueMobile();
    await createPartner(pool, m);
    const gpJar = await loginPartner(app, m);
    expect((await http().get('/api/v1/admin/staff').set('Cookie', cookieHeader(gpJar))).status).toBe(403);
    expect((await http().get('/api/v1/admin/staff').set('Cookie', cookieHeader(adminJar))).status).toBe(200);
  });

  it('requires the CSRF header on changes', async () => {
    const res = await http().post('/api/v1/admin/staff').set('Cookie', cookieHeader(adminJar)).send({});
    expect(res.status).toBe(403);
  });

  it('creates staff with the right second-factor rule, enforces 12-character passwords and unique email', async () => {
    const post = (body: object) => http().post('/api/v1/admin/staff').set('Cookie', cookieHeader(adminJar)).set('X-CSRF-Token', adminJar.sgk_csrf).send(body);
    const email = `ceo.${Date.now()}@sgk.test`;
    const created = await post({ fullName: 'New CEO', email, role: 'CEO', password: 'Twelve-chars-ok' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ role: 'CEO', secondFactorRequired: true, isActive: true });
    const rec = await post({ fullName: 'New Reception', email: `rec.${Date.now()}@sgk.test`, role: 'RECEPTION', password: 'Twelve-chars-ok' });
    expect(rec.body.secondFactorRequired).toBe(false);
    const short = await post({ fullName: 'Short', email: `s.${Date.now()}@sgk.test`, role: 'RECEPTION', password: 'elevenchars' });
    expect(short.status).toBe(400);
    expect(short.body.error.details.fields.password).toMatch(/12/);
    const dup = await post({ fullName: 'Dup', email: email.toUpperCase(), role: 'RECEPTION', password: 'Twelve-chars-ok' });
    expect(dup.status).toBe(409);
    const audit = await pool.query(`SELECT category, after_state::text AS a FROM platform.audit_events WHERE action = 'STAFF_CREATED' AND entity_id = $1`, [created.body.id]);
    expect(audit.rows[0].category).toBe('BUSINESS');
    expect(audit.rows[0].a).not.toContain('Twelve-chars-ok');
  });

  it('a mobile number already used by another staff account is refused on the field (create and edit)', async () => {
    const send = (method: 'post' | 'patch', path: string, body: object) =>
      http()[method](path).set('Cookie', cookieHeader(adminJar)).set('X-CSRF-Token', adminJar.sgk_csrf).send(body);
    const mobile = uniqueMobile();
    const a = await send('post', '/api/v1/admin/staff', { fullName: 'Mobile A', email: `ma.${Date.now()}@sgk.test`, role: 'BDM', mobile, password: 'Twelve-chars-ok' });
    expect(a.status).toBe(201);
    const b = await send('post', '/api/v1/admin/staff', { fullName: 'Mobile B', email: `mb.${Date.now()}@sgk.test`, role: 'RECEPTION', mobile, password: 'Twelve-chars-ok' });
    expect([b.status, b.body.error.details.fields.mobile]).toEqual([400, 'This mobile number is already used by another staff account']);
    const c = await send('post', '/api/v1/admin/staff', { fullName: 'Mobile C', email: `mc.${Date.now()}@sgk.test`, role: 'RECEPTION', password: 'Twelve-chars-ok' });
    const edit = await send('patch', `/api/v1/admin/staff/${c.body.id}`, { mobile });
    expect([edit.status, edit.body.error.details.fields.mobile]).toEqual([400, 'This mobile number is already used by another staff account']);
    expect((await send('patch', `/api/v1/admin/staff/${a.body.id}`, { mobile, fullName: 'Mobile A2' })).status).toBe(200); // own number unchanged
  });

  it('changing a role or deactivating ends that person\'s sessions and is audited', async () => {
    const r = await createStaff(pool, 'RECEPTION');
    const jar = await loginStaff(app, r.email);
    const patch = (body: object) =>
      http().patch(`/api/v1/admin/staff/${r.id}`).set('Cookie', cookieHeader(adminJar)).set('X-CSRF-Token', adminJar.sgk_csrf).send(body);
    const res = await patch({ role: 'BDM' });
    expect(res.body).toMatchObject({ role: 'BDM', secondFactorRequired: true });
    expect((await http().get('/api/v1/auth/me').set('Cookie', cookieHeader(jar))).status).toBe(401);
    await patch({ isActive: false });
    const { rows } = await pool.query(
      `SELECT action, category FROM platform.audit_events WHERE entity_id = $1 AND category = 'BUSINESS' ORDER BY id`, [r.id]);
    expect(rows.map((x) => x.action)).toEqual(['STAFF_ROLE_CHANGED', 'STAFF_DEACTIVATED']);
  });
});
