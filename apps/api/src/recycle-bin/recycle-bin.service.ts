import { Inject, Injectable, Logger } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { FILE_STORAGE, FileStorage } from '../files/file-storage';
import { OPEN_BOOKING, partnerOpenWork } from '../partners/partner-open-work';

/** Days a deleted partner or guest can still be restored. The database functions (0073) enforce the same 7 days. */
export const BIN_DAYS = 7;
const IN_BIN = `deleted_at IS NOT NULL AND purged_at IS NULL AND deleted_at > now() - interval '${BIN_DAYS} days'`;
const DUE = `purged_at IS NULL AND deleted_at <= now() - interval '${BIN_DAYS} days'`;

export type BinKind = 'partner' | 'guest';

/** Admin-only delete of Growth Partners and guests, with a 7-day recycle bin (migration 0073). */
@Injectable()
export class RecycleBinService {
  private readonly logger = new Logger('RecycleBin');

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    private readonly audit: AuditService,
  ) {}

  async list() {
    const { rows } = await this.pool.query(
      `SELECT x.*, u.full_name AS by_name FROM (
         SELECT 'partner' AS kind, id, full_name, mobile_e164, gp_id, deleted_at, deleted_by FROM partner.growth_partners WHERE ${IN_BIN}
         UNION ALL
         SELECT 'guest', id, full_name, mobile_e164, NULL, deleted_at, deleted_by FROM guest.guests WHERE ${IN_BIN}) x
         LEFT JOIN identity.staff_users u ON u.id = x.deleted_by ORDER BY x.deleted_at DESC`);
    return {
      days: BIN_DAYS,
      items: rows.map((r) => ({
        kind: r.kind as BinKind, id: r.id, name: r.full_name, mobile: r.mobile_e164, gpId: r.gp_id,
        deletedAt: r.deleted_at.toISOString(), deletedBy: r.by_name,
        removedAt: new Date(r.deleted_at.getTime() + BIN_DAYS * 86_400_000).toISOString(),
      })),
    };
  }

  /** Moves a partner to the bin and signs them out. Refused while anything is open or a project was ever sent to SGK. */
  async deletePartner(id: string, actor: StaffContext, meta: RequestMeta) {
    return this.tx(id, async (c) => {
      const p = (await c.query('SELECT status, gp_id, is_demo FROM partner.growth_partners WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id])).rows[0];
      if (!p) throw new ApiError('NOT_FOUND');
      if (p.is_demo) throw new ApiError('RECORD_IN_USE', {}, 'This is the demo account for app reviewers. Turn it off in Booking settings instead.');
      const blocked = await partnerOpenWork(c, id);
      const sent = (await c.query(`SELECT count(*)::int AS n FROM prm.deals WHERE growth_partner_id = $1 AND status <> 'DRAFT'`, [id])).rows[0].n;
      if (sent) blocked.push(`${sent} PRM project${sent === 1 ? '' : 's'} on record, which SGK must keep (deactivate the account instead)`);
      if (blocked.length) throw new ApiError('RECORD_IN_USE', { reasons: blocked }, `This partner cannot be deleted: ${blocked.join('; ')}.`);
      await c.query(
        `UPDATE partner.growth_partners SET status_before_delete = status, status = 'DEACTIVATED', deleted_at = now(), deleted_by = $2, updated_at = now()
          WHERE id = $1`, [id, actor.staffId]);
      await c.query(
        `UPDATE identity.sessions SET revoked_at = now(), revoke_reason = 'ACCOUNT_INACTIVE'
          WHERE subject_type = 'GROWTH_PARTNER' AND subject_id = $1 AND revoked_at IS NULL`, [id]);
      await this.record(c, 'PARTNER_MOVED_TO_BIN', 'partner', id, actor, meta, { gpId: p.gp_id, status: p.status });
      return { deleted: true };
    });
  }

  /** Moves a guest to the bin. Refused while the guest is on a booking that is still open (Reception needs the name). */
  async deleteGuest(id: string, actor: StaffContext, meta: RequestMeta) {
    return this.tx(id, async (c) => {
      if (!(await c.query('SELECT 1 FROM guest.guests WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id])).rowCount) throw new ApiError('NOT_FOUND');
      const open = (await c.query(
        `SELECT b.reference_id FROM booking.booking_guests g JOIN booking.bookings b ON b.id = g.booking_id
          WHERE g.guest_id = $1 AND b.status IN ${OPEN_BOOKING} ORDER BY b.booking_date`, [id])).rows.map((r) => r.reference_id as string);
      if (open.length) {
        throw new ApiError('RECORD_IN_USE', { bookings: open }, `This guest is on a booking that is still open (${open.join(', ')}). Finish or cancel it first.`);
      }
      await c.query('UPDATE guest.guests SET deleted_at = now(), deleted_by = $2 WHERE id = $1', [id, actor.staffId]);
      await this.record(c, 'GUEST_MOVED_TO_BIN', 'guest', id, actor, meta);
      return { deleted: true };
    });
  }

  /** Puts a partner (with the status they had) or a guest back, while the 7 days last. */
  async restore(kind: string, id: string, actor: StaffContext, meta: RequestMeta) {
    if (kind !== 'partner' && kind !== 'guest') throw new ApiError('NOT_FOUND');
    return this.tx(id, async (c) => {
      const r = kind === 'partner'
        ? await c.query(
          `UPDATE partner.growth_partners SET status = status_before_delete, status_before_delete = NULL, deleted_at = NULL, deleted_by = NULL, updated_at = now()
            WHERE id = $1 AND ${IN_BIN}`, [id])
        : await c.query(`UPDATE guest.guests SET deleted_at = NULL, deleted_by = NULL WHERE id = $1 AND ${IN_BIN}`, [id]);
      if (!r.rowCount) throw new ApiError('NOT_FOUND');
      await this.record(c, kind === 'partner' ? 'PARTNER_RESTORED' : 'GUEST_RESTORED', kind, id, actor, meta);
      return { restored: true };
    });
  }

  /**
   * recycle-bin-purge: erases everything whose 7 days are over. A partner's files go first, so a failure half-way is
   * simply finished by the next run (the row is still due). One failing record does not stop the others.
   */
  async purgeDue(): Promise<number> {
    const guests = (await this.pool.query(`SELECT id FROM guest.guests WHERE ${DUE}`)).rows;
    const partners = (await this.pool.query(`SELECT id, gp_id, profile_image_key FROM partner.growth_partners WHERE ${DUE}`)).rows;
    let n = 0;
    let failure: unknown;
    const attempt = async (fn: () => Promise<boolean>) => {
      try {
        if (await fn()) n++;
      } catch (e) {
        failure = e;
        this.logger.error(`could not erase a record: ${(e as { code?: string }).code ?? 'error'}`);
      }
    };
    for (const g of guests) {
      await attempt(() => this.purge('SELECT guest.purge_deleted_guest($1) AS done', g.id, 'GUEST_ERASED', 'guest'));
    }
    for (const p of partners) {
      await attempt(async () => {
        if ((await this.pool.query(`SELECT 1 FROM prm.deals WHERE growth_partner_id = $1 AND status <> 'DRAFT'`, [p.id])).rowCount) {
          throw new Error('partner has PRM projects on record');
        }
        const keys = (await this.pool.query(
          `SELECT storage_key FROM partner.kyc_documents WHERE growth_partner_id = $1
           UNION SELECT storage_key FROM prm.files WHERE growth_partner_id = $1 OR deal_id IN (SELECT id FROM prm.deals WHERE growth_partner_id = $1)`, [p.id])).rows
          .map((r) => r.storage_key as string);
        for (const key of [p.profile_image_key as string, ...keys]) {
          if (!key.startsWith('test/')) await this.storage.delete(key); // 'test/…' = a development partner without a real file
        }
        return this.purge('SELECT partner.purge_deleted_partner($1) AS done', p.id, 'PARTNER_ERASED', 'partner', { gpId: p.gp_id });
      });
    }
    if (n) this.logger.log(`erased ${n} record(s) after ${BIN_DAYS} days in the recycle bin`);
    if (failure) throw failure; // shown as a failed run in System health
    return n;
  }

  private async purge(sql: string, id: string, action: string, kind: BinKind, metadata: Record<string, unknown> = {}): Promise<boolean> {
    return this.tx(id, async (c) => {
      if (!(await c.query(sql, [id])).rows[0].done) return false;
      await this.audit.record({ category: 'BUSINESS', actorType: 'SYSTEM_JOB', action, entityType: ENTITY[kind], entityId: id, metadata: { ...metadata, afterDays: BIN_DAYS } }, c);
      return true;
    });
  }

  /** No name, mobile or email here: audit events can never be changed, so they would outlive the erased person. */
  private async record(c: PoolClient, action: string, kind: BinKind, id: string, actor: StaffContext, meta: RequestMeta, metadata: Record<string, unknown> = {}) {
    await this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType: ENTITY[kind], entityId: id,
      metadata, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }

  private async tx<T>(id: string, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const r = await fn(client);
      await client.query('COMMIT');
      return r;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
}

const ENTITY: Record<BinKind, string> = { partner: 'growth_partner', guest: 'guest' };
