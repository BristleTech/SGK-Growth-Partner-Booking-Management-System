import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { normaliseIndianMobile } from '../common/mobile';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { AuditService } from '../audit/audit.service';
import { RequestMeta } from './auth-context';
import { DemoLoginService } from './demo-login.service';
import { OtpChallengeService } from './otp-challenge.service';
import { IssuedSession, SessionService } from './session.service';

/**
 * Growth Partner OTP login (TS §22, Schema V1.2 §14.3). The response never reveals whether a mobile
 * number is registered (P2-5): a challenge is always created, but a code is sent only to registered partners.
 * Phase 13: the mobile number stays the login identity; the code is emailed ONLY to the partner's own VERIFIED email
 * address (never to an address supplied in the request). A registered partner without a verified address gets the
 * same answer and no code; that case is recorded in the audit log (after the response).
 */
@Injectable()
export class GpAuthService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly otp: OtpChallengeService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly demo: DemoLoginService,
  ) {}

  async requestOtp(rawMobile: unknown, meta: RequestMeta) {
    const mobile = normaliseIndianMobile(rawMobile);
    if (!mobile) throw new ApiError('INVALID_MOBILE_FORMAT');
    const { rows } = await this.pool.query<{ id: string; email: string; email_verified_at: Date | null }>(
      'SELECT id, email, email_verified_at FROM partner.growth_partners WHERE mobile_e164 = $1', [mobile]);
    const p = rows[0];
    const result = await this.otp.issue(mobile, 'GP_LOGIN', p?.email_verified_at ? p.email : null, meta);
    if (p && !p.email_verified_at) {
      void this.audit.record({
        category: 'SECURITY', actorType: 'PUBLIC', action: 'OTP_NOT_DELIVERED', entityType: 'growth_partner', entityId: p.id,
        metadata: { purpose: 'GP_LOGIN', reason: 'NO_VERIFIED_EMAIL' }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }).catch(() => undefined);
    }
    return result;
  }

  async verifyOtp(challengeId: unknown, rawCode: unknown, meta: RequestMeta): Promise<{ session: IssuedSession; partner: Record<string, unknown> }> {
    const ok = await this.otp.check(challengeId, rawCode, 'GP_LOGIN', meta, { channel: 'GP_OTP', failedAction: 'LOGIN_FAILED' },
      { accepts: (mobile, code) => this.demo.accepts(mobile, code) });
    const gp = await this.pool.query('SELECT id, gp_id, status, kyc_status FROM partner.growth_partners WHERE mobile_e164 = $1', [ok.mobile]);
    const p = gp.rows[0];
    const base = { category: 'SECURITY' as const, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
    if (!p) {
      await this.audit.record({ ...base, actorType: 'PUBLIC', action: 'LOGIN_FAILED', entityType: 'otp_challenge', entityId: ok.challengeId, metadata: { channel: 'GP_OTP', reason: 'NO_PARTNER' } });
      throw new ApiError('OTP_INVALID');
    }
    if (p.status === 'DEACTIVATED') {
      await this.audit.record({ ...base, actorType: 'GROWTH_PARTNER', actorId: p.id, action: 'LOGIN_FAILED', entityType: 'growth_partner', entityId: p.id, metadata: { channel: 'GP_OTP', reason: 'ACCOUNT_DEACTIVATED' } });
      throw new ApiError('GP_DEACTIVATED');
    }
    const session = await this.sessions.create('GROWTH_PARTNER', p.id, meta);
    await this.audit.record({
      ...base, actorType: 'GROWTH_PARTNER', actorId: p.id, action: 'LOGIN_SUCCEEDED', entityType: 'growth_partner', entityId: p.id,
      metadata: { channel: 'GP_OTP', sessionId: session.sessionId },
    });
    return { session, partner: { id: p.id, gpId: p.gp_id, status: p.status, kycStatus: p.kyc_status } };
  }
}
