import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { addDays, isValidDate } from '../availability/business-time';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';

export const AUDIT_PAGE_SIZE = 50;
/** Most records one export may contain; a larger search must be narrowed first. */
export const AUDIT_EXPORT_MAX = 5000;

/**
 * Read-only audit-log viewer (TS §36; P11-9, P11-16). Exact stored action codes are the search key. Each submitted
 * search and each opened record writes a SECURITY record (audit of audit access). Nothing here can change the log.
 */
@Injectable()
export class AuditViewerService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  private who(staff: StaffContext, meta: RequestMeta) {
    return { category: 'SECURITY' as const, actorType: 'STAFF' as const, actorId: staff.staffId, actorRole: staff.role, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
  }

  async actions() {
    return (await this.pool.query('SELECT DISTINCT action FROM platform.audit_events ORDER BY action')).rows.map((r) => r.action);
  }

  /** The WHERE clause for the search filters (shared by search and export). Throws VALIDATION_FAILED on bad input. */
  private filter(q: Record<string, unknown>): { w: string; args: unknown[] } {
    const fields: Record<string, string> = {};
    const args: unknown[] = [];
    const where: string[] = [];
    const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace(/\?/g, `$${args.length}`)); };
    if (q.from !== undefined && q.from !== '') { if (!isValidDate(q.from)) fields.from = 'Choose a valid date'; else add(`a.occurred_at >= (?::date::timestamp AT TIME ZONE 'Asia/Kolkata')`, q.from); }
    if (q.to !== undefined && q.to !== '') { if (!isValidDate(q.to)) fields.to = 'Choose a valid date'; else add(`a.occurred_at < (?::date::timestamp AT TIME ZONE 'Asia/Kolkata' + interval '1 day')`, q.to); }
    if (q.category) { if (!['BUSINESS', 'SECURITY'].includes(q.category as string)) fields.category = 'Unknown category'; else add('a.category = ?::platform.audit_category', q.category); }
    if (q.action) { if (!/^[A-Z0-9_]{2,60}$/.test(q.action as string)) fields.action = 'Unknown action'; else add('a.action = ?', q.action); }
    if (q.entityType) { if (!/^[a-z_]{2,40}$/.test(q.entityType as string)) fields.entityType = 'Unknown entity'; else add('a.entity_type = ?', q.entityType); }
    if (typeof q.entity === 'string' && q.entity.trim()) {
      const e = q.entity.trim();
      if (UUID_RE.test(e)) add('a.entity_id = ?', e);
      else add(`a.entity_id = (SELECT booking_id FROM booking.booking_references WHERE reference_id = upper(?))`, e);
    }
    if (typeof q.actor === 'string' && q.actor.trim()) {
      const t = q.actor.trim();
      if (t.toLowerCase() === 'system') where.push(`a.actor_type = 'SYSTEM_JOB'`);
      else add(`a.actor_id IN (SELECT id FROM identity.staff_users WHERE full_name ILIKE '%' || ? || '%'
                 UNION SELECT id FROM partner.growth_partners WHERE full_name ILIKE '%' || $${args.length} || '%' OR gp_id ILIKE '%' || $${args.length} || '%')`, t);
    }
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return { w: where.length ? `WHERE ${where.join(' AND ')}` : '', args };
  }

  async search(q: Record<string, unknown>, staff: StaffContext, meta: RequestMeta) {
    const { w, args } = this.filter(q);
    const page = Math.max(1, Math.min(10_000, Number(q.page) || 1));
    const total = Number((await this.pool.query(`SELECT count(*) FROM platform.audit_events a ${w}`, args)).rows[0].count);
    const { rows } = await this.pool.query(
      `SELECT a.id, a.occurred_at, a.category, a.actor_type, a.actor_id, a.actor_role, a.action, a.entity_type, a.entity_id, host(a.ip_address) AS ip
         FROM platform.audit_events a ${w} ORDER BY a.occurred_at DESC, a.id DESC LIMIT ${AUDIT_PAGE_SIZE} OFFSET ${(page - 1) * AUDIT_PAGE_SIZE}`, args);
    const items = await this.decorate(rows);
    // Audit of audit access (P11-9): recorded only when the request represents a SUBMITTED search (Search button,
    // filter change submitted, or page change) — `submitted=true`. Opening the page loads the default list without a record.
    if (q.submitted === 'true') await this.audit.record({ ...this.who(staff, meta), action: 'AUDIT_LOG_SEARCHED', entityType: 'audit_log',
      metadata: { filters: Object.fromEntries(['from', 'to', 'category', 'action', 'entityType', 'entity', 'actor'].filter((k) => q[k]).map((k) => [k, String(q[k]).slice(0, 60)])), page, results: total } });
    return { items, page, pageSize: AUDIT_PAGE_SIZE, total };
  }

  /**
   * Export (bug sheet Dec 2026; the approved P11 design had no export — needs founder sign-off before release): every
   * record matching the search filters, at most AUDIT_EXPORT_MAX, same columns as the list (no user agent, no
   * before/after values). The file is built in the browser. Recorded as AUDIT_LOG_EXPORTED (audit of audit access).
   */
  async exportRows(body: Record<string, unknown>, staff: StaffContext, meta: RequestMeta) {
    const format = typeof body.format === 'string' ? body.format : '';
    if (!['PDF', 'EXCEL', 'WORD'].includes(format)) throw new ApiError('VALIDATION_FAILED', { fields: { format: 'Choose PDF, Excel or Word' } });
    const q = Object.fromEntries(['from', 'to', 'category', 'action', 'entityType', 'entity', 'actor'].map((k) => [k, typeof body[k] === 'string' ? body[k] : undefined]));
    const { w, args } = this.filter(q);
    const total = Number((await this.pool.query(`SELECT count(*) FROM platform.audit_events a ${w}`, args)).rows[0].count);
    if (total > AUDIT_EXPORT_MAX) {
      throw new ApiError('VALIDATION_FAILED', { fields: { export: `This search has ${total.toLocaleString('en-IN')} records. Narrow it (dates, category, action) to at most ${AUDIT_EXPORT_MAX.toLocaleString('en-IN')} to export.` } });
    }
    const { rows } = await this.pool.query(
      `SELECT a.id, a.occurred_at, a.category, a.actor_type, a.actor_id, a.actor_role, a.action, a.entity_type, a.entity_id, host(a.ip_address) AS ip
         FROM platform.audit_events a ${w} ORDER BY a.occurred_at DESC, a.id DESC LIMIT ${AUDIT_EXPORT_MAX}`, args);
    const items = await this.decorate(rows);
    await this.audit.record({ ...this.who(staff, meta), action: 'AUDIT_LOG_EXPORTED', entityType: 'audit_log',
      metadata: { format, filters: Object.fromEntries(Object.entries(q).filter(([, v]) => v).map(([k, v]) => [k, String(v).slice(0, 60)])), records: total } });
    return { items, total };
  }

  async open(id: string, staff: StaffContext, meta: RequestMeta) {
    if (!/^\d{1,18}$/.test(id)) throw new ApiError('NOT_FOUND');
    const a = (await this.pool.query(
      `SELECT a.*, host(a.ip_address) AS ip FROM platform.audit_events a WHERE a.id = $1`, [id])).rows[0];
    if (!a) throw new ApiError('NOT_FOUND');
    const [d] = await this.decorate([a]);
    await this.audit.record({ ...this.who(staff, meta), action: 'AUDIT_RECORD_VIEWED', entityType: 'audit_log', metadata: { recordId: String(a.id), recordAction: a.action } });
    return { ...d, userAgent: a.user_agent, requestId: a.request_id, before: a.before_state, after: a.after_state, metadata: a.metadata };
  }

  private async decorate(rows: Array<Record<string, any>>) {
    const staffIds = rows.filter((r) => r.actor_type === 'STAFF' && r.actor_id).map((r) => r.actor_id);
    const gpIds = rows.filter((r) => r.actor_type === 'GROWTH_PARTNER' && r.actor_id).map((r) => r.actor_id);
    const bookingIds = rows.filter((r) => r.entity_type === 'booking' && r.entity_id).map((r) => r.entity_id);
    const staff = new Map((await this.pool.query('SELECT id, full_name FROM identity.staff_users WHERE id = ANY($1::uuid[])', [staffIds])).rows.map((r) => [r.id, r.full_name]));
    const gps = new Map((await this.pool.query('SELECT id, full_name, gp_id FROM partner.growth_partners WHERE id = ANY($1::uuid[])', [gpIds])).rows.map((r) => [r.id, r]));
    const refs = new Map((await this.pool.query('SELECT id, reference_id FROM booking.bookings WHERE id = ANY($1::uuid[])', [bookingIds])).rows.map((r) => [r.id, r.reference_id]));
    return rows.map((r) => ({
      id: String(r.id), occurredAt: r.occurred_at.toISOString(), category: r.category, action: r.action,
      actor: r.actor_type === 'STAFF' ? { type: 'STAFF', name: staff.get(r.actor_id) ?? null, role: r.actor_role }
        : r.actor_type === 'GROWTH_PARTNER' ? { type: 'GROWTH_PARTNER', name: gps.get(r.actor_id)?.full_name ?? null, gpId: gps.get(r.actor_id)?.gp_id ?? null }
        : { type: r.actor_type },
      entity: { type: r.entity_type, id: r.entity_id, referenceId: r.entity_type === 'booking' ? refs.get(r.entity_id) ?? null : null },
      ip: r.ip ?? null,
    }));
  }
}

export { addDays };
