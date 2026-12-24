import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { IrmNotice } from '../notifications/notification.service';
import { inTx } from '../prm/prm-gpl.service';
import { irmSettings, loadBooks } from './irm-book';
import { IRM_PERMISSION } from './irm-permissions';
import { KIND_LABEL, Pipeline, approvalClears, loadPipeline, loadPipelines } from './irm-pipeline';
import { dayText, round2, todayIst, ymd } from './irm-status';

type Db = Pool | PoolClient;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Field checks shared by the pipeline and approvals screens. */
export class Check {
  readonly fields: Record<string, string> = {};
  text(body: Record<string, unknown>, key: string, label: string, max: number, required = true): string | null {
    const v = typeof body[key] === 'string' ? (body[key] as string).trim() : '';
    if (!v) { if (required) this.fields[key] = `Enter the ${label}`; return null; }
    if (v.length > max) { this.fields[key] = `Use at most ${max} characters`; return null; }
    return v;
  }
  day(body: Record<string, unknown>, key: string, label: string, required = false): string | null {
    const v = body[key];
    if (v === undefined || v === null || v === '') { if (required) this.fields[key] = `Choose the ${label}`; return null; }
    if (typeof v !== 'string' || !DAY_RE.test(v) || Number.isNaN(Date.parse(v))) { this.fields[key] = `Choose a valid ${label}`; return null; }
    return v;
  }
  num(body: Record<string, unknown>, key: string, label: string, min: number, max: number): number | null {
    const v = Number(body[key]);
    if (body[key] === undefined || body[key] === '' || !Number.isFinite(v) || v < min || v > max) { this.fields[key] = `Enter a ${label} from ${min} to ${max}`; return null; }
    return v;
  }
  done(): void {
    if (Object.keys(this.fields).length) throw new ApiError('VALIDATION_FAILED', { fields: this.fields });
  }
}

export const isPm = (a: StaffContext): boolean => a.role === 'PROJECT_MANAGER';

/** A Project Manager sees and posts only to projects they are assigned to (Architecture §7 "PM scope"). */
export async function assertProjectScope(db: Db, actor: StaffContext, projectId: string): Promise<void> {
  if (!UUID_RE.test(projectId)) throw new ApiError('NOT_FOUND');
  if (!isPm(actor)) return;
  const ok = await db.query('SELECT 1 FROM irm.project_managers WHERE project_id = $1 AND staff_user_id = $2 AND removed_at IS NULL', [projectId, actor.staffId]);
  if (!ok.rowCount) throw new ApiError('NOT_FOUND');
}

/** Copies a template's phases and milestones into a project, with the approvals its milestones wait on. */
async function copyTemplate(c: PoolClient, templateId: string, projectId: string, actorId: string): Promise<{ phases: number; milestones: number; approvals: number }> {
  const phases = (await c.query('SELECT id, name, sort_order FROM irm.template_phases WHERE template_id = $1 ORDER BY sort_order', [templateId])).rows;
  const tms = (await c.query(
    `SELECT m.* FROM irm.template_milestones m JOIN irm.template_phases p ON p.id = m.template_phase_id WHERE p.template_id = $1 ORDER BY m.sort_order`, [templateId])).rows;
  const approvalIds = new Map<string, string>();
  for (const a of (await c.query('SELECT id, name FROM irm.approvals WHERE project_id = $1', [projectId])).rows) approvalIds.set(String(a.name).toLowerCase(), a.id);
  let approvals = 0;
  let milestones = 0;
  const maxSort = Number((await c.query('SELECT coalesce(max(sort_order), 0) AS m FROM irm.phases WHERE project_id = $1', [projectId])).rows[0].m);
  for (const [i, p] of phases.entries()) {
    const pid = (await c.query('INSERT INTO irm.phases (project_id, name, sort_order) VALUES ($1, $2, $3) RETURNING id', [projectId, p.name, maxSort + i + 1])).rows[0].id;
    for (const m of tms.filter((x) => x.template_phase_id === p.id)) {
      const mid = (await c.query(
        'INSERT INTO irm.milestones (phase_id, name, weight, proof_required, sort_order) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [pid, m.name, m.weight, m.proof_required, m.sort_order])).rows[0].id;
      milestones++;
      for (const name of (m.default_approval_names ?? []) as string[]) {
        let aid = approvalIds.get(name.toLowerCase());
        if (!aid) {
          aid = (await c.query(
            `INSERT INTO irm.approvals (project_id, name, sort_order, created_by) VALUES ($1, $2, $3, $4) RETURNING id`, [projectId, name, approvalIds.size + 1, actorId])).rows[0].id as string;
          approvalIds.set(name.toLowerCase(), aid);
          approvals++;
        }
        await c.query('INSERT INTO irm.milestone_approvals (milestone_id, approval_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [mid, aid]);
      }
    }
  }
  return { phases: phases.length, milestones, approvals };
}

/**
 * IRM Phase 2 — the project pipeline for staff: A01 Projects board, A02 Project setup (template, phases, milestones,
 * weights, dates, approval links, site boundary, auto-publish), revised-date requests and the template library.
 */
@Injectable()
export class IrmPipelineService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  private record(actor: StaffContext, meta: RequestMeta, action: string, projectId: string, extra: Record<string, unknown>, c?: PoolClient) {
    return this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType: 'irm_project', entityId: projectId,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }

  private async projectOf(db: Db, kind: 'phase' | 'milestone' | 'request', id: string): Promise<{ projectId: string; row: Record<string, any> }> {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const sql = {
      phase: 'SELECT p.*, p.project_id FROM irm.phases p WHERE p.id = $1',
      milestone: 'SELECT m.*, p.project_id, p.name AS phase_name FROM irm.milestones m JOIN irm.phases p ON p.id = m.phase_id WHERE m.id = $1',
      request: `SELECT r.*, m.name AS milestone_name, m.planned_end, p.project_id FROM irm.milestone_date_requests r JOIN irm.milestones m ON m.id = r.milestone_id
                  JOIN irm.phases p ON p.id = m.phase_id WHERE r.id = $1`,
    }[kind];
    const row = (await db.query(sql, [id])).rows[0];
    if (!row) throw new ApiError('NOT_FOUND');
    return { projectId: row.project_id, row };
  }

  private async setUpOrThrow(db: Db, projectId: string) {
    const s = (await db.query(
      `SELECT s.*, p.name, p.location, p.latitude, p.longitude, p.status AS prm_status FROM irm.project_settings s JOIN prm.projects p ON p.id = s.project_id WHERE s.project_id = $1`, [projectId])).rows[0];
    if (!s) throw new ApiError('NOT_FOUND');
    return s;
  }

  // ---------------------------------------------------------------- A01 Projects board
  async board(actor: StaffContext) {
    const today = todayIst();
    const pmFilter = isPm(actor) ? 'AND EXISTS (SELECT 1 FROM irm.project_managers pm WHERE pm.project_id = s.project_id AND pm.staff_user_id = $1 AND pm.removed_at IS NULL)' : '';
    const set = (await this.pool.query(
      `SELECT s.project_id, s.kind, s.status, s.auto_publish, s.geofence_radius_m, p.name, p.location
         FROM irm.project_settings s JOIN prm.projects p ON p.id = s.project_id WHERE true ${pmFilter} ORDER BY p.name`, isPm(actor) ? [actor.staffId] : [])).rows;
    const ids = set.map((r) => r.project_id as string);
    const pipelines = await loadPipelines(this.pool, ids, today);
    const books = ids.length ? await loadBooks(this.pool, {}, today) : [];
    const waiting = await this.waitingCounts(ids);
    const projects = set.map((r) => {
      const pl = pipelines.get(r.project_id)!;
      const mine = books.filter((b) => b.projectId === r.project_id);
      const stageOverdue = mine.flatMap((b) => b.stages.filter((s) => s.status === 'OVERDUE' || s.status === 'DEFAULTED'));
      const returnOverdue = mine.flatMap((b) => b.returns.filter((x) => x.status === 'OVERDUE'));
      return {
        projectId: r.project_id, name: r.name, location: r.location, kind: r.kind, kindLabel: KIND_LABEL[r.kind], status: r.status,
        progress: pl.progress, currentPhase: pl.current?.phaseName ?? null, currentMilestone: pl.current?.milestoneName ?? null,
        milestones: pl.milestones, done: pl.done, delayed: pl.delayed,
        investors: new Set(mine.filter((b) => b.holdingStatus === 'ACTIVE').map((b) => b.investorId)).size,
        investments: new Set(mine.map((b) => b.dealId)).size,
        collected: round2(mine.reduce((a, b) => a + b.totals.paid, 0)), committed: round2(mine.reduce((a, b) => a + b.totals.committed, 0)),
        collectionsOverdue: round2(stageOverdue.reduce((a, s) => a + s.balance, 0)),
        returnsOverdue: round2(returnOverdue.reduce((a, x) => a + x.balance, 0)),
        waitingUpdates: waiting.get(r.project_id) ?? 0, lastUpdateAt: pl.lastUpdateAt,
      };
    });
    const allOverdueStages = books.filter((b) => ids.includes(b.projectId)).flatMap((b) => b.stages.filter((s) => s.status === 'OVERDUE' || s.status === 'DEFAULTED').map(() => b.investorId));
    const allOverdueReturns = books.filter((b) => ids.includes(b.projectId)).flatMap((b) => b.returns.filter((x) => x.status === 'OVERDUE').map(() => b.investorId));
    // Published PRM projects that do not have a pipeline yet (the "Set up project" picker).
    const notSetUp = isPm(actor) ? [] : (await this.pool.query(
      `SELECT p.id, p.name, p.location, p.status FROM prm.projects p WHERE p.status = 'PUBLISHED'
          AND NOT EXISTS (SELECT 1 FROM irm.project_settings s WHERE s.project_id = p.id) ORDER BY p.name`)).rows;
    return {
      totals: {
        active: projects.filter((p) => p.status === 'ACTIVE').length,
        investors: new Set(books.filter((b) => ids.includes(b.projectId) && b.holdingStatus === 'ACTIVE').map((b) => b.investorId)).size,
        investments: new Set(books.filter((b) => ids.includes(b.projectId)).map((b) => b.dealId)).size,
        collectionsOverdue: round2(projects.reduce((a, p) => a + p.collectionsOverdue, 0)), collectionsOverdueInvestors: new Set(allOverdueStages).size,
        returnsOverdue: round2(projects.reduce((a, p) => a + p.returnsOverdue, 0)), returnsOverdueInvestors: new Set(allOverdueReturns).size,
        waitingUpdates: [...waiting.values()].reduce((a, n) => a + n, 0),
      },
      projects,
      notSetUp: notSetUp.map((p) => ({ projectId: p.id, name: p.name, location: p.location })),
    };
  }

  /** Site updates waiting to publish per project (IRM Phase 3 table; none before it exists). */
  private async waitingCounts(ids: string[]): Promise<Map<string, number>> {
    if (!ids.length || !(await this.pool.query(`SELECT to_regclass('irm.site_updates') AS t`)).rows[0].t) return new Map();
    const rows = (await this.pool.query(`SELECT project_id, count(*)::int AS n FROM irm.site_updates WHERE status = 'WAITING' AND project_id = ANY($1::uuid[]) GROUP BY project_id`, [ids])).rows;
    return new Map(rows.map((r) => [r.project_id as string, r.n as number]));
  }

  // ---------------------------------------------------------------- A02 Project setup
  async templates() {
    const rows = (await this.pool.query(
      `SELECT t.id, t.name, t.kind, t.is_active, t.source_project_id,
              (SELECT count(*)::int FROM irm.template_phases p WHERE p.template_id = t.id) AS phases,
              (SELECT count(*)::int FROM irm.template_milestones m JOIN irm.template_phases p ON p.id = m.template_phase_id WHERE p.template_id = t.id) AS milestones
         FROM irm.templates t ORDER BY t.source_project_id NULLS FIRST, CASE t.kind WHEN 'PLOTTED' THEN 1 WHEN 'APARTMENT' THEN 2 WHEN 'VILLAS' THEN 3 ELSE 4 END, t.name`)).rows;
    return rows.map((t) => ({ id: t.id, name: t.name, kind: t.kind, kindLabel: KIND_LABEL[t.kind], active: t.is_active, phases: t.phases, milestones: t.milestones, fromProject: !!t.source_project_id }));
  }

  async setUp(actor: StaffContext, projectId: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(projectId)) throw new ApiError('NOT_FOUND');
    const ck = new Check();
    const templateId = typeof body.templateId === 'string' && UUID_RE.test(body.templateId) ? body.templateId : null;
    if (!templateId) ck.fields.templateId = 'Choose a template';
    const radius = body.radius === undefined || body.radius === '' ? (await irmSettings(this.pool)).siteRadiusM : ck.num(body, 'radius', 'radius in metres', 50, 5000);
    ck.done();
    return inTx(this.pool, async (c) => {
      const p = (await c.query(`SELECT id, name, status FROM prm.projects WHERE id = $1 FOR UPDATE`, [projectId])).rows[0];
      if (!p) throw new ApiError('NOT_FOUND');
      if (p.status !== 'PUBLISHED') throw new ApiError('VALIDATION_FAILED', { fields: { projectId: 'Publish the project in Projects (PRM) first' } });
      if ((await c.query('SELECT 1 FROM irm.project_settings WHERE project_id = $1', [projectId])).rowCount) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'This project is already set up.');
      const t = (await c.query('SELECT id, name, kind, is_active FROM irm.templates WHERE id = $1', [templateId])).rows[0];
      if (!t || !t.is_active) throw new ApiError('VALIDATION_FAILED', { fields: { templateId: 'Choose a template' } });
      await c.query(
        `INSERT INTO irm.project_settings (project_id, template_id, kind, geofence_radius_m, auto_publish, created_by) VALUES ($1, $2, $3, $4, $5, $6)`,
        [projectId, t.id, t.kind, radius, body.autoPublish === true, actor.staffId]);
      const made = await copyTemplate(c, t.id, projectId, actor.staffId);
      await this.record(actor, meta, 'IRM_PROJECT_SET_UP', projectId, { after: { template: t.name, radius, ...made } }, c);
      return { projectId, ...made };
    });
  }

  async view(actor: StaffContext, projectId: string) {
    await assertProjectScope(this.pool, actor, projectId);
    const s = await this.setUpOrThrow(this.pool, projectId);
    const today = todayIst();
    const [pipeline, approvals, pms, template] = await Promise.all([
      loadPipeline(this.pool, projectId, today),
      this.pool.query(`SELECT id, name, authority, status FROM irm.approvals WHERE project_id = $1 ORDER BY sort_order, name`, [projectId]),
      this.projectManagers(projectId),
      s.template_id ? this.pool.query('SELECT name FROM irm.templates WHERE id = $1', [s.template_id]) : Promise.resolve({ rows: [] as any[] }),
    ]);
    return {
      project: {
        id: projectId, name: s.name, location: s.location, latitude: s.latitude === null ? null : Number(s.latitude), longitude: s.longitude === null ? null : Number(s.longitude),
        kind: s.kind, kindLabel: KIND_LABEL[s.kind], templateName: template.rows[0]?.name ?? null,
        radius: s.geofence_radius_m, autoPublish: s.auto_publish, status: s.status, statusReason: s.status_reason,
      },
      pipeline,
      approvals: approvals.rows.map((a) => ({ id: a.id, name: a.name, authority: a.authority, status: a.status })),
      projectManagers: pms,
      today,
    };
  }

  /** The PMs on a project (IRM Phase 3 table; none before it exists). */
  private async projectManagers(projectId: string) {
    if (!(await this.pool.query(`SELECT to_regclass('irm.project_managers') AS t`)).rows[0].t) return [];
    const rows = (await this.pool.query(
      `SELECT pm.staff_user_id, pm.assigned_at, u.full_name, u.mobile_e164 FROM irm.project_managers pm JOIN identity.staff_users u ON u.id = pm.staff_user_id
        WHERE pm.project_id = $1 AND pm.removed_at IS NULL ORDER BY pm.assigned_at`, [projectId])).rows;
    return rows.map((r) => ({ staffId: r.staff_user_id, name: r.full_name, mobile: r.mobile_e164, since: new Date(r.assigned_at).toISOString() }));
  }

  async saveSettings(actor: StaffContext, projectId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const ck = new Check();
    const radius = ck.num(body, 'radius', 'radius in metres', 50, 5000);
    const status = typeof body.status === 'string' && ['ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED'].includes(body.status) ? body.status : null;
    if (!status) ck.fields.status = 'Choose a status';
    const reason = status && status !== 'ACTIVE' ? ck.text(body, 'statusReason', 'reason', 300) : null;
    ck.done();
    return inTx(this.pool, async (c) => {
      const before = (await c.query('SELECT geofence_radius_m, auto_publish, status, status_reason FROM irm.project_settings WHERE project_id = $1 FOR UPDATE', [projectId])).rows[0];
      if (!before) throw new ApiError('NOT_FOUND');
      await c.query(
        'UPDATE irm.project_settings SET geofence_radius_m = $2, auto_publish = $3, status = $4, status_reason = $5, updated_at = now() WHERE project_id = $1',
        [projectId, radius, body.autoPublish === true, status, reason]);
      const after = { geofence_radius_m: radius, auto_publish: body.autoPublish === true, status, status_reason: reason };
      await this.record(actor, meta, 'IRM_PROJECT_SETTINGS_CHANGED', projectId, { before, after }, c);
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- phases
  async addPhase(actor: StaffContext, projectId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const ck = new Check();
    const name = ck.text(body, 'name', 'phase name', 120);
    ck.done();
    return inTx(this.pool, async (c) => {
      await this.setUpOrThrow(c, projectId);
      const next = Number((await c.query('SELECT coalesce(max(sort_order), 0) + 1 AS n FROM irm.phases WHERE project_id = $1', [projectId])).rows[0].n);
      // In a project linked to payments, a new phase joins the development phase of the last one (Admin can regroup).
      const id = (await c.query(
        `INSERT INTO irm.phases (project_id, name, sort_order, stage_no)
         VALUES ($1, $2, $3, (SELECT max(stage_no) FROM irm.development_phases WHERE project_id = $1)) RETURNING id`, [projectId, name, next])).rows[0].id;
      await this.record(actor, meta, 'IRM_PHASE_ADDED', projectId, { after: { phaseId: id, name } }, c);
      return { id };
    });
  }

  async updatePhase(actor: StaffContext, phaseId: string, body: Record<string, unknown>, meta: RequestMeta) {
    return inTx(this.pool, async (c) => {
      const { projectId, row } = await this.projectOf(c, 'phase', phaseId);
      if (body.move === 'up' || body.move === 'down') {
        await this.swap(c, 'irm.phases', 'project_id', projectId, phaseId, row.sort_order, body.move);
        await this.record(actor, meta, 'IRM_PHASE_MOVED', projectId, { after: { phaseId, name: row.name, move: body.move } }, c);
        return { ok: true };
      }
      const ck = new Check();
      const name = ck.text(body, 'name', 'phase name', 120);
      ck.done();
      await c.query('UPDATE irm.phases SET name = $2 WHERE id = $1', [phaseId, name]);
      await this.record(actor, meta, 'IRM_PHASE_RENAMED', projectId, { before: { name: row.name }, after: { phaseId, name } }, c);
      return { ok: true };
    });
  }

  async deletePhase(actor: StaffContext, phaseId: string, meta: RequestMeta) {
    return inTx(this.pool, async (c) => {
      const { projectId, row } = await this.projectOf(c, 'phase', phaseId);
      if ((await c.query('SELECT 1 FROM irm.milestones WHERE phase_id = $1 LIMIT 1', [phaseId])).rowCount) {
        throw new ApiError('INVALID_STATE_TRANSITION', {}, 'Remove or move its milestones first.');
      }
      await c.query('DELETE FROM irm.phases WHERE id = $1', [phaseId]);
      await this.record(actor, meta, 'IRM_PHASE_REMOVED', projectId, { before: { phaseId, name: row.name } }, c);
      return { ok: true };
    });
  }

  /** Swaps a row with its neighbour above or below (same parent). */
  private async swap(c: PoolClient, table: 'irm.phases' | 'irm.milestones', parentCol: string, parentId: string, id: string, order: number, dir: 'up' | 'down') {
    const n = (await c.query(
      `SELECT id, sort_order FROM ${table} WHERE ${parentCol} = $1 AND id <> $2 AND sort_order ${dir === 'up' ? '<=' : '>='} $3
        ORDER BY sort_order ${dir === 'up' ? 'DESC' : 'ASC'} LIMIT 1`, [parentId, id, order])).rows[0];
    if (!n) return;
    const other = n.sort_order === order ? order + (dir === 'up' ? -1 : 1) : n.sort_order;
    await c.query(`UPDATE ${table} SET sort_order = $2 WHERE id = $1`, [id, other]);
    await c.query(`UPDATE ${table} SET sort_order = $2 WHERE id = $1`, [n.id, order]);
  }

  // ---------------------------------------------------------------- milestones
  private milestoneFields(body: Record<string, unknown>, partial: boolean) {
    const ck = new Check();
    const out: Record<string, unknown> = {};
    if (!partial || body.name !== undefined) out.name = ck.text(body, 'name', 'milestone name', 160);
    if (!partial || body.weight !== undefined) out.weight = body.weight === undefined || body.weight === '' ? 1 : ck.num(body, 'weight', 'weight', 0.01, 1000);
    if (!partial || body.proofRequired !== undefined) out.proof_required = body.proofRequired !== false;
    if (!partial || body.plannedStart !== undefined) out.planned_start = ck.day(body, 'plannedStart', 'planned start');
    if (!partial || body.plannedEnd !== undefined) out.planned_end = ck.day(body, 'plannedEnd', 'planned end');
    const s = out.planned_start as string | undefined;
    const e = out.planned_end as string | undefined;
    if (s && e && e < s) ck.fields.plannedEnd = 'The end cannot be before the start';
    let approvalIds: string[] | null = null;
    if (body.approvalIds !== undefined) {
      approvalIds = Array.isArray(body.approvalIds) ? body.approvalIds.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)) : [];
    }
    ck.done();
    return { out, approvalIds };
  }

  private async linkApprovals(c: PoolClient, projectId: string, milestoneId: string, approvalIds: string[]) {
    const ok = approvalIds.length ? (await c.query('SELECT id FROM irm.approvals WHERE project_id = $1 AND id = ANY($2::uuid[])', [projectId, approvalIds])).rows.map((r) => r.id) : [];
    if (ok.length !== new Set(approvalIds).size) throw new ApiError('VALIDATION_FAILED', { fields: { approvalIds: 'Choose approvals of this project' } });
    await c.query('DELETE FROM irm.milestone_approvals WHERE milestone_id = $1', [milestoneId]);
    for (const a of ok) await c.query('INSERT INTO irm.milestone_approvals (milestone_id, approval_id) VALUES ($1, $2)', [milestoneId, a]);
  }

  async addMilestone(actor: StaffContext, phaseId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const { out, approvalIds } = this.milestoneFields(body, false);
    return inTx(this.pool, async (c) => {
      const { projectId } = await this.projectOf(c, 'phase', phaseId);
      const next = Number((await c.query('SELECT coalesce(max(sort_order), 0) + 1 AS n FROM irm.milestones WHERE phase_id = $1', [phaseId])).rows[0].n);
      const id = (await c.query(
        `INSERT INTO irm.milestones (phase_id, name, weight, proof_required, planned_start, planned_end, sort_order) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [phaseId, out.name, out.weight, out.proof_required, out.planned_start, out.planned_end, next])).rows[0].id;
      if (approvalIds) await this.linkApprovals(c, projectId, id, approvalIds);
      await this.record(actor, meta, 'IRM_MILESTONE_ADDED', projectId, { after: { milestoneId: id, ...out, approvalIds } }, c);
      return { id };
    });
  }

  async updateMilestone(actor: StaffContext, milestoneId: string, body: Record<string, unknown>, meta: RequestMeta) {
    return inTx(this.pool, async (c) => {
      const { projectId, row } = await this.projectOf(c, 'milestone', milestoneId);
      if (body.move === 'up' || body.move === 'down') {
        await this.swap(c, 'irm.milestones', 'phase_id', row.phase_id, milestoneId, row.sort_order, body.move);
        await this.record(actor, meta, 'IRM_MILESTONE_MOVED', projectId, { after: { milestoneId, name: row.name, move: body.move } }, c);
        return { ok: true };
      }
      if (typeof body.phaseId === 'string' && body.phaseId !== row.phase_id) {
        const target = await this.projectOf(c, 'phase', body.phaseId);
        if (target.projectId !== projectId) throw new ApiError('NOT_FOUND');
        const next = Number((await c.query('SELECT coalesce(max(sort_order), 0) + 1 AS n FROM irm.milestones WHERE phase_id = $1', [body.phaseId])).rows[0].n);
        await c.query('UPDATE irm.milestones SET phase_id = $2, sort_order = $3, updated_at = now() WHERE id = $1', [milestoneId, body.phaseId, next]);
      }
      const { out, approvalIds } = this.milestoneFields(body, true);
      const cols = Object.keys(out);
      if (cols.length) {
        await c.query(`UPDATE irm.milestones SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [milestoneId, ...cols.map((k) => out[k])]);
      }
      if (approvalIds) await this.linkApprovals(c, projectId, milestoneId, approvalIds);
      const before = Object.fromEntries(cols.map((k) => [k, row[k] instanceof Date ? ymd(row[k]) : row[k]]));
      await this.record(actor, meta, 'IRM_MILESTONE_CHANGED', projectId, { before: { milestoneId, ...before }, after: { milestoneId, ...out, ...(approvalIds ? { approvalIds } : {}) } }, c);
      return { ok: true };
    });
  }

  /** FR-PIPE-02: a milestone with published site updates cannot be removed. */
  async deleteMilestone(actor: StaffContext, milestoneId: string, meta: RequestMeta) {
    return inTx(this.pool, async (c) => {
      const { projectId, row } = await this.projectOf(c, 'milestone', milestoneId);
      const hasUpdates = (await c.query(`SELECT to_regclass('irm.site_updates') AS t`)).rows[0].t
        && (await c.query('SELECT 1 FROM irm.site_updates WHERE milestone_id = $1 LIMIT 1', [milestoneId])).rowCount;
      if (hasUpdates) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'This milestone has site updates, so it cannot be removed. Rename it or put it on hold instead.');
      await c.query('DELETE FROM irm.milestones WHERE id = $1', [milestoneId]);
      await this.record(actor, meta, 'IRM_MILESTONE_REMOVED', projectId, { before: { milestoneId, name: row.name } }, c);
      return { ok: true };
    });
  }

  /**
   * Status changes. In progress: every linked approval must be Approved (or Not required), unless the actor may set up
   * projects and gives an override reason (FR-PIPE-04, audited). Done: a milestone that needs proof is done only by
   * publishing a site update with a photo and a video that marks it Done (FR-PIPE-05). On hold needs a reason.
   */
  async setStatus(actor: StaffContext, milestoneId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const status = typeof body.status === 'string' ? body.status : '';
    if (!['NOT_STARTED', 'IN_PROGRESS', 'DONE', 'ON_HOLD'].includes(status)) throw new ApiError('VALIDATION_FAILED', { fields: { status: 'Choose a status' } });
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
    const setup = actor.permissions.includes(IRM_PERMISSION.projectSetup);
    return inTx(this.pool, async (c) => {
      const { projectId, row } = await this.projectOf(c, 'milestone', milestoneId);
      await assertProjectScope(c, actor, projectId);
      if (row.status === status) return { ok: true };
      if (!setup && !(status === 'IN_PROGRESS' && row.status === 'NOT_STARTED')) throw new ApiError('FORBIDDEN');
      let override: string | null = null;
      if (status === 'IN_PROGRESS') {
        const blocking = (await c.query(
          `SELECT a.name, a.status FROM irm.milestone_approvals ma JOIN irm.approvals a ON a.id = ma.approval_id WHERE ma.milestone_id = $1`, [milestoneId])).rows
          .filter((a) => !approvalClears(a.status));
        if (blocking.length && row.status === 'NOT_STARTED') {
          if (!setup || body.override !== true) {
            throw new ApiError('VALIDATION_FAILED', { fields: { status: `It waits for ${blocking.map((a) => a.name).join(', ')}. Only Admin can start it earlier, with a reason.` }, locked: true });
          }
          if (reason.length < 5) throw new ApiError('VALIDATION_FAILED', { fields: { reason: 'Write why work may start before the approval' } });
          override = reason;
        }
      }
      if (status === 'DONE' && row.proof_required) {
        throw new ApiError('VALIDATION_FAILED', { fields: { status: 'This milestone needs photo and video proof: it becomes Done when a site update that marks it Done is published.' } });
      }
      if (status === 'ON_HOLD' && reason.length < 3) throw new ApiError('VALIDATION_FAILED', { fields: { reason: 'Write why it is on hold (investors see it)' } });
      await c.query(
        `UPDATE irm.milestones SET status = $2::text, hold_reason = $3, started_at = CASE WHEN $2::text = 'IN_PROGRESS' THEN coalesce(started_at, now()) ELSE started_at END,
                done_at = CASE WHEN $2::text = 'DONE' THEN now() ELSE NULL END,
                gate_override_reason = coalesce($4::text, gate_override_reason), gate_override_by = CASE WHEN $4::text IS NULL THEN gate_override_by ELSE $5::uuid END, updated_at = now()
          WHERE id = $1`,
        [milestoneId, status, status === 'ON_HOLD' ? reason : null, override, actor.staffId]);
      await this.record(actor, meta, override ? 'IRM_MILESTONE_GATE_OVERRIDDEN' : 'IRM_MILESTONE_STATUS_CHANGED', projectId, {
        before: { milestoneId, status: row.status }, after: { milestoneId, name: row.name, status, ...(override ? { overrideReason: override } : {}), ...(status === 'ON_HOLD' ? { holdReason: reason } : {}) },
      }, c);
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- revised dates (FR-PIPE-06)
  async proposeDates(actor: StaffContext, milestoneId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const ck = new Check();
    const start = ck.day(body, 'proposedStart', 'new start');
    const end = ck.day(body, 'proposedEnd', 'new end date', true);
    if (start && end && end < start) ck.fields.proposedEnd = 'The end cannot be before the start';
    const reason = ck.text(body, 'reason', 'reason (investors see it if Admin accepts)', 300);
    ck.done();
    return inTx(this.pool, async (c) => {
      const { projectId, row } = await this.projectOf(c, 'milestone', milestoneId);
      await assertProjectScope(c, actor, projectId);
      if (row.status === 'DONE') throw new ApiError('INVALID_STATE_TRANSITION', {}, 'This milestone is already done.');
      if ((await c.query('SELECT 1 FROM irm.milestone_date_requests WHERE milestone_id = $1 AND decision IS NULL', [milestoneId])).rowCount) {
        throw new ApiError('INVALID_STATE_TRANSITION', {}, 'New dates are already waiting for Admin on this milestone.');
      }
      const id = (await c.query(
        `INSERT INTO irm.milestone_date_requests (milestone_id, proposed_start, proposed_end, reason, requested_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [milestoneId, start, end, reason, actor.staffId])).rows[0].id;
      const notice: IrmNotice = {
        headline: 'New dates proposed', message: `${row.name}: new finish ${dayText(end!)} proposed (${reason}). Accept or decline in Project setup.`,
        staffPerm: IRM_PERMISSION.projectSetup, exceptStaffId: actor.staffId, staffHref: `/admin/irm/projects/${projectId}`,
      };
      await this.record(actor, meta, 'IRM_DATES_PROPOSED', projectId, { after: { requestId: id, milestoneId, proposedStart: start, proposedEnd: end, reason }, metadata: { irmNotice: notice } }, c);
      return { id };
    });
  }

  async decideDates(actor: StaffContext, requestId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const accept = body.accept === true;
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 300) : '';
    if (!accept && note.length < 3) throw new ApiError('VALIDATION_FAILED', { fields: { note: 'Write why the dates are declined (the PM sees it)' } });
    return inTx(this.pool, async (c) => {
      const { projectId, row } = await this.projectOf(c, 'request', requestId);
      if (row.decision) throw new ApiError('INVALID_STATE_TRANSITION');
      await c.query('UPDATE irm.milestone_date_requests SET decision = $2, decision_note = $3, decided_by = $4, decided_at = now() WHERE id = $1',
        [requestId, accept ? 'ACCEPTED' : 'DECLINED', note || null, actor.staffId]);
      const end = ymd(row.proposed_end);
      let notice: IrmNotice;
      if (accept) {
        await c.query('UPDATE irm.milestones SET revised_start = coalesce($2, revised_start), revised_end = $3, revised_reason = $4, updated_at = now() WHERE id = $1',
          [row.milestone_id, row.proposed_start ? ymd(row.proposed_start) : null, end, row.reason]);
        const was = row.planned_end ? `was ${dayText(ymd(row.planned_end))}, ` : '';
        // Investors hear about a revised date only when Admin accepts it (FR-PIPE-06); the Growth Partner gets a copy.
        notice = {
          headline: 'Revised date', message: `${row.milestone_name}: ${was}now ${dayText(end)}. ${row.reason}`,
          projectId, investorTab: 'progress', partners: true, staffIds: [row.requested_by], exceptStaffId: actor.staffId, staffHref: `/staff/irm/projects/${projectId}`,
        };
      } else {
        notice = { headline: 'New dates declined', message: `${row.milestone_name}: ${note}`, staffIds: [row.requested_by], staffHref: `/staff/irm/projects/${projectId}` };
      }
      await this.record(actor, meta, accept ? 'IRM_DATES_ACCEPTED' : 'IRM_DATES_DECLINED', projectId, {
        after: { requestId, milestoneId: row.milestone_id, proposedEnd: end, note: note || null }, metadata: { irmNotice: notice },
      }, c);
      return { ok: true };
    });
  }

  // ---------------------------------------------------------------- template library (IRM settings)
  async template(id: string) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const t = (await this.pool.query('SELECT id, name, kind, is_active FROM irm.templates WHERE id = $1', [id])).rows[0];
    if (!t) throw new ApiError('NOT_FOUND');
    const phases = (await this.pool.query('SELECT id, name FROM irm.template_phases WHERE template_id = $1 ORDER BY sort_order', [id])).rows;
    const ms = (await this.pool.query(
      `SELECT m.* FROM irm.template_milestones m JOIN irm.template_phases p ON p.id = m.template_phase_id WHERE p.template_id = $1 ORDER BY m.sort_order`, [id])).rows;
    return {
      id: t.id, name: t.name, kind: t.kind, kindLabel: KIND_LABEL[t.kind], active: t.is_active,
      phases: phases.map((p) => ({
        name: p.name,
        milestones: ms.filter((m) => m.template_phase_id === p.id).map((m) => ({ name: m.name, weight: Number(m.weight), proofRequired: m.proof_required, approvals: m.default_approval_names })),
      })),
    };
  }

  /** Replaces a template's phases and milestones (projects already set up keep their own copy). */
  async saveTemplate(actor: StaffContext, id: string | null, body: Record<string, unknown>, meta: RequestMeta) {
    const ck = new Check();
    const name = ck.text(body, 'name', 'template name', 120);
    const kind = typeof body.kind === 'string' && ['PLOTTED', 'APARTMENT', 'VILLAS', 'CUSTOM'].includes(body.kind) ? body.kind : 'CUSTOM';
    const phases = Array.isArray(body.phases) ? body.phases : [];
    if (phases.length > 30) ck.fields.phases = 'Use at most 30 phases';
    const clean = phases.map((p: any, i: number) => {
      const pn = typeof p?.name === 'string' ? p.name.trim().slice(0, 120) : '';
      if (!pn) ck.fields[`phases.${i}`] = 'Every phase needs a name';
      const list = Array.isArray(p?.milestones) ? p.milestones : [];
      if (list.length > 60) ck.fields[`phases.${i}`] = 'Use at most 60 milestones in a phase';
      return {
        name: pn,
        milestones: list.map((m: any, j: number) => {
          const mn = typeof m?.name === 'string' ? m.name.trim().slice(0, 160) : '';
          if (!mn) ck.fields[`phases.${i}.${j}`] = 'Every milestone needs a name';
          const w = Number(m?.weight ?? 1);
          if (!Number.isFinite(w) || w <= 0 || w > 1000) ck.fields[`phases.${i}.${j}`] = 'Weight must be more than 0';
          const approvals = Array.isArray(m?.approvals) ? m.approvals.filter((a: unknown): a is string => typeof a === 'string' && a.trim().length > 0).map((a: string) => a.trim().slice(0, 160)).slice(0, 10) : [];
          return { name: mn, weight: w, proofRequired: m?.proofRequired !== false, approvals };
        }),
      };
    });
    ck.done();
    return inTx(this.pool, async (c) => {
      let tid = id;
      if (tid) {
        if (!UUID_RE.test(tid) || !(await c.query('SELECT 1 FROM irm.templates WHERE id = $1 FOR UPDATE', [tid])).rowCount) throw new ApiError('NOT_FOUND');
        await c.query('UPDATE irm.templates SET name = $2, kind = $3, is_active = $4, updated_at = now() WHERE id = $1', [tid, name, kind, body.active !== false]);
        await c.query('DELETE FROM irm.template_phases WHERE template_id = $1', [tid]);
      } else {
        tid = (await c.query('INSERT INTO irm.templates (name, kind, created_by) VALUES ($1, $2, $3) RETURNING id', [name, kind, actor.staffId])).rows[0].id as string;
      }
      for (const [i, p] of clean.entries()) {
        const pid = (await c.query('INSERT INTO irm.template_phases (template_id, name, sort_order) VALUES ($1, $2, $3) RETURNING id', [tid, p.name, i + 1])).rows[0].id;
        for (const [j, m] of p.milestones.entries()) {
          await c.query('INSERT INTO irm.template_milestones (template_phase_id, name, weight, proof_required, sort_order, default_approval_names) VALUES ($1, $2, $3, $4, $5, $6)',
            [pid, m.name, m.weight, m.proofRequired, j + 1, m.approvals]);
        }
      }
      await this.audit.record({
        category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action: id ? 'IRM_TEMPLATE_CHANGED' : 'IRM_TEMPLATE_ADDED',
        entityType: 'irm_template', entityId: tid, after: { name, kind, phases: clean.length, milestones: clean.reduce((a: number, p: any) => a + p.milestones.length, 0) },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, c);
      return { id: tid };
    });
  }

  /** "Save as template": the project's current phases and milestones (with their approval links) become a new template. */
  async saveProjectAsTemplate(actor: StaffContext, projectId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const ck = new Check();
    const name = ck.text(body, 'name', 'template name', 120);
    ck.done();
    const s = await this.setUpOrThrow(this.pool, projectId);
    const pl: Pipeline = await loadPipeline(this.pool, projectId, todayIst());
    const phases = pl.phases.map((p) => ({ name: p.name, milestones: p.milestones.map((m) => ({ name: m.name, weight: m.weight, proofRequired: m.proofRequired, approvals: m.approvals.map((a) => a.name) })) }));
    const out = await this.saveTemplate(actor, null, { name, kind: s.kind, phases }, meta);
    await this.pool.query('UPDATE irm.templates SET source_project_id = $2 WHERE id = $1', [out.id, projectId]);
    return out;
  }
}
