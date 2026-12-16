import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { activePartner } from './booking-helpers';
import { Jar, TestClock, cookieHeader, createPartner, createStaff, createTestApp, loginPartner, loginStaff, uniqueMobile } from './helpers';
import { testPool } from './test-db';
import { staffJars } from './workflow-helpers';

/**
 * Phase 12 — permission matrix for EVERY API address × every role (TS §24 RBAC, approved decisions R1/R2, P11-11 …).
 * The route inventory is read from the running app: a new address without an expectation fails this test.
 * "allow" = no access denial; "deny" = UNAUTHENTICATED (401), FORBIDDEN (403) or GP_NOT_ACTIVE (403, partner not active).
 * Other 4xx (validation, not found, invalid OTP) mean the request passed the access checks.
 */
type Role = 'anon' | 'gpActive' | 'gpPending' | 'ADMIN' | 'SUB_ADMIN' | 'MD_SUB' | 'RECEPTION' | 'MD' | 'CEO' | 'BDM';
/** SUB_ADMIN = role Sub Admin; MD_SUB = an MD account with "Sub Admin access" ticked (migration 0046–0047). */
const ALL: Role[] = ['anon', 'gpActive', 'gpPending', 'ADMIN', 'SUB_ADMIN', 'MD_SUB', 'RECEPTION', 'MD', 'CEO', 'BDM'];
const SIGNED_IN: Role[] = ALL.filter((r) => r !== 'anon');
const GP: Role[] = ['gpActive', 'gpPending'];
const GP_ACTIVE: Role[] = ['gpActive'];
/** Own-data addresses: any signed-in partner, scoped to their own bookings (a pending partner has none → 404). */
const GP_OWN: Role[] = ['gpActive', 'gpPending'];
const ADMIN: Role[] = ['ADMIN'];
const LEADERS: Role[] = ['MD', 'CEO', 'BDM'];
const DESK: Role[] = ['ADMIN', 'RECEPTION'];
const U = '00000000-0000-4000-8000-000000000001';
const REF = 'SGK-GP-2099-999999';

/** [method, path as registered, concrete url, allowed roles] — Sub Admin columns are added below. */
const BASE: Array<[string, string, string, Role[]]> = [
  ['GET', '/api/v1/health', '/api/v1/health', ALL],
  ['GET', '/api/v1/files/:token', '/api/v1/files/not-a-real-token', ALL],
  ['POST', '/api/v1/auth/gp/request-otp', '/api/v1/auth/gp/request-otp', ALL],
  ['POST', '/api/v1/auth/gp/verify-otp', '/api/v1/auth/gp/verify-otp', ALL],
  ['POST', '/api/v1/auth/staff/login', '/api/v1/auth/staff/login', ALL],
  ['POST', '/api/v1/auth/staff/second-factor/setup', '/api/v1/auth/staff/second-factor/setup', []], // only for a password-verified staff session awaiting 2FA
  ['POST', '/api/v1/auth/staff/second-factor', '/api/v1/auth/staff/second-factor', []],
  ['POST', '/api/v1/auth/staff/forgot-password', '/api/v1/auth/staff/forgot-password', ALL],
  ['POST', '/api/v1/auth/staff/reset-password', '/api/v1/auth/staff/reset-password', ALL],
  ['POST', '/api/v1/auth/staff/change-password', '/api/v1/auth/staff/change-password', ['ADMIN', 'SUB_ADMIN', 'RECEPTION', 'MD', 'CEO', 'BDM']],
  ['POST', '/api/v1/auth/refresh', '/api/v1/auth/refresh', SIGNED_IN],
  ['POST', '/api/v1/auth/logout', '/api/v1/auth/logout', SIGNED_IN],
  ['GET', '/api/v1/auth/me', '/api/v1/auth/me', SIGNED_IN],
  ['GET', '/api/v1/admin/staff', '/api/v1/admin/staff', ADMIN],
  ['POST', '/api/v1/admin/staff', '/api/v1/admin/staff', ADMIN],
  ['GET', '/api/v1/admin/staff/prm-permissions', '/api/v1/admin/staff/prm-permissions', ADMIN],
  ['PATCH', '/api/v1/admin/staff/:id', `/api/v1/admin/staff/${U}`, ADMIN],
  ['DELETE', '/api/v1/admin/staff/:id', `/api/v1/admin/staff/${U}`, ADMIN],
  ['POST', '/api/v1/growth-partners/register/request-otp', '/api/v1/growth-partners/register/request-otp', ALL],
  ['POST', '/api/v1/growth-partners/register', '/api/v1/growth-partners/register', ALL],
  ['GET', '/api/v1/growth-partners/me', '/api/v1/growth-partners/me', GP],
  ['PATCH', '/api/v1/growth-partners/me', '/api/v1/growth-partners/me', GP],
  ['POST', '/api/v1/growth-partners/me/resubmit', '/api/v1/growth-partners/me/resubmit', GP],
  ['GET', '/api/v1/admin/growth-partners', '/api/v1/admin/growth-partners', ADMIN],
  ['GET', '/api/v1/admin/growth-partners/:id', `/api/v1/admin/growth-partners/${U}`, ADMIN],
  ['GET', '/api/v1/admin/growth-partners/:id/kyc/:docId/url', `/api/v1/admin/growth-partners/${U}/kyc/${U}/url`, ADMIN],
  ['POST', '/api/v1/admin/growth-partners/:id/activate', `/api/v1/admin/growth-partners/${U}/activate`, ADMIN],
  ['POST', '/api/v1/admin/growth-partners/:id/reject', `/api/v1/admin/growth-partners/${U}/reject`, ADMIN],
  ['GET', '/api/v1/categories', '/api/v1/categories', ALL],
  ['GET', '/api/v1/reference-options/:listKey', '/api/v1/reference-options/MEETING_PURPOSE', SIGNED_IN],
  ['GET', '/api/v1/availability/calendar', '/api/v1/availability/calendar?month=2099-01', GP_ACTIVE],
  ['GET', '/api/v1/availability', '/api/v1/availability?date=2099-01-05', GP_ACTIVE],
  ['GET', '/api/v1/availability/:date/:cabinCode', '/api/v1/availability/2099-01-05/CAB-LOTUS', GP_ACTIVE],
  ['GET', '/api/v1/admin/calendar', '/api/v1/admin/calendar?date=2099-01-05', ADMIN],
  ['POST', '/api/v1/admin/cabin-blocks', '/api/v1/admin/cabin-blocks', ADMIN],
  ['DELETE', '/api/v1/admin/cabin-blocks/:id', `/api/v1/admin/cabin-blocks/${U}`, ADMIN],
  ['GET', '/api/v1/admin/settings', '/api/v1/admin/settings', ADMIN],
  ['PUT', '/api/v1/admin/settings', '/api/v1/admin/settings', ADMIN],
  ['GET', '/api/v1/admin/holidays', '/api/v1/admin/holidays', ADMIN],
  ['POST', '/api/v1/admin/holidays', '/api/v1/admin/holidays', ADMIN],
  ['DELETE', '/api/v1/admin/holidays/:id', `/api/v1/admin/holidays/${U}`, ADMIN],
  ['POST', '/api/v1/booking-holds', '/api/v1/booking-holds', GP_ACTIVE],
  ['DELETE', '/api/v1/booking-holds/:id', `/api/v1/booking-holds/${U}`, GP_OWN],
  ['POST', '/api/v1/bookings', '/api/v1/bookings', GP_ACTIVE],
  ['GET', '/api/v1/bookings', '/api/v1/bookings', GP_OWN],
  ['GET', '/api/v1/bookings/:referenceId', `/api/v1/bookings/${REF}`, GP_OWN],
  ['POST', '/api/v1/bookings/:referenceId/cancel', `/api/v1/bookings/${REF}/cancel`, GP_OWN],
  ['GET', '/api/v1/admin/bookings', '/api/v1/admin/bookings', ADMIN],
  ['GET', '/api/v1/admin/bookings/:id', `/api/v1/admin/bookings/${U}`, ADMIN],
  ['POST', '/api/v1/admin/bookings/:id/route', `/api/v1/admin/bookings/${U}/route`, ADMIN],
  ['GET', '/api/v1/admin/bookings/:id/confirmation-check', `/api/v1/admin/bookings/${U}/confirmation-check`, ADMIN],
  ['POST', '/api/v1/admin/bookings/:id/confirm', `/api/v1/admin/bookings/${U}/confirm`, ADMIN],
  ['POST', '/api/v1/admin/bookings/:id/reject', `/api/v1/admin/bookings/${U}/reject`, ADMIN],
  ['GET', '/api/v1/leadership/requests', '/api/v1/leadership/requests', LEADERS],
  ['GET', '/api/v1/leadership/for-information', '/api/v1/leadership/for-information', LEADERS],
  ['GET', '/api/v1/leadership/requests/:id', `/api/v1/leadership/requests/${U}`, LEADERS],
  ['POST', '/api/v1/leadership/requests/:id/approve', `/api/v1/leadership/requests/${U}/approve`, LEADERS],
  ['POST', '/api/v1/leadership/requests/:id/reject', `/api/v1/leadership/requests/${U}/reject`, LEADERS],
  ['GET', '/api/v1/leadership/requests/:id/suggestion-options', `/api/v1/leadership/requests/${U}/suggestion-options`, LEADERS],
  ['POST', '/api/v1/leadership/requests/:id/suggest-slot', `/api/v1/leadership/requests/${U}/suggest-slot`, LEADERS],
  ['POST', '/api/v1/bookings/:referenceId/alternative/accept', `/api/v1/bookings/${REF}/alternative/accept`, GP_OWN],
  ['POST', '/api/v1/bookings/:referenceId/alternative/decline', `/api/v1/bookings/${REF}/alternative/decline`, GP_OWN],
  ['POST', '/api/v1/admin/bookings/:id/cancel', `/api/v1/admin/bookings/${U}/cancel`, ADMIN],
  ['PATCH', '/api/v1/admin/bookings/:id', `/api/v1/admin/bookings/${U}`, ADMIN],
  ['GET', '/api/v1/admin/bookings/:id/move-options', `/api/v1/admin/bookings/${U}/move-options`, ADMIN],
  ['POST', '/api/v1/admin/bookings/:id/change-slot', `/api/v1/admin/bookings/${U}/change-slot`, ADMIN],
  ['GET', '/api/v1/admin/partner-availability/calendar', '/api/v1/admin/partner-availability/calendar?partnerId={PARTNER}&month=2099-01', ADMIN],
  ['GET', '/api/v1/admin/partner-availability', '/api/v1/admin/partner-availability?partnerId={PARTNER}&date=2099-01-05', ADMIN],
  ['POST', '/api/v1/admin/booking-holds', '/api/v1/admin/booking-holds', ADMIN],
  ['DELETE', '/api/v1/admin/booking-holds/:id', `/api/v1/admin/booking-holds/${U}`, ADMIN],
  ['POST', '/api/v1/admin/bookings/manual', '/api/v1/admin/bookings/manual', ADMIN],
  ['POST', '/api/v1/admin/bookings/:id/reschedule', `/api/v1/admin/bookings/${U}/reschedule`, ADMIN],
  ['GET', '/api/v1/admin/guests', '/api/v1/admin/guests', ADMIN],
  ['GET', '/api/v1/admin/guests/:id', `/api/v1/admin/guests/${U}`, ADMIN],
  ['POST', '/api/v1/bookings/:referenceId/reschedule', `/api/v1/bookings/${REF}/reschedule`, GP_OWN],
  ['GET', '/api/v1/bookings/:referenceId/qr-pass', `/api/v1/bookings/${REF}/qr-pass`, GP_OWN],
  ['POST', '/api/v1/reception/qr/verify', '/api/v1/reception/qr/verify', DESK],
  ['GET', '/api/v1/notifications', '/api/v1/notifications', SIGNED_IN],
  ['GET', '/api/v1/notifications/unread-count', '/api/v1/notifications/unread-count', SIGNED_IN],
  ['POST', '/api/v1/notifications/read-all', '/api/v1/notifications/read-all', SIGNED_IN],
  ['POST', '/api/v1/notifications/:id/open', `/api/v1/notifications/${U}/open`, SIGNED_IN],
  ['GET', '/api/v1/admin/notifications', '/api/v1/admin/notifications', ADMIN],
  ['GET', '/api/v1/admin/notifications/:id', `/api/v1/admin/notifications/${U}`, ADMIN],
  ['GET', '/api/v1/admin/notification-templates', '/api/v1/admin/notification-templates', ADMIN],
  ['GET', '/api/v1/reception/today', '/api/v1/reception/today', DESK],
  ['GET', '/api/v1/reception/bookings/search', '/api/v1/reception/bookings/search?q=ab', DESK],
  ['GET', '/api/v1/reception/bookings/:id', `/api/v1/reception/bookings/${U}`, DESK],
  ['GET', '/api/v1/reception/bookings/:id/check-in-details', `/api/v1/reception/bookings/${U}/check-in-details`, DESK],
  ['POST', '/api/v1/reception/bookings/:id/check-in', `/api/v1/reception/bookings/${U}/check-in`, DESK],
  ['POST', '/api/v1/reception/bookings/:id/no-show', `/api/v1/reception/bookings/${U}/no-show`, DESK],
  ['POST', '/api/v1/reception/bookings/:id/complete', `/api/v1/reception/bookings/${U}/complete`, DESK],
  ['GET', '/api/v1/admin/dashboard', '/api/v1/admin/dashboard', ADMIN],
  ['GET', '/api/v1/admin/reports', '/api/v1/admin/reports', ADMIN],
  ['GET', '/api/v1/admin/reports/:key', '/api/v1/admin/reports/bookings?from=2099-01-01&to=2099-01-02', ADMIN],
  ['POST', '/api/v1/admin/reports/export-log', '/api/v1/admin/reports/export-log', ADMIN],
  ['GET', '/api/v1/admin/audit/actions', '/api/v1/admin/audit/actions', ADMIN],
  ['GET', '/api/v1/admin/audit', '/api/v1/admin/audit', ADMIN],
  ['POST', '/api/v1/admin/audit/export', '/api/v1/admin/audit/export', ADMIN],
  ['GET', '/api/v1/admin/audit/:id', '/api/v1/admin/audit/1', ADMIN],
  ['GET', '/api/v1/admin/system/health', '/api/v1/admin/system/health', ADMIN],
];

/**
 * Sub Admin (0046–0047): every Admin address EXCEPT staff management, settings/holidays/notification templates, and the
 * audit log / notification log / system health. An MD with Sub Admin access gets the MD addresses plus those.
 */
const ADMIN_ONLY = /^\/api\/v1\/admin\/(staff|settings|holidays|notifications|notification-templates|audit|system)(\/|$)/;
/**
 * GP PRM Phase 1 (0049), with explicit roles: anyone with prm.view reads (Admin, Sub Admin, MD/CEO/BDM, an MD with Sub
 * Admin access); only Admin changes PRM settings; only active partners reach the partner Projects addresses.
 */
const PRM_VIEW: Role[] = ['ADMIN', 'SUB_ADMIN', 'MD_SUB', 'MD', 'CEO', 'BDM'];
const PRM: Array<[string, string, string, Role[]]> = [
  ['GET', '/api/v1/prm/home', '/api/v1/prm/home', GP_ACTIVE],
  ['PUT', '/api/v1/prm/whatsapp-preference', '/api/v1/prm/whatsapp-preference', GP_ACTIVE],
  ['GET', '/api/v1/admin/prm/deals', '/api/v1/admin/prm/deals', PRM_VIEW],
  ['GET', '/api/v1/admin/prm/settings', '/api/v1/admin/prm/settings', PRM_VIEW],
  ['POST', '/api/v1/admin/prm/settings/options', '/api/v1/admin/prm/settings/options', ADMIN],
  ['PATCH', '/api/v1/admin/prm/settings/options/:id', `/api/v1/admin/prm/settings/options/${U}`, ADMIN],
  ['POST', '/api/v1/admin/prm/settings/offices', '/api/v1/admin/prm/settings/offices', ADMIN],
  ['PATCH', '/api/v1/admin/prm/settings/offices/:id', `/api/v1/admin/prm/settings/offices/${U}`, ADMIN],
  ['POST', '/api/v1/admin/prm/settings/slabs', '/api/v1/admin/prm/settings/slabs', ADMIN],
  ['PATCH', '/api/v1/admin/prm/settings/slabs/:id', `/api/v1/admin/prm/settings/slabs/${U}`, ADMIN],
  ['PUT', '/api/v1/admin/prm/settings/tds', '/api/v1/admin/prm/settings/tds', ADMIN],
];
const MATRIX: Array<[string, string, string, Role[]]> = [...BASE.map(([m, p, u, allowed]) => {
  const sub = allowed.includes('ADMIN') && !ADMIN_ONLY.test(p);
  const roles = new Set<Role>(allowed.filter((r) => r !== 'SUB_ADMIN' && r !== 'MD_SUB'));
  if (sub) roles.add('SUB_ADMIN');
  if (sub || allowed.includes('MD')) roles.add('MD_SUB');
  return [m, p, u, [...roles]] as [string, string, string, Role[]];
}), ...PRM];

describe('Phase 12 — RBAC matrix: every API address × every role', () => {
  let app: INestApplication;
  let pool: Pool;
  const jars: Partial<Record<Role, Jar>> = {};
  let partnerId = '';

  beforeAll(async () => {
    app = await createTestApp(new TestClock(new Date('2026-12-01T09:00:00+05:30')));
    pool = testPool();
    const s = await staffJars(app, pool);
    const sub = await createStaff(pool, 'SUB_ADMIN');
    const mdSub = await createStaff(pool, 'MD');
    await pool.query('UPDATE identity.staff_users SET sub_admin_access = true, second_factor_required = true WHERE id = $1', [mdSub.id]);
    Object.assign(jars, { SUB_ADMIN: await loginStaff(app, sub.email), MD_SUB: await loginStaff(app, mdSub.email) });
    Object.assign(jars, { anon: {}, ADMIN: s.admin, RECEPTION: s.RECEPTION, MD: s.MD, CEO: s.CEO, BDM: s.BDM, gpActive: (await (async () => { const p = await activePartner(app, pool); partnerId = p.id; return p; })()).jar });
    const m = uniqueMobile();
    await createPartner(pool, m, 'PENDING_ACTIVATION');
    jars.gpPending = await loginPartner(app, m);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('the matrix lists every registered API address (no address without an expectation)', () => {
    const routes = ((app.getHttpAdapter().getInstance() as any)._router.stack as any[]).filter((l) => l.route).map((l) => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`).sort();
    expect(MATRIX.map(([m, p]) => `${m} ${p}`).sort()).toEqual(routes);
    expect(routes).toHaveLength(111);
  });

  const results: string[] = [];
  for (const [method, path, url, allowed] of MATRIX) {
    it(`${method} ${path}`, async () => {
      for (const role of ALL) {
        // Logout ends the session, so it is checked last per role in a fresh login elsewhere; here only the guard outcome matters.
        if (path === '/api/v1/auth/logout' && role !== 'anon') continue;
        const jar = jars[role] as Jar;
        let r = (request(app.getHttpServer()) as any)[method.toLowerCase()](url.replace('{PARTNER}', partnerId));
        if (Object.keys(jar).length) r = r.set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '');
        const res = await r.send(method === 'GET' || method === 'DELETE' ? undefined : {});
        const blocked = ['UNAUTHENTICATED', 'FORBIDDEN', 'GP_NOT_ACTIVE'].includes(res.body?.error?.code) || (res.status === 401 && !res.body?.error);
        const ok = allowed.includes(role) ? !blocked && res.status < 500 : blocked;
        results.push(`${ok ? "OK " : "BAD"} ${method} ${path} ${role} → ${res.status}`);
        if (!ok) console.log("RBAC-DEBUG", method, path, role, res.status, JSON.stringify(res.body).slice(0, 200));
        expect([method, path, role, ok ? 'as expected' : `unexpected ${res.status}`]).toEqual([method, path, role, 'as expected']);
      }
    });
  }

  it('staff-only reference lists stay hidden from partners', async () => {
    for (const key of ['CANCELLATION_REASON', 'MEETING_OUTCOME', 'FOLLOW_UP_OWNER', 'REJECTION_REASON', 'BLOCK_REASON', 'KYC_REJECTION_REASON']) {
      const res = await request(app.getHttpServer()).get(`/api/v1/reference-options/${key}`).set('Cookie', cookieHeader(jars.gpActive as Jar));
      expect([key, res.status]).toEqual([key, 403]);
    }
  });
});
