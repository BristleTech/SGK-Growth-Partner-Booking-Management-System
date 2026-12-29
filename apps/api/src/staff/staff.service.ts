import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { normaliseIndianMobile } from '../common/mobile';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { randomBytes } from 'node:crypto';
import { checkPasswordPolicy, hashPassword } from '../auth/password';
import { SessionService } from '../auth/session.service';
import { PRM_GRANTABLE, isPrmRole } from '../prm/prm-permissions';
import { IRM_GRANTABLE } from '../irm/irm-permissions';

export const STAFF_ROLES = ['ADMIN', 'SUB_ADMIN', 'RECEPTION', 'MD', 'CEO', 'BDM', 'INTERNAL', 'LEGAL', 'ACCOUNTS', 'PROJECT_MANAGER'] as const;
/** Leaders who can also be given "Sub Admin access" without losing their own leadership decisions (migration 0046–0047). */
export const SUB_ADMIN_ACCESS_ROLES = ['MD', 'CEO', 'BDM'];
const ROLE_ERROR = 'Must be one of ADMIN, SUB_ADMIN, RECEPTION, MD, CEO, BDM, INTERNAL, LEGAL, ACCOUNTS, PROJECT_MANAGER';
const MOBILE_NEEDED = 'Sub Admins log in with their mobile number, so a mobile number is required';
const isSubAdmin = (role: string, access: boolean) => role === 'SUB_ADMIN' || access;
/** Sub Admins and Project Managers (IRM Phase 3) sign in with mobile + authenticator, so they need a mobile number. */
const needsMobile = (role: string, access: boolean) => isSubAdmin(role, access) || role === 'PROJECT_MANAGER';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PRM_ONLY_TEAMS = 'PRM actions can be given only to Internal team, Legal or Accounts staff';

/**
 * GP PRM (migration 0051): the PRM actions Admin ticks for one Internal team / Legal / Accounts member.
 * undefined = not sent (no change). Only grantable PRM actions; final approval and PRM settings stay with the roles.
 */
function parsePrmPermissions(raw: unknown, role: string, fields: Record<string, string>): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.some((p) => typeof p !== 'string')) {
    fields.prmPermissions = 'Must be a list of PRM actions';
    return undefined;
  }
  const list = [...new Set(raw as string[])].sort();
  if (list.length && !isPrmRole(role)) fields.prmPermissions = PRM_ONLY_TEAMS;
  // IRM (0064): the investor actions are given the same way, to the same three teams.
  else if (list.some((p) => ![...PRM_GRANTABLE, ...IRM_GRANTABLE].includes(p as never))) fields.prmPermissions = 'One of these actions cannot be given per person';
  return list;
}
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

export interface StaffView {
  id: string;
  fullName: string;
  email: string;
  mobile: string | null;
  role: string;
  /** MD, CEO or BDM who also has the Sub Admin permissions. */
  subAdminAccess: boolean;
  isActive: boolean;
  secondFactorRequired: boolean;
  secondFactorEnrolled: boolean;
  lastLoginAt: string | null;
  /** GP PRM actions given to this person (Internal team, Legal, Accounts only). */
  prmPermissions: string[];
}

/** Staff accounts and their single role (C41). Back end only in Phase 2; the screen is not designed yet (C09). */
@Injectable()
export class StaffService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly settings: SettingsService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  private async view(id: string): Promise<StaffView | undefined> {
    return (await this.list(id))[0];
  }

  async list(id?: string): Promise<StaffView[]> {
    const { rows } = await this.pool.query(
      `SELECT u.id, u.full_name, u.email, u.mobile_e164, r.code AS role, u.sub_admin_access, u.is_active, u.second_factor_required,
              u.totp_confirmed_at, u.last_login_at,
              ARRAY(SELECT p.code FROM identity.staff_user_permissions sp JOIN identity.permissions p ON p.id = sp.permission_id
                     WHERE sp.staff_user_id = u.id ORDER BY p.code) AS prm_permissions
         FROM identity.staff_users u
         JOIN identity.staff_user_roles ur ON ur.staff_user_id = u.id
         JOIN identity.roles r ON r.id = ur.role_id
        WHERE u.deleted_at IS NULL ${id ? 'AND u.id = $1' : ''} ORDER BY u.full_name`,
      id ? [id] : [],
    );
    return rows.map((r) => ({
      id: r.id, fullName: r.full_name, email: r.email, mobile: r.mobile_e164, role: r.role, subAdminAccess: r.sub_admin_access, isActive: r.is_active,
      secondFactorRequired: r.second_factor_required, secondFactorEnrolled: !!r.totp_confirmed_at,
      lastLoginAt: r.last_login_at ? r.last_login_at.toISOString() : null,
      prmPermissions: r.prm_permissions,
    }));
  }

  /** Staff mobiles are unique (database rule); say so on the field instead of failing with a database error. */
  private async mobileFree(db: Pick<Pool, 'query'>, mobile: string, exceptId: string | null): Promise<void> {
    const { rows } = await db.query('SELECT 1 FROM identity.staff_users WHERE mobile_e164 = $1 AND id IS DISTINCT FROM $2', [mobile, exceptId]);
    if (rows[0]) throw new ApiError('VALIDATION_FAILED', { fields: { mobile: 'This mobile number is already used by another staff account' } });
  }

  async create(input: Record<string, unknown>, actor: StaffContext, meta: RequestMeta): Promise<StaffView> {
    const s = await this.settings.auth();
    const fields: Record<string, string> = {};
    const fullName = typeof input.fullName === 'string' ? input.fullName.trim() : '';
    const email = typeof input.email === 'string' ? input.email.trim() : '';
    const role = input.role as string;
    let mobile: string | null = null;
    if (!fullName) fields.fullName = 'Required';
    if (!EMAIL_RE.test(email)) fields.email = 'Enter a valid email address';
    if (!STAFF_ROLES.includes(role as never)) fields.role = ROLE_ERROR;
    if (input.mobile !== undefined && input.mobile !== null && input.mobile !== '') {
      mobile = normaliseIndianMobile(input.mobile);
      if (!mobile) fields.mobile = 'Enter a valid Indian mobile number';
    }
    let subAdminAccess = false;
    if (input.subAdminAccess !== undefined && input.subAdminAccess !== false) {
      if (input.subAdminAccess !== true) fields.subAdminAccess = 'Must be true or false';
      else if (!SUB_ADMIN_ACCESS_ROLES.includes(role)) fields.subAdminAccess = 'Only an MD, CEO or BDM account can be given Sub Admin access';
      else subAdminAccess = true;
    }
    if (!fields.role && !fields.mobile && !mobile && needsMobile(role, subAdminAccess)) fields.mobile = MOBILE_NEEDED;
    const pw = checkPasswordPolicy(input.password, s.staffPasswordMinLength);
    if (pw) fields.password = pw;
    const prmPermissions = fields.role ? [] : (parsePrmPermissions(input.prmPermissions, role, fields) ?? []);
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const dup = await client.query('SELECT 1 FROM identity.staff_users WHERE lower(email) = lower($1)', [email]);
      if (dup.rows[0]) throw new ApiError('EMAIL_ALREADY_REGISTERED');
      if (mobile) await this.mobileFree(client, mobile, null);
      const u = await client.query<{ id: string }>(
        `INSERT INTO identity.staff_users (full_name, email, mobile_e164, password_hash, second_factor_required, sub_admin_access)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [fullName, email, mobile, await hashPassword(input.password as string), s.staffSecondFactorRoles.includes(role) || subAdminAccess, subAdminAccess],
      );
      await client.query(
        `INSERT INTO identity.staff_user_roles (staff_user_id, role_id, granted_by)
         SELECT $1, id, $3 FROM identity.roles WHERE code = $2`,
        [u.rows[0].id, role, actor.staffId],
      );
      await this.setPrmPermissions(client, u.rows[0].id, prmPermissions, actor.staffId);
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'STAFF_CREATED',
        entityType: 'staff_user', entityId: u.rows[0].id, after: { fullName, email, mobile, role, subAdminAccess, isActive: true, prmPermissions },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
      return (await this.view(u.rows[0].id))!;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async update(id: string, input: Record<string, unknown>, actor: StaffContext, meta: RequestMeta): Promise<StaffView> {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const before = await this.view(id);
    if (!before) throw new ApiError('NOT_FOUND');
    const s = await this.settings.auth();
    const fields: Record<string, string> = {};
    const next = { fullName: before.fullName, mobile: before.mobile, role: before.role, subAdminAccess: before.subAdminAccess, isActive: before.isActive };
    if (input.fullName !== undefined) {
      if (typeof input.fullName !== 'string' || !input.fullName.trim()) fields.fullName = 'Required';
      else next.fullName = input.fullName.trim();
    }
    if (input.mobile !== undefined) {
      if (input.mobile === null || input.mobile === '') next.mobile = null;
      else {
        const m = normaliseIndianMobile(input.mobile);
        if (!m) fields.mobile = 'Enter a valid Indian mobile number';
        else next.mobile = m;
      }
    }
    if (input.role !== undefined) {
      if (!STAFF_ROLES.includes(input.role as never)) fields.role = ROLE_ERROR;
      else next.role = input.role as string;
    }
    if (input.isActive !== undefined) {
      if (typeof input.isActive !== 'boolean') fields.isActive = 'Must be true or false';
      else next.isActive = input.isActive;
    }
    if (input.subAdminAccess !== undefined) {
      if (typeof input.subAdminAccess !== 'boolean') fields.subAdminAccess = 'Must be true or false';
      else if (input.subAdminAccess && !SUB_ADMIN_ACCESS_ROLES.includes(next.role)) fields.subAdminAccess = 'Only an MD, CEO or BDM account can be given Sub Admin access';
      else next.subAdminAccess = input.subAdminAccess;
    }
    // Moving to a role that can't hold the add-on (e.g. to Sub Admin itself, or Reception) removes it.
    if (!SUB_ADMIN_ACCESS_ROLES.includes(next.role)) next.subAdminAccess = false;
    if (!fields.mobile && !fields.role && !next.mobile && needsMobile(next.role, next.subAdminAccess)) fields.mobile = MOBILE_NEEDED;
    // PRM actions: kept unless sent; removed when the person moves out of the PRM teams.
    const sentPrm = fields.role ? undefined : parsePrmPermissions(input.prmPermissions, next.role, fields);
    const nextPrm = !isPrmRole(next.role) ? [] : sentPrm ?? before.prmPermissions;
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });

    if (next.mobile && next.mobile !== before.mobile) await this.mobileFree(this.pool, next.mobile, id);
    const roleChanged = next.role !== before.role;
    const accessChanged = next.subAdminAccess !== before.subAdminAccess;
    const deactivated = before.isActive && !next.isActive;
    const prmChanged = !sameList(nextPrm, before.prmPermissions);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE identity.staff_users SET full_name = $2, mobile_e164 = $3, is_active = $4, second_factor_required = $5,
                sub_admin_access = $6, updated_at = now()
          WHERE id = $1`,
        [id, next.fullName, next.mobile, next.isActive, s.staffSecondFactorRoles.includes(next.role) || next.subAdminAccess, next.subAdminAccess],
      );
      if (roleChanged) {
        // One role per person (C41): the role row is updated in place. The API's database role (sgk_app_role) may
        // not DELETE from staff_user_roles, so a delete + insert failed in production (2026-12-11).
        const changed = await client.query(
          `UPDATE identity.staff_user_roles
              SET role_id = (SELECT id FROM identity.roles WHERE code = $2), granted_by = $3, granted_at = now()
            WHERE staff_user_id = $1`,
          [id, next.role, actor.staffId],
        );
        if (changed.rowCount !== 1) throw new Error(`staff ${id} has ${changed.rowCount} role rows`);
      }
      if (prmChanged) await this.setPrmPermissions(client, id, nextPrm, actor.staffId);
      // New permissions or deactivation apply at once: existing sessions end.
      if (roleChanged || accessChanged || deactivated || prmChanged) {
        await this.sessions.revokeAllForSubject('STAFF', id, deactivated ? 'ACCOUNT_INACTIVE' : 'ROLE_CHANGED', client);
      }
      const action = deactivated ? 'STAFF_DEACTIVATED' : roleChanged ? 'STAFF_ROLE_CHANGED'
        : accessChanged ? 'STAFF_SUB_ADMIN_ACCESS_CHANGED' : prmChanged ? 'STAFF_PRM_PERMISSIONS_CHANGED' : 'STAFF_UPDATED';
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action,
        entityType: 'staff_user', entityId: id,
        before: { fullName: before.fullName, mobile: before.mobile, role: before.role, subAdminAccess: before.subAdminAccess, isActive: before.isActive, prmPermissions: before.prmPermissions },
        after: { ...next, prmPermissions: nextPrm },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return (await this.view(id))!;
  }

  /** Replaces one person's PRM actions (identity.staff_user_permissions), in the caller's transaction. */
  private async setPrmPermissions(client: PoolClient, staffId: string, codes: string[], grantedBy: string): Promise<void> {
    await client.query('DELETE FROM identity.staff_user_permissions WHERE staff_user_id = $1', [staffId]);
    if (!codes.length) return;
    await client.query(
      `INSERT INTO identity.staff_user_permissions (staff_user_id, permission_id, granted_by)
       SELECT $1, id, $3 FROM identity.permissions WHERE code = ANY($2::text[]) AND grantable_to_staff`,
      [staffId, codes, grantedBy],
    );
  }

  /**
   * Lost or changed phone: removes the linked authenticator app, clears any sign-in lockout and signs the person out.
   * The password is not changed: their next sign-in needs it, and then shows a new QR code. Admin accounts are recovered
   * only on the server (scripts/reset-staff-password.ts), so nobody can weaken an Admin sign-in from this screen.
   */
  async resetAuthenticator(id: string, actor: StaffContext, meta: RequestMeta): Promise<StaffView> {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const before = await this.view(id);
    if (!before) throw new ApiError('NOT_FOUND');
    if (before.role === 'ADMIN' || id === actor.staffId) throw new ApiError('FORBIDDEN', { reason: 'ADMIN_AUTHENTICATOR_NOT_RESETTABLE' });
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const r = await client.query(
        `UPDATE identity.staff_users
            SET totp_secret_encrypted = NULL, totp_confirmed_at = NULL, failed_login_count = 0, locked_until = NULL, updated_at = now()
          WHERE id = $1 AND deleted_at IS NULL`,
        [id],
      );
      if (r.rowCount !== 1) throw new ApiError('NOT_FOUND');
      await this.sessions.revokeAllForSubject('STAFF', id, 'AUTHENTICATOR_RESET', client);
      await this.audit.record({
        category: 'SECURITY', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'STAFF_AUTHENTICATOR_RESET',
        entityType: 'staff_user', entityId: id,
        before: { secondFactorEnrolled: before.secondFactorEnrolled }, after: { secondFactorEnrolled: false },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return (await this.view(id))!;
  }

  /**
   * Admin deletes a staff account (migration 0048). The row stays, because bookings, decisions and the audit log point
   * at it, but the person is signed out for good, their sign-in details are cleared (so the email and mobile can be
   * reused) and the account no longer appears on the Staff page. Admin accounts cannot be deleted here.
   */
  async remove(id: string, actor: StaffContext, meta: RequestMeta): Promise<{ deleted: true }> {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const before = await this.view(id);
    if (!before) throw new ApiError('NOT_FOUND');
    if (before.role === 'ADMIN' || id === actor.staffId) throw new ApiError('FORBIDDEN', { reason: 'ADMIN_ACCOUNT_NOT_DELETABLE' });
    const unusable = await hashPassword(randomBytes(32).toString('base64'));
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const r = await client.query(
        `UPDATE identity.staff_users
            SET deleted_at = now(), deleted_by = $2, is_active = false, sub_admin_access = false,
                email = 'deleted-' || id || '@deleted.invalid', mobile_e164 = NULL, password_hash = $3,
                totp_secret_encrypted = NULL, totp_confirmed_at = NULL, failed_login_count = 0, locked_until = NULL,
                updated_at = now()
          WHERE id = $1 AND deleted_at IS NULL`,
        [id, actor.staffId, unusable],
      );
      if (r.rowCount !== 1) throw new ApiError('NOT_FOUND');
      await client.query('DELETE FROM identity.staff_user_permissions WHERE staff_user_id = $1', [id]); // GP PRM actions
      await this.sessions.revokeAllForSubject('STAFF', id, 'ACCOUNT_INACTIVE', client);
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'STAFF_DELETED',
        entityType: 'staff_user', entityId: id,
        before: { fullName: before.fullName, email: before.email, mobile: before.mobile, role: before.role, subAdminAccess: before.subAdminAccess, isActive: before.isActive },
        after: { deleted: true },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return { deleted: true };
  }
}
