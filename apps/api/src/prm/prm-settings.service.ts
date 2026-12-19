import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';

export const SUGGESTION_LISTS = ['PROJECT_STAGE', 'DEAL_TYPE'] as const;
export type SuggestionList = (typeof SUGGESTION_LISTS)[number];

export interface Suggestion { id: string; listKey: SuggestionList; label: string; sortOrder: number; isActive: boolean }
export interface Office { id: string; name: string; address: string; contactPhone: string | null; mapUrl: string | null; isActive: boolean }
export interface Slab { dealType: 'GPL' | 'GPI'; minAmount: number; maxAmount: number | null; ratePercent: number }

export interface PrmSettingsView {
  suggestions: Suggestion[];
  offices: Office[];
  slabs: Slab[];
  tdsPercent: number;
  landDocMaxBytes: number;
  landDocMaxFiles: number;
  kycMaxBytes: number;
  goAheadReminderDays: number[];
  goAheadWithdrawDay: number;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * PRM settings (Admin, permission prm.settings): the GPL form's suggestion lists (decision 6), SGK office addresses for
 * the office-visit banner, commission slabs per deal type (decision 7) and the TDS rate. Every change is audited.
 */
@Injectable()
export class PrmSettingsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  async view(): Promise<PrmSettingsView> {
    const [sug, off, slabs, settings] = await Promise.all([
      this.pool.query(`SELECT id, list_key, label, sort_order, is_active FROM prm.suggestion_options ORDER BY list_key, sort_order, lower(label)`),
      this.pool.query(`SELECT id, name, address, contact_phone, map_url, is_active FROM prm.offices ORDER BY is_active DESC, lower(name)`),
      this.slabs(),
      this.pool.query<{ key: string; value: unknown }>(`SELECT key, value FROM platform.system_settings WHERE key LIKE 'prm\\_%'`),
    ]);
    const v = Object.fromEntries(settings.rows.map((r) => [r.key, r.value])) as Record<string, unknown>;
    return {
      suggestions: sug.rows.map((r) => ({ id: r.id, listKey: r.list_key, label: r.label, sortOrder: r.sort_order, isActive: r.is_active })),
      offices: off.rows.map((r) => ({ id: r.id, name: r.name, address: r.address, contactPhone: r.contact_phone, mapUrl: r.map_url, isActive: r.is_active })),
      slabs,
      tdsPercent: Number(v.prm_tds_percent),
      landDocMaxBytes: Number(v.prm_land_doc_max_bytes),
      landDocMaxFiles: Number(v.prm_land_doc_max_files),
      kycMaxBytes: Number(v.prm_kyc_max_bytes),
      goAheadReminderDays: (v.prm_go_ahead_reminder_days as number[]) ?? [],
      goAheadWithdrawDay: Number(v.prm_go_ahead_withdraw_day),
    };
  }

  async slabs(): Promise<Slab[]> {
    const { rows } = await this.pool.query(
      `SELECT deal_type, min_amount, max_amount, rate_percent FROM prm.commission_slabs ORDER BY deal_type DESC, min_amount`,
    );
    return rows.map((r) => ({ dealType: r.deal_type, minAmount: Number(r.min_amount), maxAmount: r.max_amount === null ? null : Number(r.max_amount), ratePercent: Number(r.rate_percent) }));
  }

  // ---------- suggestion lists ----------
  async addSuggestion(input: Record<string, unknown>, actor: StaffContext, meta: RequestMeta): Promise<Suggestion> {
    const listKey = input.listKey as SuggestionList;
    const label = text(input.label);
    const fields: Record<string, string> = {};
    if (!SUGGESTION_LISTS.includes(listKey)) fields.listKey = 'Must be PROJECT_STAGE or DEAL_TYPE';
    if (!label || label.length > 80) fields.label = 'Enter a name of up to 80 characters';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const dup = await client.query('SELECT 1 FROM prm.suggestion_options WHERE list_key = $1 AND lower(label) = lower($2)', [listKey, label]);
      if (dup.rows[0]) throw new ApiError('VALIDATION_FAILED', { fields: { label: 'This is already in the list' } });
      const { rows } = await client.query(
        `INSERT INTO prm.suggestion_options (list_key, label, sort_order)
         VALUES ($1::text, $2, (SELECT COALESCE(max(sort_order), 0) + 1 FROM prm.suggestion_options WHERE list_key = $1::text))
         RETURNING id, list_key, label, sort_order, is_active`,
        [listKey, label],
      );
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'PRM_SUGGESTION_ADDED',
        entityType: 'prm_suggestion', entityId: rows[0].id, after: { listKey, label }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
      const r = rows[0];
      return { id: r.id, listKey: r.list_key, label: r.label, sortOrder: r.sort_order, isActive: r.is_active };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async updateSuggestion(id: string, input: Record<string, unknown>, actor: StaffContext, meta: RequestMeta): Promise<{ ok: true }> {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const before = (await this.pool.query('SELECT list_key, label, is_active FROM prm.suggestion_options WHERE id = $1', [id])).rows[0];
    if (!before) throw new ApiError('NOT_FOUND');
    const next = { label: before.label as string, isActive: before.is_active as boolean };
    const fields: Record<string, string> = {};
    if (input.label !== undefined) {
      const l = text(input.label);
      if (!l || l.length > 80) fields.label = 'Enter a name of up to 80 characters';
      else next.label = l;
    }
    if (input.isActive !== undefined) {
      if (typeof input.isActive !== 'boolean') fields.isActive = 'Must be true or false';
      else next.isActive = input.isActive;
    }
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    const dup = await this.pool.query('SELECT 1 FROM prm.suggestion_options WHERE list_key = $1 AND lower(label) = lower($2) AND id <> $3', [before.list_key, next.label, id]);
    if (dup.rows[0]) throw new ApiError('VALIDATION_FAILED', { fields: { label: 'This is already in the list' } });
    await this.changeWithAudit(
      'UPDATE prm.suggestion_options SET label = $2, is_active = $3, updated_at = now() WHERE id = $1', [id, next.label, next.isActive],
      { action: 'PRM_SUGGESTION_CHANGED', entityType: 'prm_suggestion', entityId: id, before: { label: before.label, isActive: before.is_active }, after: next }, actor, meta,
    );
    return { ok: true };
  }

  // ---------- offices ----------
  private officeInput(input: Record<string, unknown>, partial: Office | null): Omit<Office, 'id'> {
    const fields: Record<string, string> = {};
    const out = {
      name: partial?.name ?? '', address: partial?.address ?? '', contactPhone: partial?.contactPhone ?? null,
      mapUrl: partial?.mapUrl ?? null, isActive: partial?.isActive ?? true,
    };
    if (input.name !== undefined || !partial) {
      const n = text(input.name);
      if (!n || n.length > 120) fields.name = 'Enter the office name (up to 120 characters)';
      else out.name = n;
    }
    if (input.address !== undefined || !partial) {
      const a = text(input.address);
      if (!a || a.length > 400) fields.address = 'Enter the full address (up to 400 characters)';
      else out.address = a;
    }
    if (input.contactPhone !== undefined) {
      const p = text(input.contactPhone);
      if (p && !/^[+0-9 ()-]{6,20}$/.test(p)) fields.contactPhone = 'Enter a phone number';
      else out.contactPhone = p || null;
    }
    if (input.mapUrl !== undefined) {
      const u = text(input.mapUrl);
      if (u && (!/^https:\/\/\S+$/.test(u) || u.length > 500)) fields.mapUrl = 'Paste a map link starting with https://';
      else out.mapUrl = u || null;
    }
    if (input.isActive !== undefined) {
      if (typeof input.isActive !== 'boolean') fields.isActive = 'Must be true or false';
      else out.isActive = input.isActive;
    }
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return out;
  }

  async addOffice(input: Record<string, unknown>, actor: StaffContext, meta: RequestMeta): Promise<Office> {
    const o = this.officeInput(input, null);
    const dup = await this.pool.query('SELECT 1 FROM prm.offices WHERE lower(name) = lower($1)', [o.name]);
    if (dup.rows[0]) throw new ApiError('VALIDATION_FAILED', { fields: { name: 'An office with this name already exists' } });
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO prm.offices (name, address, contact_phone, map_url, is_active) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [o.name, o.address, o.contactPhone, o.mapUrl, o.isActive],
      );
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'PRM_OFFICE_ADDED',
        entityType: 'prm_office', entityId: rows[0].id, after: o, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
      return { id: rows[0].id, ...o };
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }

  async updateOffice(id: string, input: Record<string, unknown>, actor: StaffContext, meta: RequestMeta): Promise<Office> {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const r = (await this.pool.query('SELECT id, name, address, contact_phone, map_url, is_active FROM prm.offices WHERE id = $1', [id])).rows[0];
    if (!r) throw new ApiError('NOT_FOUND');
    const before: Office = { id: r.id, name: r.name, address: r.address, contactPhone: r.contact_phone, mapUrl: r.map_url, isActive: r.is_active };
    const o = this.officeInput(input, before);
    const dup = await this.pool.query('SELECT 1 FROM prm.offices WHERE lower(name) = lower($1) AND id <> $2', [o.name, id]);
    if (dup.rows[0]) throw new ApiError('VALIDATION_FAILED', { fields: { name: 'An office with this name already exists' } });
    await this.changeWithAudit(
      'UPDATE prm.offices SET name = $2, address = $3, contact_phone = $4, map_url = $5, is_active = $6, updated_at = now() WHERE id = $1',
      [id, o.name, o.address, o.contactPhone, o.mapUrl, o.isActive],
      { action: 'PRM_OFFICE_CHANGED', entityType: 'prm_office', entityId: id, before, after: o }, actor, meta,
    );
    return { id, ...o };
  }

  // ---------- commission slabs and TDS ----------
  /**
   * Saves the whole slab set of both deal types plus the TDS rate. Per deal type the slabs must start at 0, follow on
   * without gaps or overlaps, and the last one has no upper limit. Deals already closed keep the commission they got.
   */
  async saveCommission(input: Record<string, unknown>, actor: StaffContext, meta: RequestMeta): Promise<PrmSettingsView> {
    const fields: Record<string, string> = {};
    const tds = Number(input.tdsPercent);
    if (typeof input.tdsPercent !== 'number' || !Number.isFinite(tds) || tds < 0 || tds > 50) fields.tdsPercent = 'Enter a TDS rate between 0 and 50';
    const raw = Array.isArray(input.slabs) ? input.slabs : null;
    const slabs: Slab[] = [];
    if (!raw) fields.slabs = 'Add the commission slabs';
    else {
      for (const [i, s] of raw.entries()) {
        const o = (s ?? {}) as Record<string, unknown>;
        const dealType = o.dealType;
        const min = Number(o.minAmount);
        const max = o.maxAmount === null || o.maxAmount === undefined || o.maxAmount === '' ? null : Number(o.maxAmount);
        const rate = Number(o.ratePercent);
        if ((dealType !== 'GPL' && dealType !== 'GPI') || !Number.isFinite(min) || min < 0 || (max !== null && (!Number.isFinite(max) || max <= min))
          || !Number.isFinite(rate) || rate <= 0 || rate > 100 || Math.round(rate * 100) !== rate * 100) {
          fields[`slabs.${i}`] = 'Each slab needs a type, a "from" amount, an "up to" amount above it (or none for the last) and a rate above 0';
          continue;
        }
        slabs.push({ dealType, minAmount: min, maxAmount: max, ratePercent: rate });
      }
      for (const t of ['GPL', 'GPI'] as const) {
        const list = slabs.filter((s) => s.dealType === t).sort((a, b) => a.minAmount - b.minAmount);
        const ok = list.length > 0 && list[0].minAmount === 0 && list[list.length - 1].maxAmount === null
          && list.every((s, i) => i === list.length - 1 || s.maxAmount === list[i + 1].minAmount);
        if (!ok) fields[`slabs${t}`] = `${t} slabs must start at ₹0, follow on without gaps, and the last one has no upper limit`;
      }
    }
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });

    const before = { slabs: await this.slabs(), tdsPercent: (await this.view()).tdsPercent };
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM prm.commission_slabs');
      for (const s of slabs) {
        await client.query(
          'INSERT INTO prm.commission_slabs (deal_type, min_amount, max_amount, rate_percent) VALUES ($1, $2, $3, $4)',
          [s.dealType, s.minAmount, s.maxAmount, s.ratePercent],
        );
      }
      await client.query(`UPDATE platform.system_settings SET value = $1::jsonb, updated_at = now() WHERE key = 'prm_tds_percent'`, [JSON.stringify(tds)]);
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'PRM_COMMISSION_SETTINGS_CHANGED',
        entityType: 'prm_settings', before, after: { slabs, tdsPercent: tds }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return this.view();
  }

  private async changeWithAudit(
    sql: string, params: unknown[], ev: { action: string; entityType: string; entityId: string; before: unknown; after: unknown },
    actor: StaffContext, meta: RequestMeta,
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql, params);
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, ...ev,
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
}
