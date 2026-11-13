import { randomInt } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Pool } from 'pg';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { hmac, safeEqual } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { RequestMeta } from './auth-context';
import { OtpDeliveryError, OtpDeliveryService, OtpDestination, isDeliverableEmail, maskEmail } from './otp-delivery';
import { burnPasswordCheck, checkPasswordPolicy, hashPassword } from './password';

/** How long an emailed staff reset code stays valid (longer than a login code: email can be slow). */
export const STAFF_RESET_TTL_SECONDS = 15 * 60;
/** The same answer whether or not the email belongs to a staff account, so the screen never reveals who is staff. */
export const STAFF_RESET_SENT = { sent: true } as const;

/**
 * Staff "Forgot password": a 6-digit code is emailed to the staff member's own sign-in address; the code plus a new
 * password resets it. The authenticator app (Admin, MD, CEO, BDM) is still asked for at the next sign-in, so an email
 * inbox alone is not enough to get in. Codes are stored only as keyed hashes.
 */
@Injectable()
export class StaffPasswordResetService {
  private readonly logger = new Logger('StaffPasswordReset');
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settings: SettingsService,
    private readonly delivery: OtpDeliveryService,
    private readonly audit: AuditService,
  ) {}

  private codeHash(resetId: string, code: string): string {
    return hmac(this.config.otpHmacKey, `staff-reset:${resetId}:${code}`);
  }

  private async findStaff(email: string) {
    const { rows } = await this.pool.query<{ id: string; email: string; is_active: boolean; role: string }>(
      `SELECT u.id, u.email, u.is_active, r.code AS role FROM identity.staff_users u
         JOIN identity.staff_user_roles ur ON ur.staff_user_id = u.id
         JOIN identity.roles r ON r.id = ur.role_id WHERE lower(u.email) = lower($1)`,
      [email.trim()],
    );
    return rows[0];
  }

  /** Sends a reset code if the email belongs to an active staff account. The answer is the same either way. */
  async request(email: unknown, meta: RequestMeta): Promise<typeof STAFF_RESET_SENT> {
    if (typeof email !== 'string' || !isDeliverableEmail(email.trim())) {
      throw new ApiError('VALIDATION_FAILED', { fields: { email: 'Enter a valid email address' } });
    }
    const sec = { category: 'SECURITY' as const, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
    const staff = await this.findStaff(email);
    if (!staff || !staff.is_active) {
      await this.audit.record({
        ...sec, actorType: 'PUBLIC', action: 'STAFF_PASSWORD_RESET_REQUESTED', entityType: 'staff_user', entityId: staff?.id ?? null,
        metadata: { sent: false, reason: staff ? 'INACTIVE_ACCOUNT' : 'UNKNOWN_ACCOUNT' },
      });
      return STAFF_RESET_SENT;
    }
    const s = await this.settings.auth();
    // One code per wait period; a repeat inside it is answered the same way but sends nothing (no inbox flooding).
    const recent = await this.pool.query(
      `SELECT 1 FROM identity.staff_password_resets WHERE staff_user_id = $1 AND created_at > now() - ($2 || ' seconds')::interval LIMIT 1`,
      [staff.id, String(s.otpResendCooldownSeconds)],
    );
    if (recent.rows[0]) return STAFF_RESET_SENT;

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const client = await this.pool.connect();
    let resetId: string;
    try {
      await client.query('BEGIN');
      await client.query('UPDATE identity.staff_password_resets SET consumed_at = now() WHERE staff_user_id = $1 AND consumed_at IS NULL', [staff.id]);
      const ins = await client.query<{ id: string }>(
        `INSERT INTO identity.staff_password_resets (staff_user_id, code_hash, expires_at, request_ip)
         VALUES ($1, 'pending', now() + ($2 || ' seconds')::interval, $3) RETURNING id`,
        [staff.id, String(STAFF_RESET_TTL_SECONDS), meta.ip],
      );
      resetId = ins.rows[0].id;
      await client.query('UPDATE identity.staff_password_resets SET code_hash = $2 WHERE id = $1', [resetId, this.codeHash(resetId, code)]);
      await this.audit.record({
        ...sec, actorType: 'PUBLIC', action: 'STAFF_PASSWORD_RESET_REQUESTED', entityType: 'staff_user', entityId: staff.id, metadata: { sent: true },
      }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    const to: OtpDestination = { mobileE164: staff.email.toLowerCase(), email: staff.email, purpose: 'STAFF_PASSWORD_RESET' };
    if (this.delivery.mode === 'test') await this.deliver(resetId, staff.id, to, code, meta);
    else void this.deliver(resetId, staff.id, to, code, meta); // sent after answering, so timing reveals nothing
    return STAFF_RESET_SENT;
  }

  /** Sends the code and records the outcome. Never throws, never logs the code or the full address. */
  private async deliver(resetId: string, staffId: string, to: OtpDestination, code: string, meta: RequestMeta): Promise<void> {
    const base = { category: 'SECURITY' as const, actorType: 'SYSTEM_JOB' as const, entityType: 'staff_user', entityId: staffId, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
    try {
      await this.delivery.send(to, code, STAFF_RESET_TTL_SECONDS);
      await this.audit.record({ ...base, action: 'OTP_EMAIL_SENT', metadata: { purpose: to.purpose, to: maskEmail(to.email), resetId } }).catch(() => undefined);
    } catch (e) {
      const category = e instanceof OtpDeliveryError ? e.category : 'UNKNOWN';
      this.logger.warn(`Staff reset email not sent for ${resetId}: ${category}`);
      await this.audit.record({ ...base, action: 'OTP_DELIVERY_FAILED', metadata: { purpose: to.purpose, channel: 'EMAIL', reason: category, resetId } }).catch(() => undefined);
    }
  }

  /** Checks the emailed code and sets the new password. Clears any lockout and signs the account out everywhere. */
  async reset(email: unknown, rawCode: unknown, newPassword: unknown, meta: RequestMeta): Promise<void> {
    const s = await this.settings.auth();
    const policy = checkPasswordPolicy(newPassword, s.staffPasswordMinLength);
    if (policy) throw new ApiError('VALIDATION_FAILED', { fields: { newPassword: policy } });
    if (typeof email !== 'string' || !email.trim() || typeof rawCode !== 'string' || !/^\d{6}$/.test(rawCode)) {
      throw new ApiError('OTP_INVALID');
    }
    const staff = await this.findStaff(email);
    if (!staff || !staff.is_active) {
      await burnPasswordCheck(rawCode); // same response time as a real account
      throw new ApiError('OTP_INVALID');
    }
    const sec = { category: 'SECURITY' as const, actorType: 'PUBLIC' as const, entityType: 'staff_user', entityId: staff.id, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
    const { rows } = await this.pool.query<{ id: string; code_hash: string; expires_at: Date }>(
      `SELECT id, code_hash, expires_at FROM identity.staff_password_resets
        WHERE staff_user_id = $1 AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1`,
      [staff.id],
    );
    const r = rows[0];
    if (!r) throw new ApiError('OTP_INVALID');
    if (r.expires_at <= new Date()) throw new ApiError('OTP_EXPIRED');
    if (!safeEqual(r.code_hash, this.codeHash(r.id, rawCode))) {
      const upd = await this.pool.query<{ attempts: number }>(
        `UPDATE identity.staff_password_resets SET attempts = attempts + 1,
                consumed_at = CASE WHEN attempts + 1 >= $2 THEN now() ELSE consumed_at END
          WHERE id = $1 RETURNING attempts`,
        [r.id, s.otpMaxAttempts],
      );
      await this.audit.record({ ...sec, action: 'STAFF_PASSWORD_RESET_FAILED', metadata: { reason: 'WRONG_CODE', attempts: upd.rows[0].attempts } });
      if (upd.rows[0].attempts >= s.otpMaxAttempts) throw new ApiError('OTP_ATTEMPTS_EXCEEDED');
      throw new ApiError('OTP_INVALID');
    }
    const hash = await hashPassword(newPassword as string);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const used = await client.query('UPDATE identity.staff_password_resets SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL RETURNING id', [r.id]);
      if (!used.rows[0]) throw new ApiError('OTP_INVALID'); // a parallel request already used this code
      await client.query(
        'UPDATE identity.staff_users SET password_hash = $2, failed_login_count = 0, locked_until = NULL, updated_at = now() WHERE id = $1',
        [staff.id, hash],
      );
      await client.query(
        `UPDATE identity.sessions SET revoked_at = now(), revoke_reason = 'PASSWORD_RESET'
          WHERE subject_type = 'STAFF' AND subject_id = $1 AND revoked_at IS NULL`,
        [staff.id],
      );
      await this.audit.record({ ...sec, action: 'STAFF_PASSWORD_RESET', metadata: { via: 'email-code' } }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
}
