import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { activePartner } from './booking-helpers';
import { OtpDeliveryService } from '../src/auth/otp-delivery';
import { Jar, TestClock, absorb, cookieHeader, createPartner, createStaff, createTestApp, loginPartner, loginStaff, uniqueMobile } from './helpers';
import { testPool } from './test-db';
import { staffJars } from './workflow-helpers';

/**
 * Phase 12 — permission matrix for EVERY API address × every role (TS §24 RBAC, approved decisions R1/R2, P11-11 …).
 * The route inventory is read from the running app: a new address without an expectation fails this test.
 * "allow" = no access denial; "deny" = UNAUTHENTICATED (401), FORBIDDEN (403) or GP_NOT_ACTIVE (403, partner not active).
 * Other 4xx (validation, not found, invalid OTP) mean the request passed the access checks.
 */
type Role = 'anon' | 'gpActive' | 'gpPending' | 'ADMIN' | 'SUB_ADMIN' | 'MD_SUB' | 'RECEPTION' | 'MD' | 'CEO' | 'BDM' | 'investor';
/** SUB_ADMIN = role Sub Admin; MD_SUB = an MD account with "Sub Admin access" ticked (migration 0046–0047). */
const ALL: Role[] = ['anon', 'gpActive', 'gpPending', 'ADMIN', 'SUB_ADMIN', 'MD_SUB', 'RECEPTION', 'MD', 'CEO', 'BDM', 'investor'];
const SIGNED_IN: Role[] = ALL.filter((r) => r !== 'anon');
/** IRM (0061–0064): an investor session is refused everywhere except its own panel, who-am-I, sign-out and its inbox. */
const NOT_INVESTOR: Role[] = SIGNED_IN.filter((r) => r !== 'investor');
const INVESTOR: Role[] = ['investor'];
const IRM_VIEW: Role[] = ['ADMIN', 'MD', 'CEO', 'BDM'];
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
  ['PATCH', '/api/v1/admin/staff/:id', `/api/v1/admin/staff/${U}`, ADMIN],
  ['POST', '/api/v1/admin/staff/:id/reset-authenticator', `/api/v1/admin/staff/${U}/reset-authenticator`, ADMIN],
  ['DELETE', '/api/v1/admin/staff/:id', `/api/v1/admin/staff/${U}`, ADMIN],
  ['POST', '/api/v1/growth-partners/register/request-otp', '/api/v1/growth-partners/register/request-otp', ALL],
  ['POST', '/api/v1/growth-partners/register', '/api/v1/growth-partners/register', ALL],
  ['GET', '/api/v1/growth-partners/me', '/api/v1/growth-partners/me', GP],
  ['PATCH', '/api/v1/growth-partners/me', '/api/v1/growth-partners/me', GP],
  ['POST', '/api/v1/growth-partners/me/resubmit', '/api/v1/growth-partners/me/resubmit', GP],
  ['GET', '/api/v1/admin/growth-partners', '/api/v1/admin/growth-partners', ADMIN],
  ['GET', '/api/v1/admin/growth-partners/:id', `/api/v1/admin/growth-partners/${U}`, ADMIN],
  ['DELETE', '/api/v1/admin/growth-partners/:id', `/api/v1/admin/growth-partners/${U}`, ADMIN],
  ['DELETE', '/api/v1/admin/guests/:id', `/api/v1/admin/guests/${U}`, ADMIN],
  ['GET', '/api/v1/admin/recycle-bin', '/api/v1/admin/recycle-bin', ADMIN],
  ['POST', '/api/v1/admin/recycle-bin/:kind/:id/restore', `/api/v1/admin/recycle-bin/partner/${U}/restore`, ADMIN],
  ['GET', '/api/v1/admin/growth-partners/:id/kyc/:docId/url', `/api/v1/admin/growth-partners/${U}/kyc/${U}/url`, ADMIN],
  ['POST', '/api/v1/admin/growth-partners/:id/activate', `/api/v1/admin/growth-partners/${U}/activate`, ADMIN],
  ['POST', '/api/v1/admin/growth-partners/:id/reject', `/api/v1/admin/growth-partners/${U}/reject`, ADMIN],
  ['POST', '/api/v1/admin/growth-partners/:id/deactivate', `/api/v1/admin/growth-partners/${U}/deactivate`, ADMIN],
  ['POST', '/api/v1/admin/growth-partners/:id/reactivate', `/api/v1/admin/growth-partners/${U}/reactivate`, ADMIN],
  ['GET', '/api/v1/categories', '/api/v1/categories', ALL],
  ['GET', '/api/v1/reference-options/:listKey', '/api/v1/reference-options/MEETING_PURPOSE', NOT_INVESTOR],
  ['GET', '/api/v1/availability/calendar', '/api/v1/availability/calendar?month=2099-01', GP_ACTIVE],
  ['GET', '/api/v1/availability', '/api/v1/availability?date=2099-01-05', GP_ACTIVE],
  ['GET', '/api/v1/availability/:date/:cabinCode', '/api/v1/availability/2099-01-05/CAB-LOTUS', GP_ACTIVE],
  ['GET', '/api/v1/admin/calendar', '/api/v1/admin/calendar?date=2099-01-05', ADMIN],
  ['POST', '/api/v1/admin/cabin-blocks', '/api/v1/admin/cabin-blocks', ADMIN],
  ['DELETE', '/api/v1/admin/cabin-blocks/:id', `/api/v1/admin/cabin-blocks/${U}`, ADMIN],
  ['GET', '/api/v1/admin/settings', '/api/v1/admin/settings', ADMIN],
  ['PUT', '/api/v1/admin/settings', '/api/v1/admin/settings', ADMIN],
  ['GET', '/api/v1/admin/demo-login', '/api/v1/admin/demo-login', ADMIN],
  ['POST', '/api/v1/admin/demo-login', '/api/v1/admin/demo-login', ADMIN],
  ['DELETE', '/api/v1/admin/demo-login', '/api/v1/admin/demo-login', ADMIN],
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
  // PRM Layer 2 — Phase 1 (0050–0051)
  ['GET', '/api/v1/prm/me', '/api/v1/prm/me', GP_ACTIVE],
  ['POST', '/api/v1/prm/me/whatsapp', '/api/v1/prm/me/whatsapp', GP_ACTIVE],
  ['GET', '/api/v1/prm/deals', '/api/v1/prm/deals', GP_ACTIVE],
  ['GET', '/api/v1/prm/admin/queue', '/api/v1/prm/admin/queue', [...ADMIN, ...LEADERS]],
  ['GET', '/api/v1/prm/settings', '/api/v1/prm/settings', ADMIN],
  ['POST', '/api/v1/prm/settings/suggestions', '/api/v1/prm/settings/suggestions', ADMIN],
  ['PATCH', '/api/v1/prm/settings/suggestions/:id', `/api/v1/prm/settings/suggestions/${U}`, ADMIN],
  ['POST', '/api/v1/prm/settings/offices', '/api/v1/prm/settings/offices', ADMIN],
  ['PATCH', '/api/v1/prm/settings/offices/:id', `/api/v1/prm/settings/offices/${U}`, ADMIN],
  ['PUT', '/api/v1/prm/settings/commission', '/api/v1/prm/settings/commission', ADMIN],
  // PRM Phase 2 (0052): GPL form and review
  ['GET', '/api/v1/prm/deals/:id', `/api/v1/prm/deals/${U}`, GP_ACTIVE],
  ['POST', '/api/v1/prm/deals/:id/withdraw', `/api/v1/prm/deals/${U}/withdraw`, GP_ACTIVE],
  ['POST', '/api/v1/prm/deals/:id/whatsapp', `/api/v1/prm/deals/${U}/whatsapp`, GP_ACTIVE],
  ['GET', '/api/v1/prm/gpl/form-options', '/api/v1/prm/gpl/form-options', GP_ACTIVE],
  ['POST', '/api/v1/prm/gpl', '/api/v1/prm/gpl', GP_ACTIVE],
  ['PATCH', '/api/v1/prm/gpl/:id', `/api/v1/prm/gpl/${U}`, GP_ACTIVE],
  ['DELETE', '/api/v1/prm/gpl/:id', `/api/v1/prm/gpl/${U}`, GP_ACTIVE],
  ['POST', '/api/v1/prm/gpl/:id/files', `/api/v1/prm/gpl/${U}/files`, GP_ACTIVE],
  ['DELETE', '/api/v1/prm/gpl/:id/files/:fileId', `/api/v1/prm/gpl/${U}/files/${U}`, GP_ACTIVE],
  ['POST', '/api/v1/prm/gpl/:id/submit', `/api/v1/prm/gpl/${U}/submit`, GP_ACTIVE],
  ['GET', '/api/v1/prm/admin/deals/:id', `/api/v1/prm/admin/deals/${U}`, [...ADMIN, ...LEADERS]],
  ['POST', '/api/v1/prm/admin/deals/:id/kyc', `/api/v1/prm/admin/deals/${U}/kyc`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/internal-decision', `/api/v1/prm/admin/deals/${U}/internal-decision`, ADMIN],
  ['PUT', '/api/v1/prm/admin/deals/:id/legal', `/api/v1/prm/admin/deals/${U}/legal`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/legal-decision', `/api/v1/prm/admin/deals/${U}/legal-decision`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/comments', `/api/v1/prm/admin/deals/${U}/comments`, ADMIN],
  ['GET', '/api/v1/prm/files/:id/url', `/api/v1/prm/files/${U}/url`, ['gpActive', ...ADMIN, ...LEADERS]],
  // PRM Phases 3–5: closing, investments, reports
  ['POST', '/api/v1/prm/deals/:id/confirm', `/api/v1/prm/deals/${U}/confirm`, GP_ACTIVE],
  ['GET', '/api/v1/prm/me/bank', '/api/v1/prm/me/bank', GP_ACTIVE],
  ['PUT', '/api/v1/prm/me/bank', '/api/v1/prm/me/bank', GP_ACTIVE],
  ['GET', '/api/v1/prm/me/nominee', '/api/v1/prm/me/nominee', GP_ACTIVE],
  ['PUT', '/api/v1/prm/me/nominee', '/api/v1/prm/me/nominee', GP_ACTIVE],
  ['POST', '/api/v1/prm/deals/:id/landowner-code', `/api/v1/prm/deals/${U}/landowner-code`, GP_ACTIVE],
  ['POST', '/api/v1/prm/deals/:id/landowner-accept', `/api/v1/prm/deals/${U}/landowner-accept`, GP_ACTIVE],
  ['POST', '/api/v1/prm/gpi/:id/co-investors/:coId/code', `/api/v1/prm/gpi/${U}/co-investors/${U}/code`, GP_ACTIVE],
  ['POST', '/api/v1/prm/gpi/:id/co-investors/:coId/accept', `/api/v1/prm/gpi/${U}/co-investors/${U}/accept`, GP_ACTIVE],
  ['GET', '/api/v1/prm/payments', '/api/v1/prm/payments', GP_ACTIVE],
  ['GET', '/api/v1/prm/projects', '/api/v1/prm/projects', GP_ACTIVE],
  ['GET', '/api/v1/prm/projects/:id', `/api/v1/prm/projects/${U}`, GP_ACTIVE],
  ['POST', '/api/v1/prm/gpi', '/api/v1/prm/gpi', GP_ACTIVE],
  ['PATCH', '/api/v1/prm/gpi/:id', `/api/v1/prm/gpi/${U}`, GP_ACTIVE],
  ['DELETE', '/api/v1/prm/gpi/:id', `/api/v1/prm/gpi/${U}`, GP_ACTIVE],
  ['PUT', '/api/v1/prm/gpi/:id/co-investors', `/api/v1/prm/gpi/${U}/co-investors`, GP_ACTIVE],
  ['POST', '/api/v1/prm/gpi/:id/files', `/api/v1/prm/gpi/${U}/files`, GP_ACTIVE],
  ['DELETE', '/api/v1/prm/gpi/:id/files/:fileId', `/api/v1/prm/gpi/${U}/files/${U}`, GP_ACTIVE],
  ['POST', '/api/v1/prm/gpi/:id/submit', `/api/v1/prm/gpi/${U}/submit`, GP_ACTIVE],
  ['POST', '/api/v1/prm/admin/deals/:id/final-decision', `/api/v1/prm/admin/deals/${U}/final-decision`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/withdraw-go-ahead', `/api/v1/prm/admin/deals/${U}/withdraw-go-ahead`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/appointments', `/api/v1/prm/admin/deals/${U}/appointments`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/advance', `/api/v1/prm/admin/deals/${U}/advance`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/milestones', `/api/v1/prm/admin/deals/${U}/milestones`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/close', `/api/v1/prm/admin/deals/${U}/close`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/payout', `/api/v1/prm/admin/deals/${U}/payout`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/landowner-payout', `/api/v1/prm/admin/deals/${U}/landowner-payout`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/stage-payments', `/api/v1/prm/admin/deals/${U}/stage-payments`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/appointments/:apptId/cancel', `/api/v1/prm/admin/deals/${U}/appointments/${U}/cancel`, ADMIN],
  ['PUT', '/api/v1/prm/admin/deals/:id/schedule', `/api/v1/prm/admin/deals/${U}/schedule`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/returns/:returnId/paid', `/api/v1/prm/admin/deals/${U}/returns/${U}/paid`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/stage-mark', `/api/v1/prm/admin/deals/${U}/stage-mark`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/accepted-price', `/api/v1/prm/admin/deals/${U}/accepted-price`, ADMIN],
  ['POST', '/api/v1/prm/admin/deals/:id/coordinate', `/api/v1/prm/admin/deals/${U}/coordinate`, ['ADMIN', 'BDM']],
  // IRM Layer 3 — Phase 1 (0061–0064): investor sign-in, the investor panel, and the staff investor desk
  ['POST', '/api/v1/auth/investor/request-otp', '/api/v1/auth/investor/request-otp', ALL],
  ['POST', '/api/v1/auth/investor/verify-otp', '/api/v1/auth/investor/verify-otp', ALL],
  ['POST', '/api/v1/auth/investor/step-up', '/api/v1/auth/investor/step-up', INVESTOR],
  ['GET', '/api/v1/investor/home', '/api/v1/investor/home', INVESTOR],
  ['GET', '/api/v1/investor/projects', '/api/v1/investor/projects', INVESTOR],
  ['GET', '/api/v1/investor/projects/:dealId', `/api/v1/investor/projects/${U}`, INVESTOR],
  ['GET', '/api/v1/investor/projects/:dealId/progress', `/api/v1/investor/projects/${U}/progress`, INVESTOR], // IRM Phase 2
  ['GET', '/api/v1/investor/projects/:dealId/approvals', `/api/v1/investor/projects/${U}/approvals`, INVESTOR],
  ['GET', '/api/v1/investor/approvals/:id/letter', `/api/v1/investor/approvals/${U}/letter`, INVESTOR],
  ['GET', '/api/v1/investor/updates/:id', `/api/v1/investor/updates/${U}`, INVESTOR], // IRM Phase 3
  ['GET', '/api/v1/investor/media/:id/url', `/api/v1/investor/media/${U}/url`, INVESTOR],
  ['GET', '/api/v1/investor/projects/:dealId/materials', `/api/v1/investor/projects/${U}/materials`, INVESTOR], // IRM Phase 4
  ['GET', '/api/v1/investor/quality-records/:id/report', `/api/v1/investor/quality-records/${U}/report`, INVESTOR],
  ['GET', '/api/v1/investor/payouts/:id/pdf', `/api/v1/investor/payouts/${U}/pdf`, INVESTOR],
  ['GET', '/api/v1/investor/requests', '/api/v1/investor/requests', INVESTOR], // IRM Phase 5
  ['GET', '/api/v1/investor/requests/:id', `/api/v1/investor/requests/${U}`, INVESTOR],
  ['POST', '/api/v1/investor/requests', '/api/v1/investor/requests', INVESTOR],
  ['POST', '/api/v1/investor/requests/:id/messages', `/api/v1/investor/requests/${U}/messages`, INVESTOR],
  ['GET', '/api/v1/irm/admin/requests', '/api/v1/irm/admin/requests', IRM_VIEW],
  ['GET', '/api/v1/irm/admin/requests/:id', `/api/v1/irm/admin/requests/${U}`, IRM_VIEW],
  ['POST', '/api/v1/irm/admin/requests/:id/messages', `/api/v1/irm/admin/requests/${U}/messages`, ADMIN],
  ['POST', '/api/v1/irm/admin/requests/:id/decision', `/api/v1/irm/admin/requests/${U}/decision`, ADMIN],
  ['GET', '/api/v1/irm/admin/requests/:id/files/:which', `/api/v1/irm/admin/requests/${U}/files/certificate`, ADMIN],
  ['POST', '/api/v1/irm/admin/investors/:id/nominee-claim', `/api/v1/irm/admin/investors/${U}/nominee-claim`, ADMIN],
  ['GET', '/api/v1/prm/deals/:id/irm/progress', `/api/v1/prm/deals/${U}/irm/progress`, GP_ACTIVE],
  ['GET', '/api/v1/prm/deals/:id/irm/investor-payments', `/api/v1/prm/deals/${U}/irm/investor-payments`, GP_ACTIVE],
  ['GET', '/api/v1/prm/deals/:id/irm/media/:mediaId/url', `/api/v1/prm/deals/${U}/irm/media/${U}/url`, GP_ACTIVE],
  ['GET', '/api/v1/investor/statements', '/api/v1/investor/statements', INVESTOR],
  ['GET', '/api/v1/investor/statements/:fy', '/api/v1/investor/statements/2026-27', INVESTOR],
  ['GET', '/api/v1/investor/money', '/api/v1/investor/money', INVESTOR],
  ['GET', '/api/v1/investor/files/:id/url', `/api/v1/investor/files/${U}/url`, INVESTOR],
  ['GET', '/api/v1/investor/payments/:id/receipt', `/api/v1/investor/payments/${U}/receipt`, INVESTOR],
  ['GET', '/api/v1/investor/payouts/:id', `/api/v1/investor/payouts/${U}`, INVESTOR],
  ['GET', '/api/v1/investor/profile', '/api/v1/investor/profile', INVESTOR],
  ['PUT', '/api/v1/investor/profile/whatsapp', '/api/v1/investor/profile/whatsapp', INVESTOR],
  ['POST', '/api/v1/investor/bank', '/api/v1/investor/bank', INVESTOR],
  ['GET', '/api/v1/irm/admin/collections', '/api/v1/irm/admin/collections', IRM_VIEW],
  ['POST', '/api/v1/irm/admin/holdings/:holdingId/stage-payments', `/api/v1/irm/admin/holdings/${U}/stage-payments`, ADMIN],
  ['POST', '/api/v1/irm/admin/stage-payments/:eventId/reverse', `/api/v1/irm/admin/stage-payments/${U}/reverse`, ADMIN],
  ['POST', '/api/v1/irm/admin/holdings/:holdingId/stages/:stageNo/extend', `/api/v1/irm/admin/holdings/${U}/stages/1/extend`, ADMIN],
  ['POST', '/api/v1/irm/admin/holdings/:holdingId/stages/:stageNo/default', `/api/v1/irm/admin/holdings/${U}/stages/1/default`, ADMIN],
  ['GET', '/api/v1/irm/admin/payouts', '/api/v1/irm/admin/payouts', IRM_VIEW],
  ['POST', '/api/v1/irm/admin/holdings/:holdingId/returns/:returnId/payouts', `/api/v1/irm/admin/holdings/${U}/returns/${U}/payouts`, ADMIN],
  ['POST', '/api/v1/irm/admin/holdings/:holdingId/returns/:returnId/hold', `/api/v1/irm/admin/holdings/${U}/returns/${U}/hold`, ADMIN],
  ['POST', '/api/v1/irm/admin/payouts/:id/reverse', `/api/v1/irm/admin/payouts/${U}/reverse`, ADMIN],
  ['GET', '/api/v1/irm/admin/payouts/:id', `/api/v1/irm/admin/payouts/${U}`, IRM_VIEW],
  ['GET', '/api/v1/irm/admin/investors', '/api/v1/irm/admin/investors', IRM_VIEW],
  ['GET', '/api/v1/irm/admin/investors/:id', `/api/v1/irm/admin/investors/${U}`, IRM_VIEW],
  ['POST', '/api/v1/irm/admin/investors/:id/welcome', `/api/v1/irm/admin/investors/${U}/welcome`, ADMIN],
  ['POST', '/api/v1/irm/admin/investors/:id/status', `/api/v1/irm/admin/investors/${U}/status`, ADMIN],
  ['POST', '/api/v1/irm/admin/investors/:id/contact-change', `/api/v1/irm/admin/investors/${U}/contact-change`, ADMIN],
  ['POST', '/api/v1/irm/admin/investors/:id/contact-change/:changeId/confirm', `/api/v1/irm/admin/investors/${U}/contact-change/${U}/confirm`, ADMIN],
  ['GET', '/api/v1/irm/admin/bank', '/api/v1/irm/admin/bank', ADMIN],
  ['GET', '/api/v1/irm/admin/bank/:investorId/full', `/api/v1/irm/admin/bank/${U}/full`, ADMIN],
  ['POST', '/api/v1/irm/admin/bank/:investorId/decision', `/api/v1/irm/admin/bank/${U}/decision`, ADMIN],
  ['GET', '/api/v1/irm/admin/projects', '/api/v1/irm/admin/projects', IRM_VIEW], // IRM Phase 2: pipeline and approvals
  ['GET', '/api/v1/irm/admin/templates', '/api/v1/irm/admin/templates', IRM_VIEW],
  ['GET', '/api/v1/irm/admin/templates/:id', `/api/v1/irm/admin/templates/${U}`, IRM_VIEW],
  ['POST', '/api/v1/irm/admin/templates', '/api/v1/irm/admin/templates', ADMIN],
  ['PUT', '/api/v1/irm/admin/templates/:id', `/api/v1/irm/admin/templates/${U}`, ADMIN],
  ['POST', '/api/v1/irm/admin/projects/:projectId/setup', `/api/v1/irm/admin/projects/${U}/setup`, ADMIN],
  ['GET', '/api/v1/irm/admin/projects/:projectId', `/api/v1/irm/admin/projects/${U}`, IRM_VIEW],
  ['PUT', '/api/v1/irm/admin/projects/:projectId/settings', `/api/v1/irm/admin/projects/${U}/settings`, ADMIN],
  ['POST', '/api/v1/irm/admin/projects/:projectId/save-template', `/api/v1/irm/admin/projects/${U}/save-template`, ADMIN],
  ['GET', '/api/v1/irm/admin/projects/:projectId/payment-link', `/api/v1/irm/admin/projects/${U}/payment-link`, IRM_VIEW], // work linked to payments
  ['PUT', '/api/v1/irm/admin/projects/:projectId/payment-link', `/api/v1/irm/admin/projects/${U}/payment-link`, ADMIN],
  ['POST', '/api/v1/irm/admin/projects/:projectId/stages/:stageNo/dates', `/api/v1/irm/admin/projects/${U}/stages/3/dates`, ADMIN],
  ['POST', '/api/v1/irm/admin/projects/:projectId/phases', `/api/v1/irm/admin/projects/${U}/phases`, ADMIN],
  ['PATCH', '/api/v1/irm/admin/phases/:id', `/api/v1/irm/admin/phases/${U}`, ADMIN],
  ['DELETE', '/api/v1/irm/admin/phases/:id', `/api/v1/irm/admin/phases/${U}`, ADMIN],
  ['POST', '/api/v1/irm/admin/phases/:id/milestones', `/api/v1/irm/admin/phases/${U}/milestones`, ADMIN],
  ['PATCH', '/api/v1/irm/admin/milestones/:id', `/api/v1/irm/admin/milestones/${U}`, ADMIN],
  ['DELETE', '/api/v1/irm/admin/milestones/:id', `/api/v1/irm/admin/milestones/${U}`, ADMIN],
  ['POST', '/api/v1/irm/admin/milestones/:id/status', `/api/v1/irm/admin/milestones/${U}/status`, ADMIN],
  ['POST', '/api/v1/irm/admin/milestones/:id/date-requests', `/api/v1/irm/admin/milestones/${U}/date-requests`, ADMIN],
  ['POST', '/api/v1/irm/admin/date-requests/:id/decision', `/api/v1/irm/admin/date-requests/${U}/decision`, ADMIN],
  ['GET', '/api/v1/irm/admin/approvals', '/api/v1/irm/admin/approvals', IRM_VIEW],
  ['POST', '/api/v1/irm/admin/projects/:projectId/approvals', `/api/v1/irm/admin/projects/${U}/approvals`, ADMIN],
  ['PATCH', '/api/v1/irm/admin/approvals/:id', `/api/v1/irm/admin/approvals/${U}`, ADMIN],
  ['DELETE', '/api/v1/irm/admin/approvals/:id', `/api/v1/irm/admin/approvals/${U}`, ADMIN],
  ['POST', '/api/v1/irm/admin/approvals/:id/letter', `/api/v1/irm/admin/approvals/${U}/letter`, ADMIN],
  ['GET', '/api/v1/irm/admin/approvals/:id/letter', `/api/v1/irm/admin/approvals/${U}/letter`, IRM_VIEW],
  ['GET', '/api/v1/irm/pm/sites', '/api/v1/irm/pm/sites', ADMIN], // IRM Phase 3: PM and site proof
  ['GET', '/api/v1/irm/pm/projects/:projectId', `/api/v1/irm/pm/projects/${U}`, ADMIN],
  ['GET', '/api/v1/irm/admin/project-managers', '/api/v1/irm/admin/project-managers', ADMIN],
  ['POST', '/api/v1/irm/admin/projects/:projectId/managers', `/api/v1/irm/admin/projects/${U}/managers`, ADMIN],
  ['DELETE', '/api/v1/irm/admin/projects/:projectId/managers/:staffId', `/api/v1/irm/admin/projects/${U}/managers/${U}`, ADMIN],
  ['POST', '/api/v1/irm/admin/updates', '/api/v1/irm/admin/updates', ADMIN],
  ['GET', '/api/v1/irm/admin/updates', '/api/v1/irm/admin/updates', IRM_VIEW],
  ['GET', '/api/v1/irm/admin/updates/:id', `/api/v1/irm/admin/updates/${U}`, IRM_VIEW],
  ['PATCH', '/api/v1/irm/admin/updates/:id', `/api/v1/irm/admin/updates/${U}`, ADMIN],
  ['POST', '/api/v1/irm/admin/updates/:id/media', `/api/v1/irm/admin/updates/${U}/media`, ADMIN],
  ['PUT', '/api/v1/irm/admin/media/:id/chunks/:n', `/api/v1/irm/admin/media/${U}/chunks/0`, ADMIN],
  ['GET', '/api/v1/irm/admin/media/:id/upload', `/api/v1/irm/admin/media/${U}/upload`, ADMIN],
  ['POST', '/api/v1/irm/admin/media/:id/complete', `/api/v1/irm/admin/media/${U}/complete`, ADMIN],
  ['DELETE', '/api/v1/irm/admin/media/:id', `/api/v1/irm/admin/media/${U}`, ADMIN],
  ['GET', '/api/v1/irm/admin/media/:id/url', `/api/v1/irm/admin/media/${U}/url`, IRM_VIEW],
  ['POST', '/api/v1/irm/admin/updates/:id/submit', `/api/v1/irm/admin/updates/${U}/submit`, ADMIN],
  ['POST', '/api/v1/irm/admin/updates/:id/exception-request', `/api/v1/irm/admin/updates/${U}/exception-request`, ADMIN],
  ['POST', '/api/v1/irm/admin/updates/:id/exception', `/api/v1/irm/admin/updates/${U}/exception`, ADMIN],
  ['POST', '/api/v1/irm/admin/updates/:id/publish', `/api/v1/irm/admin/updates/${U}/publish`, ADMIN],
  ['POST', '/api/v1/irm/admin/updates/:id/send-back', `/api/v1/irm/admin/updates/${U}/send-back`, ADMIN],
  ['POST', '/api/v1/irm/admin/updates/:id/reject', `/api/v1/irm/admin/updates/${U}/reject`, ADMIN],
  ['POST', '/api/v1/irm/admin/collections/remind', '/api/v1/irm/admin/collections/remind', ADMIN], // IRM Phase 4
  ['GET', '/api/v1/irm/admin/payouts/:id/pdf', `/api/v1/irm/admin/payouts/${U}/pdf`, IRM_VIEW],
  ['GET', '/api/v1/irm/admin/investors/:id/statements', `/api/v1/irm/admin/investors/${U}/statements`, IRM_VIEW],
  ['GET', '/api/v1/irm/admin/investors/:id/statements/:fy', `/api/v1/irm/admin/investors/${U}/statements/2026-27`, IRM_VIEW],
  ['GET', '/api/v1/irm/admin/material-options', '/api/v1/irm/admin/material-options', ADMIN],
  ['GET', '/api/v1/irm/admin/projects/:projectId/materials', `/api/v1/irm/admin/projects/${U}/materials`, IRM_VIEW],
  ['POST', '/api/v1/irm/admin/materials', '/api/v1/irm/admin/materials', ADMIN],
  ['POST', '/api/v1/irm/admin/materials/:id/media', `/api/v1/irm/admin/materials/${U}/media`, ADMIN],
  ['GET', '/api/v1/irm/admin/materials/:id/invoice', `/api/v1/irm/admin/materials/${U}/invoice`, IRM_VIEW],
  ['POST', '/api/v1/irm/admin/materials/:id/remove', `/api/v1/irm/admin/materials/${U}/remove`, ADMIN],
  ['POST', '/api/v1/irm/admin/quality-records', '/api/v1/irm/admin/quality-records', ADMIN],
  ['PATCH', '/api/v1/irm/admin/quality-records/:id', `/api/v1/irm/admin/quality-records/${U}`, ADMIN],
  ['GET', '/api/v1/irm/admin/quality-records/:id/report', `/api/v1/irm/admin/quality-records/${U}/report`, IRM_VIEW],
  ['GET', '/api/v1/irm/admin/settings', '/api/v1/irm/admin/settings', IRM_VIEW],
  ['PUT', '/api/v1/irm/admin/settings', '/api/v1/irm/admin/settings', ADMIN],
  ['POST', '/api/v1/prm/admin/partners/:partnerId/death', `/api/v1/prm/admin/partners/${U}/death`, ADMIN],
  ['GET', '/api/v1/prm/admin/projects', '/api/v1/prm/admin/projects', [...ADMIN, ...LEADERS]],
  ['GET', '/api/v1/prm/admin/projects/:id', `/api/v1/prm/admin/projects/${U}`, [...ADMIN, ...LEADERS]],
  ['POST', '/api/v1/prm/admin/projects', '/api/v1/prm/admin/projects', ADMIN],
  ['PATCH', '/api/v1/prm/admin/projects/:id', `/api/v1/prm/admin/projects/${U}`, ADMIN],
  ['POST', '/api/v1/prm/admin/projects/:id/status', `/api/v1/prm/admin/projects/${U}/status`, ADMIN],
  ['PUT', '/api/v1/prm/admin/projects/:id/schedule', `/api/v1/prm/admin/projects/${U}/schedule`, ADMIN],
  ['POST', '/api/v1/prm/admin/projects/:id/files', `/api/v1/prm/admin/projects/${U}/files`, ADMIN],
  ['DELETE', '/api/v1/prm/admin/projects/:id/files/:fileId', `/api/v1/prm/admin/projects/${U}/files/${U}`, ADMIN],
  ['GET', '/api/v1/prm/admin/reports', '/api/v1/prm/admin/reports', ADMIN],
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
const ADMIN_ONLY = /^\/api\/v1\/(admin\/(staff|settings|demo-login|holidays|notifications|notification-templates|audit|system|recycle-bin)|prm\/settings)(\/|$)/; // PRM settings: Admin only
/** IRM actions Sub Admin does not get (0064): IRM settings and moving / defaulting an investor's payment date. */
/** Deleting a Growth Partner or guest (0073): the Admin role only. */
const DELETE_ONLY_ADMIN = new Set(['DELETE /api/v1/admin/growth-partners/:id', 'DELETE /api/v1/admin/guests/:id']);
const IRM_NOT_SUB = new Set(['PUT /api/v1/irm/admin/settings', 'POST /api/v1/irm/admin/templates', 'PUT /api/v1/irm/admin/templates/:id', 'POST /api/v1/irm/admin/projects/:projectId/save-template', 'POST /api/v1/irm/admin/holdings/:holdingId/stages/:stageNo/extend', 'POST /api/v1/irm/admin/holdings/:holdingId/stages/:stageNo/default', 'POST /api/v1/irm/admin/projects/:projectId/stages/:stageNo/dates']);
const MATRIX: Array<[string, string, string, Role[]]> = BASE.map(([m, p, u, allowed]) => {
  const sub = allowed.includes('ADMIN') && !ADMIN_ONLY.test(p) && !DELETE_ONLY_ADMIN.has(`${m} ${p}`) && !IRM_NOT_SUB.has(`${m} ${p}`);
  const roles = new Set<Role>(allowed.filter((r) => r !== 'SUB_ADMIN' && r !== 'MD_SUB'));
  if (sub) roles.add('SUB_ADMIN');
  if (sub || allowed.includes('MD')) roles.add('MD_SUB');
  return [m, p, u, [...roles]];
});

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
    // An investor (IRM): account made directly, signed in with mobile + emailed code (test outbox).
    const im = uniqueMobile();
    await pool.query(`INSERT INTO irm.investors (pan_number, full_name, mobile_e164, email) VALUES ($1, 'Matrix Investor', $2, 'inv.matrix@example.com')`,
      [`MATRX${String(Math.floor(1000 + Math.random() * 8999))}Q`, `+91${im}`]);
    const ch = await request(app.getHttpServer()).post('/api/v1/auth/investor/request-otp').send({ mobile: im });
    const v = await request(app.getHttpServer()).post('/api/v1/auth/investor/verify-otp').send({ challengeId: ch.body.challengeId, code: app.get(OtpDeliveryService).testOutbox.get(`+91${im}`) });
    jars.investor = absorb({}, v);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('the matrix lists every registered API address (no address without an expectation)', () => {
    const routes = ((app.getHttpAdapter().getInstance() as any)._router.stack as any[]).filter((l) => l.route).map((l) => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`).sort();
    expect(MATRIX.map(([m, p]) => `${m} ${p}`).sort()).toEqual(routes);
    expect(routes).toHaveLength(298); // 100 + 11 PRM Phase 1 + 16 PRM Phase 2 + 33 PRM Phases 3–5 + 4 stage marks / nominee + 2 deactivate / reactivate + 6 acceptance codes / accepted price / BDM coordinate + 1 landowner payout + 34 IRM Phase 1 + 27 IRM Phase 2 + 23 IRM Phase 3 + 18 IRM Phase 4 + 13 IRM Phase 5 + 3 work linked to payments + 4 recycle bin + 3 demo login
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
