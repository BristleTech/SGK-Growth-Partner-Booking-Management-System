import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { inTx } from '../prm/prm-gpl.service';
import { IrmSettings, irmSettings } from './irm-book';

/** Setting key → [field, min, max] for the whole-number settings. */
const NUMBERS: Record<string, [keyof IrmSettings, number, number]> = {
  irm_return_grace_days: ['graceDays', 0, 90],
  irm_due_soon_days: ['dueSoonDays', 1, 120],
  irm_at_risk_days: ['atRiskDays', 1, 365],
  irm_bank_hold_days: ['bankHoldDays', 0, 60],
  irm_default_tds_percent: ['tdsPercent', 0, 40],
  irm_proof_max_accuracy_m: ['proofMaxAccuracyM', 5, 200],
  irm_proof_max_age_hours: ['proofMaxAgeHours', 1, 168],
  irm_proof_clock_gap_minutes: ['proofClockGapMinutes', 1, 120],
  irm_proof_max_video_seconds: ['proofMaxVideoSeconds', 10, 300],
  irm_proof_max_photos: ['proofMaxPhotos', 1, 30],
  irm_proof_max_videos: ['proofMaxVideos', 1, 10],
  irm_stage_remind_before_due_days: ['stageRemindBeforeDueDays', 1, 30],
  irm_stage_remind_before_end_days: ['stageRemindBeforeEndDays', 1, 30],
  irm_overdue_repeat_days: ['overdueRepeatDays', 1, 30],
  irm_return_remind_before_due_days: ['returnRemindBeforeDueDays', 1, 30],
  irm_chunk_keep_hours: ['chunkKeepHours', 12, 168],
  irm_default_site_radius_m: ['siteRadiusM', 50, 5000],
};

/** IRM settings page (irm.settings, Admin only). */
@Injectable()
export class IrmSettingsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  view() {
    return irmSettings(this.pool);
  }

  async save(actor: StaffContext, body: Record<string, unknown>, meta: RequestMeta) {
    const fields: Record<string, string> = {};
    const updates: Array<[string, unknown]> = [];
    for (const [key, [field, min, max]] of Object.entries(NUMBERS)) {
      if (body[field] === undefined) continue;
      const v = Number(body[field]);
      if (!Number.isFinite(v) || v < min || v > max || (field !== 'tdsPercent' && !Number.isInteger(v))) fields[field] = `Enter ${min} to ${max}`;
      else updates.push([key, v]);
    }
    if (body.deskPhone !== undefined) {
      const v = String(body.deskPhone ?? '').trim();
      if (v && !/^[0-9+ ()-]{6,20}$/.test(v)) fields.deskPhone = 'Enter a phone number';
      else updates.push(['irm_desk_phone', v]);
    }
    if (body.deskHours !== undefined) updates.push(['irm_desk_hours', String(body.deskHours ?? '').trim().slice(0, 80)]);
    if (body.materialList !== undefined) {
      const list = Array.isArray(body.materialList) ? [...new Set(body.materialList.map((x) => String(x ?? '').trim()).filter(Boolean))] : null;
      if (!list || !list.length || list.length > 80 || list.some((x) => x.length > 80)) fields.materialList = 'List 1 to 80 materials, one per line (80 characters each at most)';
      else updates.push(['irm_material_list', list]);
    }
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return inTx(this.pool, async (c) => {
      const before = await irmSettings(c);
      for (const [key, v] of updates) await c.query('UPDATE platform.system_settings SET value = $2, updated_by = $3, updated_at = now() WHERE key = $1', [key, JSON.stringify(v), actor.staffId]);
      const after = await irmSettings(c);
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: 'IRM_SETTINGS_CHANGED', entityType: 'system_settings', entityId: null,
        before, after, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, c);
      return after;
    });
  }
}
