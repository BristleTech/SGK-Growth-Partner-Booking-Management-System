import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Request, Response } from 'express';
import { Pool } from 'pg';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { PG_POOL } from '../database/database.module';
import { AuditService } from '../audit/audit.service';
import { AuthContext, RequestMeta } from './auth-context';
import { COOKIE, clearAuthCookies, setSecondFactorCookie, setSessionCookies } from './cookies';
import { GpAuthService } from './gp-auth.service';
import { AllowDemo, AllowInvestor, Auth, AuthGuard, Meta, RequireActor, assertCsrf } from './guards';
import { InvestorAuthService } from './investor-auth.service';
import { IssuedSession, SessionService } from './session.service';
import { StaffAuthService, StaffLoginResult } from './staff-auth.service';
import { StaffPasswordResetService } from './staff-password-reset.service';
import { RateLimitGuard, RateLimited } from '../security/rate-limit';
import { SECOND_FACTOR_TOKEN_SECONDS } from './tokens';
import { ApiError } from '../errors/api-error';

/** Schema V1.2 §20.1 plus GET /auth/me (P2-7) and the authenticator set-up step (C11). */
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly gp: GpAuthService,
    private readonly investor: InvestorAuthService,
    private readonly staff: StaffAuthService,
    private readonly staffReset: StaffPasswordResetService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  private setSession(res: Response, s: IssuedSession): void {
    setSessionCookies(res, this.config.cookieSecure, s);
  }

  @Post('gp/request-otp')
  @UseGuards(RateLimitGuard)
  @RateLimited('gp-otp-request')
  @HttpCode(200)
  requestOtp(@Body() body: { mobile?: unknown }, @Meta() meta: RequestMeta) {
    return this.gp.requestOtp(body?.mobile, meta);
  }

  @Post('gp/verify-otp')
  @UseGuards(RateLimitGuard)
  @RateLimited('gp-otp-verify')
  @HttpCode(200)
  async verifyOtp(@Body() body: { challengeId?: unknown; code?: unknown }, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const { session, partner } = await this.gp.verifyOtp(body?.challengeId, body?.code, meta);
    this.setSession(res, session);
    return { partner, sessionExpiresAt: session.expiresAt.toISOString() };
  }

  /** Investor sign-in (IRM), step 1: a code to the investor's registered email (same answer for any number). */
  @Post('investor/request-otp')
  @UseGuards(RateLimitGuard)
  @RateLimited('investor-otp-request')
  @HttpCode(200)
  requestInvestorOtp(@Body() body: { mobile?: unknown }, @Meta() meta: RequestMeta) {
    return this.investor.requestOtp(body?.mobile, meta);
  }

  @Post('investor/verify-otp')
  @UseGuards(RateLimitGuard)
  @RateLimited('investor-otp-verify')
  @HttpCode(200)
  async verifyInvestorOtp(@Body() body: { challengeId?: unknown; code?: unknown }, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const { session, investor } = await this.investor.verifyOtp(body?.challengeId, body?.code, meta);
    this.setSession(res, session);
    return { investor, sessionExpiresAt: session.expiresAt.toISOString() };
  }

  /** A signed-in investor asks for a code before changing their bank account. */
  @Post('investor/step-up')
  @UseGuards(RateLimitGuard, AuthGuard)
  @RateLimited('investor-otp-request')
  @RequireActor('INVESTOR')
  @HttpCode(200)
  investorStepUp(@Auth() auth: AuthContext, @Meta() meta: RequestMeta) {
    if (auth.actorType !== 'INVESTOR') throw new ApiError('FORBIDDEN');
    return this.investor.requestStepUp(auth.investorId, meta);
  }

  private staffResponse(res: Response, r: StaffLoginResult) {
    if (r.kind === 'second_factor') {
      setSecondFactorCookie(res, this.config.cookieSecure, r.token, SECOND_FACTOR_TOKEN_SECONDS * 1000);
      return { secondFactorRequired: true, enrolmentRequired: r.enrolmentRequired };
    }
    res.clearCookie(COOKIE.secondFactor, { path: '/api/v1/auth' });
    this.setSession(res, r.session);
    return { secondFactorRequired: false, staff: r.staff, sessionExpiresAt: r.session.expiresAt.toISOString() };
  }

  @Post('staff/login')
  @UseGuards(RateLimitGuard)
  @RateLimited('staff-login')
  @HttpCode(200)
  async staffLogin(@Body() body: { login?: unknown; email?: unknown; password?: unknown }, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    return this.staffResponse(res, await this.staff.login(body?.login ?? body?.email, body?.password, meta));
  }

  @Post('staff/second-factor/setup')
  @UseGuards(RateLimitGuard)
  @RateLimited('staff-second-factor')
  @HttpCode(200)
  setupSecondFactor(@Req() req: Request, @Meta() meta: RequestMeta) {
    return this.staff.setupSecondFactor(req.cookies?.[COOKIE.secondFactor], meta);
  }

  @Post('staff/second-factor')
  @UseGuards(RateLimitGuard)
  @RateLimited('staff-second-factor')
  @HttpCode(200)
  async secondFactor(@Req() req: Request, @Body() body: { code?: unknown }, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    return this.staffResponse(res, await this.staff.verifySecondFactor(req.cookies?.[COOKIE.secondFactor], body?.code, meta));
  }

  /** Staff "Forgot password", step 1: email a reset code (same answer whether or not the address is a staff account). */
  @Post('staff/forgot-password')
  @UseGuards(RateLimitGuard)
  @RateLimited('staff-password-reset-request')
  @HttpCode(200)
  forgotStaffPassword(@Body() body: { email?: unknown }, @Meta() meta: RequestMeta) {
    return this.staffReset.request(body?.email, meta);
  }

  /** Staff "Forgot password", step 2: the emailed code and a new password. */
  @Post('staff/reset-password')
  @UseGuards(RateLimitGuard)
  @RateLimited('staff-password-reset')
  @HttpCode(204)
  async resetStaffPassword(@Body() body: { email?: unknown; code?: unknown; newPassword?: unknown }, @Meta() meta: RequestMeta): Promise<void> {
    await this.staffReset.reset(body?.email, body?.code, body?.newPassword, meta);
  }

  @Post('staff/change-password')
  @UseGuards(RateLimitGuard, AuthGuard)
  @RateLimited('staff-change-password')
  @RequireActor('STAFF')
  @HttpCode(204)
  async changeStaffPassword(@Auth() auth: AuthContext, @Body() body: { currentPassword?: unknown; newPassword?: unknown }, @Meta() meta: RequestMeta): Promise<void> {
    if (auth.actorType !== 'STAFF') throw new ApiError('FORBIDDEN');
    await this.staff.changePassword(auth.staffId, auth.sessionId, body?.currentPassword, body?.newPassword, meta);
  }

  @Post('refresh')
  @UseGuards(RateLimitGuard)
  @RateLimited('session-refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    assertCsrf(req);
    const s = await this.sessions.refresh(req.cookies?.[COOKIE.refresh]);
    this.setSession(res, s);
    return { sessionExpiresAt: s.expiresAt.toISOString() };
  }

  @Post('logout')
  @HttpCode(204)
  @UseGuards(AuthGuard)
  @AllowInvestor()
  @AllowDemo()
  async logout(@Auth() auth: AuthContext, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.sessions.revoke(auth.sessionId, 'LOGOUT');
    const isStaff = auth.actorType === 'STAFF';
    await this.audit.record({
      category: 'SECURITY', actorType: auth.actorType, actorId: isStaff ? auth.staffId : auth.actorType === 'INVESTOR' ? auth.investorId : auth.partnerId,
      actorRole: isStaff ? auth.role : null, action: 'LOGOUT', entityType: 'session', entityId: auth.sessionId,
      ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    });
    clearAuthCookies(res, this.config.cookieSecure);
  }

  @Get('me')
  @UseGuards(AuthGuard)
  @AllowInvestor()
  async me(@Auth() auth: AuthContext) {
    if (auth.actorType === 'INVESTOR') {
      const i = (await this.pool.query('SELECT full_name, mobile_e164, email, status FROM irm.investors WHERE id = $1', [auth.investorId])).rows[0];
      return { actorType: 'INVESTOR', id: auth.investorId, fullName: i.full_name, mobile: i.mobile_e164, email: i.email, status: i.status };
    }
    if (auth.actorType === 'STAFF') {
      const { rows } = await this.pool.query(
        'SELECT full_name, email, second_factor_required, totp_confirmed_at FROM identity.staff_users WHERE id = $1',
        [auth.staffId],
      );
      const u = rows[0];
      return {
        actorType: 'STAFF', id: auth.staffId, fullName: u.full_name, email: u.email, role: auth.role, subAdminAccess: !!auth.subAdminAccess, permissions: auth.permissions,
        secondFactorRequired: u.second_factor_required, secondFactorEnrolled: !!u.totp_confirmed_at,
      };
    }
    const { rows } = await this.pool.query(
      'SELECT full_name, gp_id, status, kyc_status FROM partner.growth_partners WHERE id = $1',
      [auth.partnerId],
    );
    const p = rows[0];
    return { actorType: 'GROWTH_PARTNER', id: auth.partnerId, fullName: p.full_name, gpId: p.gp_id, status: p.status, kycStatus: p.kyc_status };
  }
}

