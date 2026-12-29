import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { IrmNotice } from '../notifications/notification.service';
import { inTx } from '../prm/prm-gpl.service';
import { loadBooks } from './irm-book';
import { loadPipeline, neededAtPercent, reached, remindAtPercent } from './irm-pipeline';
import { assertProjectScope, isPm } from './irm-pipeline.service';
import { round2, todayIst, ymd } from './irm-status';

type Db = Pool | PoolClient;
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/** Spreads the pipeline phases over the payment phases in order, as evenly as they go. */
export function suggestStage(index: number, phases: number, stages: number): number {
  return phases ? Math.min(stages, Math.floor((index * stages) / phases) + 1) : 1;
}

/**
 * Work linked to payments (24 Dec 2026): Admin groups the project's phases into development phases, one per payment
 * phase, each with a target date. Work then reminds investors of the next payment (see IrmJobsService.workPayments) and
 * warns Admin about unpaid phases and late work. It never stops the work.
 */
@Injectable()
export class IrmLinkService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  private async stagesOf(db: Db, projectId: string) {
    const rows = (await db.query('SELECT stage_no, percent, due_date, end_date FROM prm.project_stages WHERE project_id = $1 ORDER BY stage_no', [projectId])).rows;
    return rows.map((r) => ({ stageNo: Number(r.stage_no), percent: Number(r.percent), dueDate: ymd(r.due_date), endDate: ymd(r.end_date) }));
  }

  /** Development and payment phases side by side. A Project Manager sees the work and target dates, no money. */
  async view(actor: StaffContext, projectId: string) {
    await assertProjectScope(this.pool, actor, projectId);
    if (!(await this.pool.query('SELECT 1 FROM irm.project_settings WHERE project_id = $1', [projectId])).rowCount) throw new ApiError('NOT_FOUND');
    const today = todayIst();
    const [pl, stages, dealIds, settings] = await Promise.all([
      loadPipeline(this.pool, projectId, today),
      this.stagesOf(this.pool, projectId),
      this.pool.query('SELECT deal_id FROM prm.gpi_details WHERE project_id = $1', [projectId]),
      this.pool.query(`SELECT value FROM platform.system_settings WHERE key = 'irm_work_late_alert_days'`),
    ]);
    const books = isPm(actor) || !dealIds.rowCount ? [] : (await loadBooks(this.pool, { dealIds: dealIds.rows.map((r) => r.deal_id) }, today)).filter((b) => b.holdingStatus === 'ACTIVE');
    const lateDays = Number(settings.rows[0]?.value ?? 30);
    const dev = pl.development;
    const percents = (dev ?? stages).map((s) => s.percent);
    const rows = (dev ?? stages).map(({ stageNo, percent }) => {
      const d = dev?.find((x) => x.stageNo === stageNo) ?? null;
      const s = stages.find((x) => x.stageNo === stageNo) ?? null;
      const mine = books.flatMap((b) => b.stages.filter((x) => x.stageNo === stageNo && x.part > 0));
      const unpaid = mine.filter((x) => x.status !== 'PAID');
      const remindAt = remindAtPercent(percents, stageNo);
      const neededAt = neededAtPercent(percents, stageNo);
      const dues = [...new Set(unpaid.map((x) => x.dueDate))].sort();
      const daysTo = dues.length ? Math.round((Date.parse(dues[0]) - Date.parse(today)) / 86_400_000) : null;
      const unpaidWarning = !!dev && unpaid.length > 0 && pl.exactProgress > 0 && reached(pl.exactProgress, neededAt);
      const lateWarning = !!dev && remindAt !== null && !reached(pl.exactProgress, remindAt) && daysTo !== null && daysTo >= 0 && daysTo <= lateDays;
      return {
        stageNo, percent, targetDate: d?.targetDate ?? null, progress: d?.progress ?? 0, phaseIds: d?.phases.map((p) => p.id) ?? [],
        remindAt, neededAt,
        payment: isPm(actor) ? null : {
          dueDate: dues[0] ?? s?.dueDate ?? null, lastDueDate: dues[dues.length - 1] ?? s?.dueDate ?? null,
          endDate: unpaid.map((x) => x.endDate).sort()[0] ?? s?.endDate ?? null,
          investors: mine.length, paidInvestors: mine.length - unpaid.length, unpaid: round2(unpaid.reduce((a, x) => a + x.balance, 0)),
          // The payment is needed when the work of its phase starts: the target date of the phase before it.
          suggestedDue: stageNo >= 3 ? dev?.find((x) => x.stageNo === stageNo - 1)?.targetDate ?? null : null,
          warning: unpaidWarning ? 'UNPAID' : lateWarning ? 'LATE' : null,
        },
      };
    });
    const changed = !!dev && (dev.length !== stages.length || dev.some((d) => stages.find((s) => s.stageNo === d.stageNo)?.percent !== d.percent) || dev.some((d) => !d.phases.length));
    return {
      linked: !!dev, needsReview: changed, progress: pl.progress, stages: rows,
      suggestion: {
        stages: stages.map((s, i) => ({ stageNo: s.stageNo, percent: s.percent, targetDate: dev?.find((d) => d.stageNo === s.stageNo)?.targetDate ?? (i >= 1 ? stages[i + 1]?.dueDate ?? null : null) })),
        phases: pl.phases.map((p, i) => ({ id: p.id, name: p.name, stageNo: p.stageNo && p.stageNo <= stages.length ? p.stageNo : suggestStage(i, pl.phases.length, stages.length) })),
      },
    };
  }

  /** Links the work to the payment phases, changes the grouping or target dates, or (unlink) goes back to dates only. */
  async save(actor: StaffContext, projectId: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(projectId)) throw new ApiError('NOT_FOUND');
    return inTx(this.pool, async (c) => {
      const set = (await c.query('SELECT s.project_id, p.name FROM irm.project_settings s JOIN prm.projects p ON p.id = s.project_id WHERE s.project_id = $1 FOR UPDATE OF s', [projectId])).rows[0];
      if (!set) throw new ApiError('NOT_FOUND');
      const before = (await c.query('SELECT stage_no, target_date::text AS target_date FROM irm.development_phases WHERE project_id = $1 ORDER BY stage_no', [projectId])).rows;
      if (body.unlink === true) {
        await c.query('DELETE FROM irm.development_phases WHERE project_id = $1', [projectId]);
        await c.query('UPDATE irm.phases SET stage_no = NULL WHERE project_id = $1', [projectId]);
        await this.record(actor, meta, 'IRM_WORK_PAYMENT_UNLINKED', projectId, { before: { stages: before } }, c);
        return { linked: false };
      }
      const stages = await this.stagesOf(c, projectId);
      const phases = (await c.query('SELECT id, name FROM irm.phases WHERE project_id = $1 ORDER BY sort_order, created_at', [projectId])).rows as Array<{ id: string; name: string }>;
      const fields: Record<string, string> = {};
      const targets = (body.targets && typeof body.targets === 'object' ? body.targets : {}) as Record<string, unknown>;
      const groups = (body.phases && typeof body.phases === 'object' ? body.phases : {}) as Record<string, unknown>;
      if (!stages.length) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'Set the payment phases in Projects (PRM) first.');
      let last = '';
      for (const s of stages) {
        const t = targets[s.stageNo];
        if (!isDay(t)) fields[`targets.${s.stageNo}`] = 'Choose the target date';
        else if (t < last) fields[`targets.${s.stageNo}`] = 'The target dates must be in order';
        else last = t;
      }
      let prev = 1;
      for (const p of phases) {
        const n = Number(groups[p.id]);
        if (!stages.some((s) => s.stageNo === n)) fields[`phases.${p.id}`] = 'Choose the development phase';
        else if (n < prev) fields[`phases.${p.id}`] = 'Development phases must follow the order of the work';
        else prev = n;
      }
      const empty = stages.filter((s) => !phases.some((p) => Number(groups[p.id]) === s.stageNo));
      if (empty.length && !Object.keys(fields).some((k) => k.startsWith('phases.'))) fields.phases = `Development phase ${empty.map((s) => s.stageNo).join(', ')} has no work in it. Put at least one step in each.`;
      if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
      await c.query('DELETE FROM irm.development_phases WHERE project_id = $1', [projectId]);
      for (const s of stages) {
        await c.query('INSERT INTO irm.development_phases (project_id, stage_no, percent, target_date, updated_by) VALUES ($1, $2, $3, $4, $5)', [projectId, s.stageNo, s.percent, targets[s.stageNo], actor.staffId]);
      }
      for (const p of phases) await c.query('UPDATE irm.phases SET stage_no = $2 WHERE id = $1', [p.id, Number(groups[p.id])]);
      const pms = (await c.query('SELECT staff_user_id FROM irm.project_managers WHERE project_id = $1 AND removed_at IS NULL', [projectId])).rows.map((r) => r.staff_user_id as string);
      const notice: IrmNotice = {
        headline: 'Development target dates set', message: `${set.name}: open the project to see the target date of each development phase.`,
        staffIds: pms, exceptStaffId: actor.staffId, staffHref: `/staff/irm/projects/${projectId}`,
      };
      await this.record(actor, meta, 'IRM_WORK_PAYMENT_LINKED', projectId, {
        before: { stages: before }, after: { targets: Object.fromEntries(stages.map((s) => [s.stageNo, targets[s.stageNo]])), phases: phases.map((p) => ({ name: p.name, stageNo: Number(groups[p.id]) })) },
        ...(pms.length ? { metadata: { irmNotice: notice } } : {}),
      }, c);
      return { linked: true };
    });
  }

  private record(actor: StaffContext, meta: RequestMeta, action: string, projectId: string, extra: Record<string, unknown>, c: PoolClient) {
    return this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType: 'irm_project', entityId: projectId,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }
}
