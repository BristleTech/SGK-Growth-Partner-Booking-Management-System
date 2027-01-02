import { randomInt } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Pool } from 'pg';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { hmac, safeEqual, UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { RequestMeta } from './auth-context';
import { OtpDeliveryError, OtpDeliveryService, OtpDestination, maskEmail } from './otp-delivery';

export type OtpPurpose = 'GP_LOGIN' | 'GP_REGISTRATION' | 'INVESTOR_LOGIN' | 'INVESTOR_STEP_UP';

/** Keyed hash of an email destination (registration challenges are bound to it; the address itself is not stored). */
export function emailTargetHash(key: string, email: string): string {
  return hmac(key, `email:${email.trim().toLowerCase()}`);
}

/**
 * One-time codes for partner login and registration, with the founder-approved rules (P2-3, P3-14):
 * valid 5 minutes, 5 attempts, 60 seconds before a new code, 30-minute lockout. Codes are stored only as HMACs.
 */
@Injectable()
export class OtpChallengeService {
  private readonly logger = new Logger('OtpChallenge');
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settings: SettingsService,
    private readonly delivery: OtpDeliveryService,
    private readonly audit: AuditService,
  ) {}

  /** The binding hash for an email destination (see emailTargetHash). */
  targetHashFor(email: string): string {
    return emailTargetHash(this.config.otpHmacKey, email);
  }

  private codeHash(challengeId: string, code: string): string {
    return hmac(this.config.otpHmacKey, `${challengeId}:${code}`);
  }

  private async isLocked(mobile: string, purpose: OtpPurpose): Promise<boolean> {
    const s = await this.settings.auth();
    const { rows } = await this.pool.query(
      `SELECT 1 FROM identity.otp_challenges
        WHERE mobile_e164 = $1 AND purpose = $2 AND attempts >= $3
          AND consumed_at > now() - ($4 || ' minutes')::interval LIMIT 1`,
      [mobile, purpose, s.otpMaxAttempts, String(s.otpLockoutMinutes)],
    );
    return rows.length > 0;
  }

  /**
   * Creates a challenge. The code is delivered only when `toEmail` is given; the answer is identical either way (the
   * caller never reveals whether a number is registered). Phase 13: in email mode the message is sent AFTER this method
   * returns, so the response time does not reveal it either; the outcome is recorded in the audit log, never the code.
   * `targetHash` binds a registration challenge to the address the code was sent to.
   */
  async issue(
    mobile: string,
    purpose: OtpPurpose,
    toEmail: string | null,
    meta: RequestMeta,
    opts: { targetHash?: string | null } = {},
  ): Promise<{ challengeId: string; expiresAt: string; resendAfter: string }> {
    const s = await this.settings.auth();
    if (await this.isLocked(mobile, purpose)) throw new ApiError('ACCOUNT_LOCKED');
    const last = await this.pool.query<{ next: Date }>(
      `SELECT created_at + ($3 || ' seconds')::interval AS next FROM identity.otp_challenges
        WHERE mobile_e164 = $1 AND purpose = $2 ORDER BY created_at DESC LIMIT 1`,
      [mobile, purpose, String(s.otpResendCooldownSeconds)],
    );
    if (last.rows[0] && last.rows[0].next > new Date()) {
      throw new ApiError('OTP_RESEND_COOLDOWN', { resendAfter: last.rows[0].next.toISOString() });
    }
    // Phase 13: the same resend wait per destination address, so one inbox cannot be flooded by rotating mobile numbers.
    if (opts.targetHash) {
      const lastTarget = await this.pool.query<{ next: Date }>(
        `SELECT created_at + ($2 || ' seconds')::interval AS next FROM identity.otp_challenges
          WHERE delivery_target_hash = $1 ORDER BY created_at DESC LIMIT 1`,
        [opts.targetHash, String(s.otpResendCooldownSeconds)],
      );
      if (lastTarget.rows[0] && lastTarget.rows[0].next > new Date()) {
        throw new ApiError('OTP_RESEND_COOLDOWN', { resendAfter: lastTarget.rows[0].next.toISOString() });
      }
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const client = await this.pool.connect();
    let ch: { id: string; expires_at: Date; created_at: Date };
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE identity.otp_challenges SET consumed_at = now() WHERE mobile_e164 = $1 AND purpose = $2 AND consumed_at IS NULL`,
        [mobile, purpose],
      );
      const ins = await client.query(
        `INSERT INTO identity.otp_challenges (mobile_e164, purpose, code_hash, expires_at, request_ip, delivery_target_hash)
         VALUES ($1, $2, 'pending', now() + ($3 || ' seconds')::interval, $4, $5) RETURNING id, expires_at, created_at`,
        [mobile, purpose, String(s.otpTtlSeconds), meta.ip, opts.targetHash ?? null],
      );
      ch = ins.rows[0];
      await client.query('UPDATE identity.otp_challenges SET code_hash = $2 WHERE id = $1', [ch.id, this.codeHash(ch.id, code)]);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    if (toEmail) {
      const to: OtpDestination = { mobileE164: mobile, email: toEmail, purpose };
      if (this.delivery.mode === 'test') await this.delivery.send(to, code, s.otpTtlSeconds); // development / test: as before
      else void this.deliverEmail(ch.id, to, code, s.otpTtlSeconds, meta);
    }
    return {
      challengeId: ch.id,
      expiresAt: ch.expires_at.toISOString(),
      resendAfter: new Date(ch.created_at.getTime() + s.otpResendCooldownSeconds * 1000).toISOString(),
    };
  }

  /** Email mode: sends the code and records the outcome. Never throws, never logs the code or the full address. */
  private async deliverEmail(challengeId: string, to: OtpDestination, code: string, ttlSeconds: number, meta: RequestMeta): Promise<void> {
    const base = { category: 'SECURITY' as const, actorType: 'SYSTEM_JOB' as const, entityType: 'otp_challenge', entityId: challengeId, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
    try {
      await this.delivery.send(to, code, ttlSeconds);
      await this.audit.record({ ...base, action: 'OTP_EMAIL_SENT', metadata: { purpose: to.purpose, to: maskEmail(to.email) } }).catch(() => undefined);
    } catch (e) {
      const category = e instanceof OtpDeliveryError ? e.category : 'UNKNOWN';
      this.logger.warn(`OTP email not sent for challenge ${challengeId}: ${category}`);
      await this.audit.record({ ...base, action: 'OTP_DELIVERY_FAILED', metadata: { purpose: to.purpose, channel: 'EMAIL', reason: category } }).catch(() => undefined);
    }
  }

  /** Checks a code. On success the challenge is used up and its mobile number returned. */
  async check(
    challengeId: unknown,
    rawCode: unknown,
    purpose: OtpPurpose,
    meta: RequestMeta,
    audit: { channel: string; failedAction: string },
    opts: { targetHash?: string; /** another code accepted for this number (the demo login) */ accepts?: (mobile: string, code: string) => Promise<boolean> } = {},
  ): Promise<{ challengeId: string; mobile: string }> {
    if (typeof challengeId !== 'string' || !UUID_RE.test(challengeId) || typeof rawCode !== 'string' || !/^\d{6}$/.test(rawCode)) {
      throw new ApiError('OTP_INVALID');
    }
    const s = await this.settings.auth();
    const { rows } = await this.pool.query(
      `SELECT id, mobile_e164, code_hash, expires_at, consumed_at, delivery_target_hash FROM identity.otp_challenges WHERE id = $1 AND purpose = $2`,
      [challengeId, purpose],
    );
    const ch = rows[0];
    if (!ch) throw new ApiError('OTP_INVALID');
    const base = { category: 'SECURITY' as const, actorType: 'PUBLIC' as const, entityType: 'otp_challenge', entityId: ch.id, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
    if (await this.isLocked(ch.mobile_e164, purpose)) throw new ApiError('ACCOUNT_LOCKED');
    if (ch.consumed_at) throw new ApiError('OTP_INVALID');
    if (ch.expires_at <= new Date()) throw new ApiError('OTP_EXPIRED');
    // Phase 13: a registration code is valid only for the address it was sent to (treated exactly like a wrong code).
    const targetOk = opts.targetHash === undefined || (typeof ch.delivery_target_hash === 'string' && safeEqual(ch.delivery_target_hash, opts.targetHash));
    const codeOk = safeEqual(ch.code_hash, this.codeHash(ch.id, rawCode)) || (!!opts.accepts && (await opts.accepts(ch.mobile_e164, rawCode)));
    if (!codeOk || !targetOk) {
      const upd = await this.pool.query<{ attempts: number }>(
        `UPDATE identity.otp_challenges SET attempts = attempts + 1,
                consumed_at = CASE WHEN attempts + 1 >= $2 THEN now() ELSE consumed_at END
          WHERE id = $1 RETURNING attempts`,
        [ch.id, s.otpMaxAttempts],
      );
      if (upd.rows[0].attempts >= s.otpMaxAttempts) {
        await this.audit.record({ ...base, action: 'ACCOUNT_LOCKED', metadata: { channel: audit.channel, lockoutMinutes: s.otpLockoutMinutes } });
        throw new ApiError('OTP_ATTEMPTS_EXCEEDED');
      }
      await this.audit.record({ ...base, action: audit.failedAction, metadata: { channel: audit.channel, reason: 'WRONG_CODE' } });
      throw new ApiError('OTP_INVALID');
    }
    const used = await this.pool.query('UPDATE identity.otp_challenges SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL RETURNING id', [ch.id]);
    if (!used.rows[0]) throw new ApiError('OTP_INVALID'); // a parallel request already used this code
    return { challengeId: ch.id, mobile: ch.mobile_e164 };
  }
}
