import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { randomToken, sha256 } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { SettingsService } from '../settings/settings.service';
import { AuthContext, RequestMeta } from './auth-context';
import { ACCESS_TOKEN_SECONDS, signToken, verifyToken } from './tokens';

export interface IssuedSession {
  sessionId: string;
  access: string;
  refresh: string;
  csrf: string;
  expiresAt: Date;
  accessMaxAgeMs: number;
  sessionMaxAgeMs: number;
}

/** Sessions (Schema V1.2 §14.4): partner 30 days, staff 12 hours with 30-minute inactivity limit (P2-2). */
@Injectable()
export class SessionService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settings: SettingsService,
  ) {}

  async create(subjectType: 'STAFF' | 'GROWTH_PARTNER', subjectId: string, meta: RequestMeta, client?: PoolClient): Promise<IssuedSession> {
    const s = await this.settings.auth();
    const lifetimeMs = subjectType === 'STAFF' ? s.staffSessionHours * 3600_000 : s.gpSessionDays * 86_400_000;
    const refresh = randomToken();
    const { rows } = await (client ?? this.pool).query<{ id: string; expires_at: Date }>(
      `INSERT INTO identity.sessions (subject_type, subject_id, refresh_token_hash, expires_at, ip_address, user_agent)
       VALUES ($1, $2, $3, now() + ($4 || ' milliseconds')::interval, $5, $6) RETURNING id, expires_at`,
      [subjectType, subjectId, sha256(refresh), String(lifetimeMs), meta.ip, meta.userAgent],
    );
    return this.issue(rows[0].id, rows[0].expires_at, refresh, randomToken(24));
  }

  private issue(sessionId: string, expiresAt: Date, refresh: string, csrf: string): IssuedSession {
    const accessSeconds = Math.min(ACCESS_TOKEN_SECONDS, Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000)));
    const access = signToken({ typ: 'access', sid: sessionId, exp: Math.floor(Date.now() / 1000) + accessSeconds }, this.config.sessionSigningKey);
    return { sessionId, access, refresh, csrf, expiresAt, accessMaxAgeMs: accessSeconds * 1000, sessionMaxAgeMs: Math.max(0, expiresAt.getTime() - Date.now()) };
  }

  /** Checks the access token AND the session row on every request, so logout/deactivation take effect at once. */
  async authenticate(accessToken: string | undefined): Promise<AuthContext> {
    const payload = verifyToken(accessToken, this.config.sessionSigningKey, 'access');
    if (!payload?.sid) throw new ApiError('UNAUTHENTICATED');
    return this.loadActiveSession(payload.sid);
  }

  private async loadActiveSession(sessionId: string): Promise<AuthContext> {
    const { rows } = await this.pool.query(
      `SELECT id, subject_type, subject_id, expires_at, revoked_at, last_used_at FROM identity.sessions WHERE id = $1`,
      [sessionId],
    );
    const row = rows[0];
    if (!row || row.revoked_at || row.expires_at <= new Date()) throw new ApiError('SESSION_REVOKED');
    if (row.subject_type === 'STAFF') {
      const s = await this.settings.auth();
      if (Date.now() - row.last_used_at.getTime() > s.staffInactivityMinutes * 60_000) {
        await this.revoke(row.id, 'INACTIVITY');
        throw new ApiError('SESSION_REVOKED');
      }
      const staff = await this.pool.query(
        // Permissions = the role's own, plus the Sub Admin grant when "Sub Admin access" is ticked (migration 0046–0047),
        // plus the PRM actions an Admin ticked for this person (migration 0049).
        `SELECT u.id, u.is_active, r.code AS role, u.sub_admin_access,
                COALESCE(array_agg(DISTINCT p.code ORDER BY p.code) FILTER (WHERE p.code IS NOT NULL), '{}') AS permissions
           FROM identity.staff_users u
           JOIN identity.staff_user_roles ur ON ur.staff_user_id = u.id
           JOIN identity.roles r ON r.id = ur.role_id
           LEFT JOIN LATERAL (
                 SELECT rp.permission_id FROM identity.role_permissions rp
                  WHERE rp.role_id = r.id
                     OR (u.sub_admin_access AND rp.role_id = (SELECT id FROM identity.roles WHERE code = 'SUB_ADMIN'))
                 UNION
                 SELECT sp.permission_id FROM identity.staff_user_permissions sp WHERE sp.staff_user_id = u.id
               ) g ON true
           LEFT JOIN identity.permissions p ON p.id = g.permission_id
          WHERE u.id = $1 GROUP BY u.id, u.is_active, r.code, u.sub_admin_access`,
        [row.subject_id],
      );
      const u = staff.rows[0];
      if (!u || !u.is_active) {
        await this.revoke(row.id, 'ACCOUNT_INACTIVE');
        throw new ApiError('SESSION_REVOKED');
      }
      await this.touch(row.id);
      return { actorType: 'STAFF', sessionId: row.id, staffId: u.id, role: u.role, subAdminAccess: u.sub_admin_access, permissions: u.permissions };
    }
    const gp = await this.pool.query('SELECT id FROM partner.growth_partners WHERE id = $1', [row.subject_id]);
    if (!gp.rows[0]) {
      await this.revoke(row.id, 'ACCOUNT_INACTIVE');
      throw new ApiError('SESSION_REVOKED');
    }
    await this.touch(row.id);
    return { actorType: 'GROWTH_PARTNER', sessionId: row.id, partnerId: row.subject_id };
  }

  private async touch(sessionId: string): Promise<void> {
    await this.pool.query('UPDATE identity.sessions SET last_used_at = now() WHERE id = $1', [sessionId]);
  }

  /** Rotates the refresh token. The old token stops working immediately. */
  async refresh(refreshToken: string | undefined): Promise<IssuedSession> {
    if (!refreshToken) throw new ApiError('UNAUTHENTICATED');
    const { rows } = await this.pool.query('SELECT id FROM identity.sessions WHERE refresh_token_hash = $1', [sha256(refreshToken)]);
    if (!rows[0]) throw new ApiError('SESSION_REVOKED');
    await this.loadActiveSession(rows[0].id); // applies expiry, revocation, inactivity and account checks
    const next = randomToken();
    const upd = await this.pool.query<{ id: string; expires_at: Date }>(
      `UPDATE identity.sessions SET refresh_token_hash = $2, last_used_at = now()
        WHERE id = $1 AND refresh_token_hash = $3 AND revoked_at IS NULL RETURNING id, expires_at`,
      [rows[0].id, sha256(next), sha256(refreshToken)],
    );
    if (!upd.rows[0]) throw new ApiError('SESSION_REVOKED');
    return this.issue(upd.rows[0].id, upd.rows[0].expires_at, next, randomToken(24));
  }

  async revoke(sessionId: string, reason: string): Promise<void> {
    await this.pool.query(
      `UPDATE identity.sessions SET revoked_at = now(), revoke_reason = $2 WHERE id = $1 AND revoked_at IS NULL`,
      [sessionId, reason],
    );
  }

  async revokeAllForSubject(subjectType: 'STAFF' | 'GROWTH_PARTNER', subjectId: string, reason: string, client?: PoolClient): Promise<void> {
    await (client ?? this.pool).query(
      `UPDATE identity.sessions SET revoked_at = now(), revoke_reason = $3
        WHERE subject_type = $1 AND subject_id = $2 AND revoked_at IS NULL`,
      [subjectType, subjectId, reason],
    );
  }
}
