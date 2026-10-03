import { randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { hmac, safeEqual, UUID_RE } from '../common/crypto';
import { normaliseIndianMobile } from '../common/mobile';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { RequestMeta } from './auth-context';
import { OtpDeliveryService } from './otp-delivery';
import { IssuedSession, SessionService } from './session.service';

/**
 * Growth Partner OTP login (TS §22, Schema V1.2 §14.3). The response never reveals whether a mobile
 * number is registered (P2-5): a challenge is always created, but a code is sent only to registered partners.
 */
@Injectable()
export class GpAuthService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settings: SettingsService,
    private readonly delivery: OtpDeliveryService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  private codeHash(challengeId: string, code: string): string {
    return hmac(this.config.otpHmacKey, `${challengeId}:${code}`);
  }

  private async isLocked(mobile: string, lockoutMinutes: number, maxAttempts: number): Promise<boolean> {
    const { rows } = await this.pool.query(
      `SELECT 1 FROM identity.otp_challenges
        WHERE mobile_e164 = $1 AND purpose = 'GP_LOGIN' AND attempts >= $2
          AND consumed_at > now() - ($3 || ' minutes')::interval LIMIT 1`,
      [mobile, maxAttempts, String(lockoutMinutes)],
    );
    return rows.length > 0;
  }

  async requestOtp(rawMobile: unknown, meta: RequestMeta): Promise<{ challengeId: string; expiresAt: string; resendAfter: string }> {
    const mobile = normaliseIndianMobile(rawMobile);
    if (!mobile) throw new ApiError('INVALID_MOBILE_FORMAT');
    const s = await this.settings.auth();
    if (await this.isLocked(mobile, s.otpLockoutMinutes, s.otpMaxAttempts)) throw new ApiError('ACCOUNT_LOCKED');
    const last = await this.pool.query<{ next: Date }>(
      `SELECT created_at + ($2 || ' seconds')::interval AS next FROM identity.otp_challenges
        WHERE mobile_e164 = $1 AND purpose = 'GP_LOGIN' ORDER BY created_at DESC LIMIT 1`,
      [mobile, String(s.otpResendCooldownSeconds)],
    );
    if (last.rows[0] && last.rows[0].next > new Date()) {
      throw new ApiError('OTP_RESEND_COOLDOWN', { resendAfter: last.rows[0].next.toISOString() });
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const client = await this.pool.connect();
    let challenge: { id: string; expires_at: Date; created_at: Date };
    try {
      await client.query('BEGIN');
      // Only the newest code for a number can be used.
      await client.query(
        `UPDATE identity.otp_challenges SET consumed_at = now()
          WHERE mobile_e164 = $1 AND purpose = 'GP_LOGIN' AND consumed_at IS NULL`,
        [mobile],
      );
      const ins = await client.query(
        `INSERT INTO identity.otp_challenges (mobile_e164, purpose, code_hash, expires_at, request_ip)
         VALUES ($1, 'GP_LOGIN', 'pending', now() + ($2 || ' seconds')::interval, $3) RETURNING id, expires_at, created_at`,
        [mobile, String(s.otpTtlSeconds), meta.ip],
      );
      challenge = ins.rows[0];
      await client.query('UPDATE identity.otp_challenges SET code_hash = $2 WHERE id = $1', [challenge.id, this.codeHash(challenge.id, code)]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    const partner = await this.pool.query('SELECT 1 FROM partner.growth_partners WHERE mobile_e164 = $1', [mobile]);
    if (partner.rows[0]) await this.delivery.send(mobile, code);
    return {
      challengeId: challenge.id,
      expiresAt: challenge.expires_at.toISOString(),
      resendAfter: new Date(challenge.created_at.getTime() + s.otpResendCooldownSeconds * 1000).toISOString(),
    };
  }

  async verifyOtp(challengeId: unknown, rawCode: unknown, meta: RequestMeta): Promise<{ session: IssuedSession; partner: Record<string, unknown> }> {
    if (typeof challengeId !== 'string' || !UUID_RE.test(challengeId) || typeof rawCode !== 'string' || !/^\d{6}$/.test(rawCode)) {
      throw new ApiError('OTP_INVALID');
    }
    const s = await this.settings.auth();
    const { rows } = await this.pool.query(
      `SELECT id, mobile_e164, code_hash, expires_at, attempts, consumed_at FROM identity.otp_challenges
        WHERE id = $1 AND purpose = 'GP_LOGIN'`,
      [challengeId],
    );
    const ch = rows[0];
    if (!ch) throw new ApiError('OTP_INVALID');
    const auditBase = { category: 'SECURITY' as const, actorType: 'PUBLIC' as const, entityType: 'otp_challenge', entityId: ch.id, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
    if (await this.isLocked(ch.mobile_e164, s.otpLockoutMinutes, s.otpMaxAttempts)) throw new ApiError('ACCOUNT_LOCKED');
    if (ch.consumed_at) throw new ApiError('OTP_INVALID');
    if (ch.expires_at <= new Date()) throw new ApiError('OTP_EXPIRED');

    if (!safeEqual(ch.code_hash, this.codeHash(ch.id, rawCode))) {
      const upd = await this.pool.query<{ attempts: number }>(
        `UPDATE identity.otp_challenges SET attempts = attempts + 1,
                consumed_at = CASE WHEN attempts + 1 >= $2 THEN now() ELSE consumed_at END
          WHERE id = $1 RETURNING attempts`,
        [ch.id, s.otpMaxAttempts],
      );
      if (upd.rows[0].attempts >= s.otpMaxAttempts) {
        await this.audit.record({ ...auditBase, action: 'ACCOUNT_LOCKED', metadata: { channel: 'GP_OTP', lockoutMinutes: s.otpLockoutMinutes } });
        throw new ApiError('OTP_ATTEMPTS_EXCEEDED');
      }
      await this.audit.record({ ...auditBase, action: 'LOGIN_FAILED', metadata: { channel: 'GP_OTP', reason: 'WRONG_CODE' } });
      throw new ApiError('OTP_INVALID');
    }

    await this.pool.query('UPDATE identity.otp_challenges SET consumed_at = now() WHERE id = $1', [ch.id]);
    const gp = await this.pool.query(
      'SELECT id, gp_id, status, kyc_status FROM partner.growth_partners WHERE mobile_e164 = $1',
      [ch.mobile_e164],
    );
    const p = gp.rows[0];
    if (!p) {
      await this.audit.record({ ...auditBase, action: 'LOGIN_FAILED', metadata: { channel: 'GP_OTP', reason: 'NO_PARTNER' } });
      throw new ApiError('OTP_INVALID');
    }
    const session = await this.sessions.create('GROWTH_PARTNER', p.id, meta);
    await this.audit.record({
      ...auditBase, actorType: 'GROWTH_PARTNER', actorId: p.id, action: 'LOGIN_SUCCEEDED', entityType: 'growth_partner', entityId: p.id,
      metadata: { channel: 'GP_OTP', sessionId: session.sessionId },
    });
    return { session, partner: { id: p.id, gpId: p.gp_id, status: p.status, kycStatus: p.kyc_status } };
  }
}
