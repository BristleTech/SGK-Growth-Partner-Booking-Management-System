import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { normaliseIndianMobile } from '../common/mobile';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { RequestMeta } from './auth-context';
import { burnPasswordCheck, checkPasswordPolicy, hashPassword, verifyPassword } from './password';
import { IssuedSession, SessionService } from './session.service';
import { SECOND_FACTOR_TOKEN_SECONDS, signToken, verifyToken } from './tokens';
import { decryptSecret, encryptSecret, generateTotpSecret, otpauthUri, verifyTotp } from './totp';

export type StaffLoginResult =
  | { kind: 'session'; session: IssuedSession; staff: Record<string, unknown> }
  | { kind: 'second_factor'; token: string; enrolmentRequired: boolean };

/** Staff login (TS §23): email or mobile number + password, then authenticator code for Admin, Sub Admin, MD, CEO, BDM (C11). */
@Injectable()
export class StaffAuthService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settings: SettingsService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  private async loadStaff(where: string, value: string) {
    const { rows } = await this.pool.query(
      `SELECT u.*, r.code AS role FROM identity.staff_users u
         JOIN identity.staff_user_roles ur ON ur.staff_user_id = u.id
         JOIN identity.roles r ON r.id = ur.role_id WHERE ${where}`,
      [value],
    );
    return rows[0];
  }

  private sec(meta: RequestMeta) {
    return { category: 'SECURITY' as const, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
  }

  /** Counts a failed password or authenticator code; locks the account at the limit (P2-4). */
  private async recordFailure(staff: { id: string; role: string }, meta: RequestMeta, reason: string, wrongError?: ApiError): Promise<never> {
    const s = await this.settings.auth();
    const { rows } = await this.pool.query<{ locked: boolean }>(
      `UPDATE identity.staff_users
          SET failed_login_count = CASE WHEN failed_login_count + 1 >= $2 THEN 0 ELSE failed_login_count + 1 END,
              locked_until = CASE WHEN failed_login_count + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE locked_until END,
              updated_at = now()
        WHERE id = $1 RETURNING (locked_until > now()) AS locked`,
      [staff.id, s.staffMaxFailedLogins, String(s.staffLockoutMinutes)],
    );
    const base = { ...this.sec(meta), actorType: 'STAFF' as const, actorId: staff.id, actorRole: staff.role, entityType: 'staff_user', entityId: staff.id };
    if (rows[0]?.locked) {
      await this.audit.record({ ...base, action: 'ACCOUNT_LOCKED', metadata: { channel: 'STAFF', reason, lockoutMinutes: s.staffLockoutMinutes } });
      throw new ApiError('ACCOUNT_LOCKED');
    }
    await this.audit.record({ ...base, action: 'LOGIN_FAILED', metadata: { channel: 'STAFF', reason } });
    throw wrongError ?? new ApiError(reason === 'WRONG_SECOND_FACTOR' ? 'OTP_INVALID' : 'INVALID_CREDENTIALS');
  }

  /**
   * A signed-in staff member changes their own password. The current password is required; a wrong one counts
   * towards the same lockout as a wrong login. Every other session of this account is signed out.
   */
  async changePassword(staffId: string, sessionId: string, currentPassword: unknown, newPassword: unknown, meta: RequestMeta): Promise<void> {
    const fields: Record<string, string> = {};
    if (typeof currentPassword !== 'string' || !currentPassword) fields.currentPassword = 'Enter your current password';
    const s = await this.settings.auth();
    const policy = checkPasswordPolicy(newPassword, s.staffPasswordMinLength);
    if (policy) fields.newPassword = policy;
    else if (newPassword === currentPassword) fields.newPassword = 'Choose a password different from the current one';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });

    const staff = await this.loadStaff('u.id = $1', staffId);
    if (!staff || !staff.is_active) throw new ApiError('UNAUTHENTICATED');
    if (staff.locked_until && staff.locked_until > new Date()) throw new ApiError('ACCOUNT_LOCKED');
    if (!(await verifyPassword(staff.password_hash, currentPassword as string))) {
      return this.recordFailure(staff, meta, 'WRONG_PASSWORD', new ApiError('VALIDATION_FAILED', { fields: { currentPassword: 'Your current password is incorrect' } }));
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'UPDATE identity.staff_users SET password_hash = $2, failed_login_count = 0, updated_at = now() WHERE id = $1',
        [staff.id, await hashPassword(newPassword as string)],
      );
      await client.query(
        `UPDATE identity.sessions SET revoked_at = now(), revoke_reason = 'PASSWORD_CHANGED'
          WHERE subject_type = 'STAFF' AND subject_id = $1 AND id <> $2 AND revoked_at IS NULL`,
        [staff.id, sessionId],
      );
      await this.audit.record({
        ...this.sec(meta), actorType: 'STAFF', actorId: staff.id, actorRole: staff.role, action: 'STAFF_PASSWORD_CHANGED',
        entityType: 'staff_user', entityId: staff.id, metadata: { otherSessionsSignedOut: true },
      }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  private async startSession(staff: { id: string; role: string; full_name: string; email: string }, meta: RequestMeta, secondFactor: boolean, method = secondFactor ? 'PASSWORD_AUTHENTICATOR' : 'PASSWORD'): Promise<StaffLoginResult> {
    await this.pool.query('UPDATE identity.staff_users SET failed_login_count = 0, last_login_at = now(), updated_at = now() WHERE id = $1', [staff.id]);
    const session = await this.sessions.create('STAFF', staff.id, meta);
    await this.audit.record({
      ...this.sec(meta), actorType: 'STAFF', actorId: staff.id, actorRole: staff.role, action: 'LOGIN_SUCCEEDED',
      entityType: 'staff_user', entityId: staff.id, metadata: { channel: 'STAFF', secondFactor, method, sessionId: session.sessionId },
    });
    return { kind: 'session', session, staff: { id: staff.id, fullName: staff.full_name, email: staff.email, role: staff.role } };
  }

  /**
   * `login` is the staff member's email OR mobile number (Sub Admins log in with their mobile number). Anything
   * without an "@" is read as an Indian mobile number; one that isn't valid is treated like an unknown account.
   */
  async login(login: unknown, password: unknown, meta: RequestMeta): Promise<StaffLoginResult> {
    if (typeof login !== 'string' || !login.trim()) throw new ApiError('VALIDATION_FAILED');
    const id = login.trim();
    const mobile = id.includes('@') ? null : normaliseIndianMobile(id);
    // Sub Admins: mobile number + authenticator code, no password (founder decision 2026-12-10).
    if ((password === undefined || password === null || password === '') && mobile) return this.mobileOnly(mobile, meta);
    if (typeof password !== 'string' || !password) throw new ApiError('VALIDATION_FAILED');
    const staff = id.includes('@')
      ? await this.loadStaff('lower(u.email) = lower($1)', id)
      : mobile ? await this.loadStaff('u.mobile_e164 = $1', mobile) : undefined;
    if (!staff || !staff.is_active) {
      await burnPasswordCheck(password);
      await this.audit.record({
        ...this.sec(meta), actorType: 'PUBLIC', action: 'LOGIN_FAILED', entityType: 'staff_user', entityId: staff?.id ?? null,
        metadata: { channel: 'STAFF', reason: staff ? 'INACTIVE_ACCOUNT' : 'UNKNOWN_ACCOUNT' },
      });
      throw new ApiError('INVALID_CREDENTIALS');
    }
    if (staff.locked_until && staff.locked_until > new Date()) throw new ApiError('ACCOUNT_LOCKED');
    if (!(await verifyPassword(staff.password_hash, password))) return this.recordFailure(staff, meta, 'WRONG_PASSWORD');

    if (staff.second_factor_required) {
      const exp = Math.floor(Date.now() / 1000) + SECOND_FACTOR_TOKEN_SECONDS;
      const token = signToken({ typ: 'second_factor', staffId: staff.id, exp }, this.config.sessionSigningKey);
      return { kind: 'second_factor', token, enrolmentRequired: !staff.totp_confirmed_at };
    }
    return this.startSession(staff, meta, false);
  }

  /** Mobile sign-in is for Sub Admins (or MD / CEO / BDM with Sub Admin access) and Project Managers (IRM Phase 3). */
  private static mobileRole(staff: { role: string; sub_admin_access: boolean }): boolean {
    return staff.role === 'SUB_ADMIN' || staff.role === 'PROJECT_MANAGER' || staff.sub_admin_access;
  }

  /** A Sub Admin or Project Manager whose authenticator is already set up. */
  private static mobileOnlyAllowed(staff: { role: string; sub_admin_access: boolean; totp_confirmed_at: Date | null; is_active: boolean }): boolean {
    return staff.is_active && StaffAuthService.mobileRole(staff) && !!staff.totp_confirmed_at;
  }

  /**
   * Mobile number + authenticator code, no password. Only for Sub Admins whose authenticator is already set up: the
   * first sign-in (authenticator set-up) still needs the starting password from Admin, so nobody who merely knows the
   * mobile number can attach their own authenticator. Every other number gets the same answer (no account discovery)
   * and then "code incorrect" at the code step. Wrong codes count towards the normal staff lockout.
   */
  private async mobileOnly(mobile: string, meta: RequestMeta): Promise<StaffLoginResult> {
    const staff = await this.loadStaff('u.mobile_e164 = $1', mobile);
    const exp = Math.floor(Date.now() / 1000) + SECOND_FACTOR_TOKEN_SECONDS;
    if (!staff || !StaffAuthService.mobileOnlyAllowed(staff)) {
      await this.audit.record({
        ...this.sec(meta), actorType: 'PUBLIC', action: 'LOGIN_FAILED', entityType: 'staff_user', entityId: staff?.id ?? null,
        metadata: { channel: 'STAFF', method: 'MOBILE_AUTHENTICATOR', reason: !staff ? 'UNKNOWN_ACCOUNT' : !staff.is_active ? 'INACTIVE_ACCOUNT' : !staff.totp_confirmed_at && StaffAuthService.mobileRole(staff) ? 'AUTHENTICATOR_NOT_SET_UP' : 'NOT_SUB_ADMIN' },
      });
      return { kind: 'second_factor', token: signToken({ typ: 'second_factor', mfaOnly: true, exp }, this.config.sessionSigningKey), enrolmentRequired: false };
    }
    if (staff.locked_until && staff.locked_until > new Date()) throw new ApiError('ACCOUNT_LOCKED');
    return { kind: 'second_factor', token: signToken({ typ: 'second_factor', staffId: staff.id, mfaOnly: true, exp }, this.config.sessionSigningKey), enrolmentRequired: false };
  }

  private async pendingStaff(token: string | undefined, purpose: 'setup' | 'verify') {
    const p = verifyToken(token, this.config.sessionSigningKey, 'second_factor');
    if (p?.mfaOnly) {
      // Never set up an authenticator without the password; unknown numbers fail like a wrong code.
      if (purpose === 'setup') throw new ApiError('FORBIDDEN', { reason: 'PASSWORD_REQUIRED' });
      if (!p.staffId) throw new ApiError('OTP_INVALID');
    }
    if (!p?.staffId) throw new ApiError('UNAUTHENTICATED');
    const staff = await this.loadStaff('u.id = $1', p.staffId);
    if (!staff || !staff.is_active || !staff.second_factor_required) throw new ApiError('UNAUTHENTICATED');
    if (p.mfaOnly && !StaffAuthService.mobileOnlyAllowed(staff)) throw new ApiError('UNAUTHENTICATED');
    if (staff.locked_until && staff.locked_until > new Date()) throw new ApiError('ACCOUNT_LOCKED');
    return { staff, mfaOnly: !!p.mfaOnly };
  }

  /** First-time authenticator set-up. Only possible after a correct password and before enrolment is confirmed. */
  async setupSecondFactor(token: string | undefined, meta: RequestMeta): Promise<{ otpauthUri: string; secret: string }> {
    const { staff } = await this.pendingStaff(token, 'setup');
    if (staff.totp_confirmed_at) throw new ApiError('FORBIDDEN', { reason: 'ALREADY_ENROLLED' });
    const secret = generateTotpSecret();
    await this.pool.query('UPDATE identity.staff_users SET totp_secret_encrypted = $2, updated_at = now() WHERE id = $1', [
      staff.id, encryptSecret(secret, this.config.totpEncryptionKey),
    ]);
    await this.audit.record({
      ...this.sec(meta), actorType: 'STAFF', actorId: staff.id, actorRole: staff.role, action: 'SECOND_FACTOR_SETUP_STARTED',
      entityType: 'staff_user', entityId: staff.id,
    });
    return { otpauthUri: otpauthUri(staff.email, secret), secret };
  }

  async verifySecondFactor(token: string | undefined, code: unknown, meta: RequestMeta): Promise<StaffLoginResult> {
    const { staff, mfaOnly } = await this.pendingStaff(token, 'verify');
    if (!staff.totp_secret_encrypted) throw new ApiError('FORBIDDEN', { reason: 'SETUP_REQUIRED' });
    const secret = decryptSecret(staff.totp_secret_encrypted, this.config.totpEncryptionKey);
    if (typeof code !== 'string' || !verifyTotp(code, secret)) return this.recordFailure(staff, meta, 'WRONG_SECOND_FACTOR');
    if (!staff.totp_confirmed_at) {
      await this.pool.query('UPDATE identity.staff_users SET totp_confirmed_at = now() WHERE id = $1', [staff.id]);
      await this.audit.record({
        ...this.sec(meta), actorType: 'STAFF', actorId: staff.id, actorRole: staff.role, action: 'SECOND_FACTOR_ENROLLED',
        entityType: 'staff_user', entityId: staff.id,
      });
    }
    return this.startSession(staff, meta, true, mfaOnly ? 'MOBILE_AUTHENTICATOR' : 'PASSWORD_AUTHENTICATOR');
  }
}
