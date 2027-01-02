import { randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { hmac, safeEqual } from '../common/crypto';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { RequestMeta, StaffContext } from './auth-context';

/** Turns itself off after this many days, so a forgotten demo login never stays open. */
export const DEMO_DAYS = 30;
/** The demo partner's number and GP ID: outside the real GP number series. */
export const DEMO_MOBILE = '+916000000000';
const DEMO_GP_NUMBER = 999999;

/** The demo login for app store reviewers (migration 0074): one look-only partner with a code that stays the same. */
@Injectable()
export class DemoLoginService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {}

  private hash(code: string): string {
    return hmac(this.config.otpHmacKey, `demo-login:${code}`);
  }

  async status() {
    const r = (await this.pool.query<{ expires_at: Date }>('SELECT expires_at FROM identity.demo_login WHERE expires_at > now()')).rows[0];
    return { on: !!r, mobile: DEMO_MOBILE.slice(3), expiresAt: r ? r.expires_at.toISOString() : null };
  }

  /** True only for the demo partner's number, while the demo login is on, with its current code. */
  async accepts(mobile: string, code: string): Promise<boolean> {
    if (mobile !== DEMO_MOBILE) return false;
    const r = (await this.pool.query<{ code_hash: string }>(
      `SELECT d.code_hash FROM identity.demo_login d JOIN partner.growth_partners p ON p.id = d.partner_id AND p.is_demo
        WHERE p.mobile_e164 = $1 AND d.expires_at > now()`, [mobile])).rows[0];
    return !!r && safeEqual(r.code_hash, this.hash(code));
  }

  /** Turns the demo login on with a NEW code, returned this once. Anyone signed in with the old code is signed out. */
  async turnOn(actor: StaffContext, meta: RequestMeta) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.change(actor, meta, 'DEMO_LOGIN_ON', this.hash(code));
    return { ...(await this.status()), code };
  }

  async turnOff(actor: StaffContext, meta: RequestMeta) {
    await this.change(actor, meta, 'DEMO_LOGIN_OFF', null);
    return this.status();
  }

  private async change(actor: StaffContext, meta: RequestMeta, action: string, codeHash: string | null): Promise<void> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('demo-login'))`);
      let id = (await c.query<{ id: string }>('SELECT id FROM partner.growth_partners WHERE is_demo')).rows[0]?.id;
      if (!id && codeHash) {
        if ((await c.query('SELECT 1 FROM partner.growth_partners WHERE mobile_e164 = $1 OR gp_number = $2', [DEMO_MOBILE, DEMO_GP_NUMBER])).rowCount) {
          throw new ApiError('RECORD_IN_USE', {}, 'The demo number is already used by another Growth Partner.');
        }
        id = (await c.query<{ id: string }>(
          `INSERT INTO partner.growth_partners
             (full_name, mobile_e164, email, age, gender, category_id, profile_image_key, status, kyc_status, gp_number, gp_id, activated_at, is_demo)
           VALUES ('Demo Partner (app review)', $1, 'demo-login@example.invalid', 35, 'PREFER_NOT_TO_SAY', 19, 'demo/none', 'ACTIVE', 'VERIFIED',
                   $2, $3, now(), true) RETURNING id`, [DEMO_MOBILE, DEMO_GP_NUMBER, `SGP-GP-${DEMO_GP_NUMBER}`])).rows[0].id;
      }
      if (id) {
        await c.query(
          `INSERT INTO identity.demo_login (partner_id, code_hash, expires_at, updated_by)
           VALUES ($1, $2, CASE WHEN $2::text IS NULL THEN NULL ELSE now() + $3 * interval '1 day' END, $4)
           ON CONFLICT (id) DO UPDATE SET partner_id = EXCLUDED.partner_id, code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at,
             updated_at = now(), updated_by = EXCLUDED.updated_by`, [id, codeHash, DEMO_DAYS, actor.staffId]);
        await c.query(`UPDATE partner.growth_partners SET status = $2, updated_at = now() WHERE id = $1`, [id, codeHash ? 'ACTIVE' : 'DEACTIVATED']);
        await c.query(
          `UPDATE identity.sessions SET revoked_at = now(), revoke_reason = 'ACCOUNT_INACTIVE'
            WHERE subject_type = 'GROWTH_PARTNER' AND subject_id = $1 AND revoked_at IS NULL`, [id]);
        await this.audit.record({
          category: 'SECURITY', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType: 'growth_partner', entityId: id,
          metadata: codeHash ? { days: DEMO_DAYS } : {}, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
        }, c);
      }
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
}
