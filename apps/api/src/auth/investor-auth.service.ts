import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { normaliseIndianMobile } from '../common/mobile';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { AuditService } from '../audit/audit.service';
import { RequestMeta } from './auth-context';
import { OtpChallengeService } from './otp-challenge.service';
import { IssuedSession, SessionService } from './session.service';

/**
 * Investor sign-in (IRM Layer 3, PRD v1.1 FR-AUTH). Same rules as partner login: the mobile number is the login ID and
 * the 6-digit code goes ONLY to the investor's own email (proven when they accepted the investment). The answer to
 * "send me a code" is the same whether or not the number belongs to an investor. One browser at a time: signing in ends
 * the investor's other sessions.
 */
@Injectable()
export class InvestorAuthService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly otp: OtpChallengeService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  async requestOtp(rawMobile: unknown, meta: RequestMeta) {
    const mobile = normaliseIndianMobile(rawMobile);
    if (!mobile) throw new ApiError('INVALID_MOBILE_FORMAT');
    const inv = (await this.pool.query<{ email: string }>(`SELECT email FROM irm.investors WHERE mobile_e164 = $1 AND status = 'ACTIVE'`, [mobile])).rows[0];
    return this.otp.issue(mobile, 'INVESTOR_LOGIN', inv?.email ?? null, meta);
  }

  async verifyOtp(challengeId: unknown, rawCode: unknown, meta: RequestMeta): Promise<{ session: IssuedSession; investor: Record<string, unknown> }> {
    const ok = await this.otp.check(challengeId, rawCode, 'INVESTOR_LOGIN', meta, { channel: 'INVESTOR_OTP', failedAction: 'LOGIN_FAILED' });
    const inv = (await this.pool.query('SELECT id, full_name, status FROM irm.investors WHERE mobile_e164 = $1', [ok.mobile])).rows[0];
    const base = { category: 'SECURITY' as const, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
    if (!inv) {
      await this.audit.record({ ...base, actorType: 'PUBLIC', action: 'LOGIN_FAILED', entityType: 'otp_challenge', entityId: ok.challengeId, metadata: { channel: 'INVESTOR_OTP', reason: 'NO_INVESTOR' } });
      throw new ApiError('OTP_INVALID');
    }
    if (inv.status !== 'ACTIVE') {
      await this.audit.record({ ...base, actorType: 'INVESTOR', actorId: inv.id, action: 'LOGIN_FAILED', entityType: 'investor', entityId: inv.id, metadata: { channel: 'INVESTOR_OTP', reason: 'ACCOUNT_DEACTIVATED' } });
      throw new ApiError('GP_DEACTIVATED'); // same wording: "This account is deactivated. Please contact SGK."
    }
    await this.sessions.revokeAllForSubject('INVESTOR', inv.id, 'NEW_LOGIN');
    const session = await this.sessions.create('INVESTOR', inv.id, meta);
    await this.audit.record({
      ...base, actorType: 'INVESTOR', actorId: inv.id, action: 'LOGIN_SUCCEEDED', entityType: 'investor', entityId: inv.id,
      metadata: { channel: 'INVESTOR_OTP', sessionId: session.sessionId },
    });
    return { session, investor: { id: inv.id, fullName: inv.full_name } };
  }

  /** A fresh code to the investor's own email before a sensitive change (bank account). */
  async requestStepUp(investorId: string, meta: RequestMeta) {
    const inv = (await this.pool.query(`SELECT mobile_e164, email FROM irm.investors WHERE id = $1 AND status = 'ACTIVE'`, [investorId])).rows[0];
    if (!inv) throw new ApiError('NOT_FOUND');
    return this.otp.issue(inv.mobile_e164, 'INVESTOR_STEP_UP', inv.email, meta);
  }

  /** Checks a step-up code: it must have been issued for this investor's own mobile. */
  async checkStepUp(investorId: string, challengeId: unknown, code: unknown, meta: RequestMeta, db: Pool | PoolClient = this.pool): Promise<void> {
    const inv = (await db.query('SELECT mobile_e164 FROM irm.investors WHERE id = $1', [investorId])).rows[0];
    if (!inv) throw new ApiError('NOT_FOUND');
    const ok = await this.otp.check(challengeId, code, 'INVESTOR_STEP_UP', meta, { channel: 'INVESTOR_STEP_UP', failedAction: 'STEP_UP_FAILED' }).catch(asFieldError);
    if (ok.mobile !== inv.mobile_e164) throw asFieldError(new ApiError('OTP_INVALID'));
  }
}

/**
 * A wrong or expired code while signed in is a form error on the code field (400), not 401: the screen must not read it
 * as "signed out".
 */
export function asFieldError(e: unknown): never {
  if (e instanceof ApiError && (e.code === 'OTP_INVALID' || e.code === 'OTP_EXPIRED')) {
    throw new ApiError('VALIDATION_FAILED', { fields: { code: e.code === 'OTP_EXPIRED' ? 'That code has expired. Ask for a new one.' : 'That code is incorrect.' } });
  }
  throw e;
}
