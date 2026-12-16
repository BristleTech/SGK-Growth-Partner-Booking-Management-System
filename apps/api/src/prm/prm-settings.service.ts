import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';

export const SUGGESTION_LISTS = ['PROJECT_STAGE', 'DEAL_TYPE'] as const;
export const DEAL_TYPES = ['GPL', 'GPI'] as const;

export interface SuggestionOption { id: string; listKey: string; label: string; sortOrder: number; isActive: boolean }
export interface Office { id: string; name: string; address: string; isActive: boolean }
export interface CommissionSlab { id: string; dealType: string; minValueRupees: number; maxValueRupees: number | null; percent: number; isActive: boolean }
export interface PrmSettings { options: SuggestionOption[]; offices: Office[]; slabs: CommissionSlab[]; tdsPercent: number | null }

type Fields = Record<string, string>;
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const wholeRupees = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
const pct = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 100 && Math.round(v * 100) === v * 100 ? v : null);

/**
 * PRM settings (GP PRM Phase 1, migration 0049): the GPL form's suggestion lists, SGK office addresses for appointments,
 * commission slabs per deal type and the TDS rate. Anyone with prm.view can read them; only prm.settings (Admin) changes them.
 * Nothing is deleted: entries are switched off (is_active = false) so past deals keep their meaning.
 */
@Injectable()
export class PrmSettingsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  async read(): Promise<PrmSettings> {
    const [o, f, s, t] = await Promise.all([
      this.pool.query('SELECT id, list_key, label, sort_order, is_active FROM prm.suggestion_options ORDER BY list_key, sort_order, lower(label)'),
      this.pool.query('SELECT id, name, address, is_active FROM prm.offices ORDER BY lower(name)'),
      this.pool.query('SELECT id, deal_type, min_value_rupees, max_value_rupees, percent, is_active FROM prm.commission_slabs ORDER BY deal_type, min_value_rupees'),
      this.pool.query("SELECT value FROM platform.system_settings WHERE key = 'prm_tds_percent'"),
    ]);
    return {
      options: o.rows.map((r) => ({ id: r.id, listKey: r.list_key, label: r.label, sortOrder: r.sort_order, isActive: r.is_active })),
      offices: f.rows.map((r) => ({ id: r.id, name: r.name, address: r.address, isActive: r.is_active })),
      slabs: s.rows.map((r) => ({ id: r.id, dealType: r.deal_type, minValueRupees: Number(r.min_value_rupees), maxValueRupees: r.max_value_rupees === null ? null : Number(r.max_value_rupees), percent: Number(r.percent), isActive: r.is_active })),
      tdsPercent: typeof t.rows[0]?.value === 'number' ? t.rows[0].value : null,
    };
  }

  private fail(fields: Fields): never {
    throw new ApiError('VALIDATION_FAILED', { fields });
  }

  private async record(actor: StaffContext, meta: RequestMeta, action: string, entityType: string, entityId: string | null, before: unknown, after: unknown): Promise<void> {
    await this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType, entityId,
      before, after, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    });
  }

  private isUniqueViolation(e: unknown): boolean {
    return (e as { code?: string })?.code === '23505';
  }

  // Suggestion lists -----------------------------------------------------------------------------------------------
  async addOption(input: Record<string, unknown>, actor: StaffContext, meta: RequestMeta): Promise<SuggestionOption> {
    const fields: Fields = {};
    const listKey = input.listKey as string;
    const label = text(input.label);
    if (!SUGGESTION_LISTS.includes(listKey as never)) fields.listKey = `Must be one of ${SUGGESTION_LISTS.join(', ')}`;
    if (!label || label.length > 80) fields.label = 'Enter 1–80 characters';
    if (Object.keys(fields).length) this.fail(fields);
    try {
      const { rows } = await this.pool.query(
        `INSERT INTO prm.suggestion_options (list_key, label, sort_order, created_by)
         VALUES ($1, $2, (SELECT COALESCE(max(sort_order), 0) + 1 FROM prm.suggestion_options WHERE list_key = $1), $3)
         RETURNING id, list_key, label, sort_order, is_active`,
        [listKey, label, actor.staffId],
      );
      const r = rows[0];
      const out = { id: r.id, listKey: r.list_key, label: r.label, sortOrder: r.sort_order, isActive: r.is_active };
      await this.record(actor, meta, 'PRM_SUGGESTION_ADDED', 'prm_suggestion_option', r.id, null, out);
      return out;
    } catch (e) {
      if (this.isUniqueViolation(e)) this.fail({ label: 'This option is already in the list' });
      throw e;
    }
  }

  async updateOption(id: string, input: Record<string, unknown>, actor: StaffContext, meta: RequestMeta): Promise<SuggestionOption> {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const cur = (await this.pool.query('SELECT id, list_key, label, sort_order, is_active FROM prm.suggestion_options WHERE id = $1', [id])).rows[0];
    if (!cur) throw new ApiError('NOT_FOUND');
    const before = { id: cur.id, listKey: cur.list_key, label: cur.label, sortOrder: cur.sort_order, isActive: cur.is_active };
    const next = { ...before };
    const fields: Fields = {};
    if (input.label !== undefined) {
      const label = text(input.label);
      if (!label || label.length > 80) fields.label = 'Enter 1–80 characters';
      else next.label = label;
    }
    if (input.isActive !== undefined) {
      if (typeof input.isActive !== 'boolean') fields.isActive = 'Must be true or false';
      else next.isActive = input.isActive;
    }
    if (input.sortOrder !== undefined) {
      if (typeof input.sortOrder !== 'number' || !Number.isInteger(input.sortOrder)) fields.sortOrder = 'Must be a whole number';
      else next.sortOrder = input.sortOrder;
    }
    if (Object.keys(fields).length) this.fail(fields);
    try {
      await this.pool.query('UPDATE prm.suggestion_options SET label = $2, is_active = $3, sort_order = $4, updated_at = now() WHERE id = $1', [id, next.label, next.isActive, next.sortOrder]);
    } catch (e) {
      if (this.isUniqueViolation(e)) this.fail({ label: 'This option is already in the list' });
      throw e;
    }
    await this.record(actor, meta, 'PRM_SUGGESTION_UPDATED', 'prm_suggestion_option', id, before, next);
    return next;
  }

  // Offices ----------------------------------------------------------------------------------------------------------
  async addOffice(input: Record<string, unknown>, actor: StaffContext, meta: RequestMeta): Promise<Office> {
    const fields: Fields = {};
    const name = text(input.name);
    const address = text(input.address);
    if (!name || name.length > 80) fields.name = 'Enter 1–80 characters';
    if (address.length < 10 || address.length > 300) fields.address = 'Enter the full address (10–300 characters)';
    if (Object.keys(fields).length) this.fail(fields);
    try {
      const { rows } = await this.pool.query(
        'INSERT INTO prm.offices (name, address, created_by) VALUES ($1, $2, $3) RETURNING id, name, address, is_active',
        [name, address, actor.staffId],
      );
      const out = { id: rows[0].id, name, address, isActive: rows[0].is_active };
      await this.record(actor, meta, 'PRM_OFFICE_ADDED', 'prm_office', out.id, null, out);
      return out;
    } catch (e) {
      if (this.isUniqueViolation(e)) this.fail({ name: 'An office with this name already exists' });
      throw e;
    }
  }

  async updateOffice(id: string, input: Record<string, unknown>, actor: StaffContext, meta: RequestMeta): Promise<Office> {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const cur = (await this.pool.query('SELECT id, name, address, is_active FROM prm.offices WHERE id = $1', [id])).rows[0];
    if (!cur) throw new ApiError('NOT_FOUND');
    const before: Office = { id, name: cur.name, address: cur.address, isActive: cur.is_active };
    const next = { ...before };
    const fields: Fields = {};
    if (input.name !== undefined) {
      const v = text(input.name);
      if (!v || v.length > 80) fields.name = 'Enter 1–80 characters';
      else next.name = v;
    }
    if (input.address !== undefined) {
      const v = text(input.address);
      if (v.length < 10 || v.length > 300) fields.address = 'Enter the full address (10–300 characters)';
      else next.address = v;
    }
    if (input.isActive !== undefined) {
      if (typeof input.isActive !== 'boolean') fields.isActive = 'Must be true or false';
      else next.isActive = input.isActive;
    }
    if (Object.keys(fields).length) this.fail(fields);
    try {
      await this.pool.query('UPDATE prm.offices SET name = $2, address = $3, is_active = $4, updated_at = now() WHERE id = $1', [id, next.name, next.address, next.isActive]);
    } catch (e) {
      if (this.isUniqueViolation(e)) this.fail({ name: 'An office with this name already exists' });
      throw e;
    }
    await this.record(actor, meta, 'PRM_OFFICE_UPDATED', 'prm_office', id, before, next);
    return next;
  }

  // Commission slabs -------------------------------------------------------------------------------------------------
  /** Active slabs of one deal type must not overlap: every deal value maps to at most one percentage. */
  private async overlapping(dealType: string, min: number, max: number | null, exceptId: string | null): Promise<CommissionSlab | null> {
    const { rows } = await this.pool.query(
      `SELECT id, deal_type, min_value_rupees, max_value_rupees, percent, is_active FROM prm.commission_slabs
        WHERE deal_type = $1 AND is_active AND id IS DISTINCT FROM $4
          AND int8range(min_value_rupees, max_value_rupees) && int8range($2::bigint, $3::bigint) LIMIT 1`,
      [dealType, min, max, exceptId],
    );
    const r = rows[0];
    return r ? { id: r.id, dealType: r.deal_type, minValueRupees: Number(r.min_value_rupees), maxValueRupees: r.max_value_rupees === null ? null : Number(r.max_value_rupees), percent: Number(r.percent), isActive: true } : null;
  }

  private slabFields(dealType: unknown, min: unknown, max: unknown, percent: unknown): { fields: Fields; v: { dealType: string; min: number; max: number | null; percent: number } } {
    const fields: Fields = {};
    if (!DEAL_TYPES.includes(dealType as never)) fields.dealType = 'Must be GPL or GPI';
    const mn = wholeRupees(min);
    if (mn === null) fields.minValueRupees = 'Enter an amount in whole rupees (0 or more)';
    const mx = max === null || max === undefined ? null : wholeRupees(max);
    if (max !== null && max !== undefined && mx === null) fields.maxValueRupees = 'Enter an amount in whole rupees, or leave empty for no upper limit';
    else if (mn !== null && mx !== null && mx <= mn) fields.maxValueRupees = 'Must be more than the "from" amount';
    const p = pct(percent);
    if (p === null) fields.percent = 'Enter a percentage above 0 and up to 100 (at most 2 decimals)';
    return { fields, v: { dealType: dealType as string, min: mn ?? 0, max: mx, percent: p ?? 0 } };
  }

  private clash(s: CommissionSlab): never {
    const upto = s.maxValueRupees === null ? 'and above' : `to ₹${s.maxValueRupees.toLocaleString('en-IN')}`;
    this.fail({ minValueRupees: `Overlaps the ${s.dealType} slab ₹${s.minValueRupees.toLocaleString('en-IN')} ${upto} (${s.percent}%)` });
  }

  async addSlab(input: Record<string, unknown>, actor: StaffContext, meta: RequestMeta): Promise<CommissionSlab> {
    const { fields, v } = this.slabFields(input.dealType, input.minValueRupees, input.maxValueRupees, input.percent);
    if (Object.keys(fields).length) this.fail(fields);
    const other = await this.overlapping(v.dealType, v.min, v.max, null);
    if (other) this.clash(other);
    const { rows } = await this.pool.query(
      `INSERT INTO prm.commission_slabs (deal_type, min_value_rupees, max_value_rupees, percent, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [v.dealType, v.min, v.max, v.percent, actor.staffId],
    );
    const out: CommissionSlab = { id: rows[0].id, dealType: v.dealType, minValueRupees: v.min, maxValueRupees: v.max, percent: v.percent, isActive: true };
    await this.record(actor, meta, 'PRM_COMMISSION_SLAB_ADDED', 'prm_commission_slab', out.id, null, out);
    return out;
  }

  /** A slab's numbers are never edited (past commissions refer to it): switch it off and add a new one instead. */
  async updateSlab(id: string, input: Record<string, unknown>, actor: StaffContext, meta: RequestMeta): Promise<CommissionSlab> {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const r = (await this.pool.query('SELECT id, deal_type, min_value_rupees, max_value_rupees, percent, is_active FROM prm.commission_slabs WHERE id = $1', [id])).rows[0];
    if (!r) throw new ApiError('NOT_FOUND');
    const before: CommissionSlab = { id, dealType: r.deal_type, minValueRupees: Number(r.min_value_rupees), maxValueRupees: r.max_value_rupees === null ? null : Number(r.max_value_rupees), percent: Number(r.percent), isActive: r.is_active };
    const extra = Object.keys(input).filter((k) => k !== 'isActive');
    if (extra.length || typeof input.isActive !== 'boolean') this.fail({ isActive: 'Only switching a slab on or off is allowed; add a new slab to change its numbers' });
    const next = { ...before, isActive: input.isActive as boolean };
    if (next.isActive && !before.isActive) {
      const other = await this.overlapping(before.dealType, before.minValueRupees, before.maxValueRupees, id);
      if (other) this.clash(other);
    }
    await this.pool.query('UPDATE prm.commission_slabs SET is_active = $2, updated_at = now() WHERE id = $1', [id, next.isActive]);
    await this.record(actor, meta, 'PRM_COMMISSION_SLAB_UPDATED', 'prm_commission_slab', id, before, next);
    return next;
  }

  // TDS --------------------------------------------------------------------------------------------------------------
  async setTds(input: Record<string, unknown>, actor: StaffContext, meta: RequestMeta): Promise<{ tdsPercent: number | null }> {
    const v = input.tdsPercent;
    if (!(v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 50 && Math.round(v * 100) === v * 100))) {
      this.fail({ tdsPercent: 'Enter a percentage from 0 to 50 (at most 2 decimals)' });
    }
    const before = (await this.read()).tdsPercent;
    await this.pool.query(
      "UPDATE platform.system_settings SET value = $1::jsonb, updated_by = $2, updated_at = now() WHERE key = 'prm_tds_percent'",
      [JSON.stringify(v), actor.staffId],
    );
    await this.record(actor, meta, 'PRM_TDS_RATE_CHANGED', 'system_setting', null, { tdsPercent: before }, { tdsPercent: v });
    return { tdsPercent: v as number | null };
  }
}
