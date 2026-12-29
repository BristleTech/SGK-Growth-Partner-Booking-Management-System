import { Pool, PoolClient } from 'pg';
import { ymd } from './irm-status';

type Db = Pool | PoolClient;

export type MilestoneStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'DONE' | 'ON_HOLD';
/** What screens show: the stored status, or DELAYED when the planned end has passed (BR-PROG-02, never stored). */
export type MilestoneShown = MilestoneStatus | 'DELAYED';
export type ApprovalStatus = 'NOT_APPLIED' | 'APPLIED' | 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED' | 'NOT_REQUIRED';

export const MILESTONE_LABEL: Record<MilestoneShown, string> = {
  NOT_STARTED: 'Not started', IN_PROGRESS: 'In progress', DONE: 'Done', ON_HOLD: 'On hold', DELAYED: 'Delayed',
};
export const APPROVAL_LABEL: Record<ApprovalStatus, string> = {
  NOT_APPLIED: 'Not applied', APPLIED: 'Applied', UNDER_REVIEW: 'Under review', APPROVED: 'Approved', REJECTED: 'Rejected', NOT_REQUIRED: 'Not required',
};
export const KIND_LABEL: Record<string, string> = { PLOTTED: 'Plotted', APARTMENT: 'Apartment', VILLAS: 'Villas', CUSTOM: 'Custom' };

/** An approval no longer holds work back. */
export const approvalClears = (s: string): boolean => s === 'APPROVED' || s === 'NOT_REQUIRED';

/** BR-PROG-02: Delayed when today is past the planned end and the milestone is neither Done nor On hold. */
export function isDelayed(m: { status: string; plannedEnd: string | null }, today: string): boolean {
  return m.status !== 'DONE' && m.status !== 'ON_HOLD' && !!m.plannedEnd && today > m.plannedEnd;
}

/**
 * BR-PROG-01: (Done weights + half the In progress weights) ÷ all weights × 100, rounded down. A Delayed milestone counts
 * by its stored status (Not started or In progress). No milestones → 0.
 */
export function progressPercent(ms: Array<{ weight: number; status: string }>): number {
  return Math.floor(doneShare(ms) * 100 + 1e-9);
}
/** 0 to 1: Done weights and half the In progress weights, over all weights. */
function doneShare(ms: Array<{ weight: number; status: string }>): number {
  const total = ms.reduce((a, m) => a + m.weight, 0);
  if (total <= 0) return 0;
  return ms.reduce((a, m) => a + (m.status === 'DONE' ? m.weight : m.status === 'IN_PROGRESS' ? m.weight / 2 : 0), 0) / total;
}

export interface PipelineMilestone {
  id: string; phaseId: string; name: string; weight: number; proofRequired: boolean; sortOrder: number;
  plannedStart: string | null; plannedEnd: string | null; revisedStart: string | null; revisedEnd: string | null; revisedReason: string | null;
  status: MilestoneStatus; shown: MilestoneShown; label: string; holdReason: string | null; startedAt: string | null; doneAt: string | null;
  gateOverrideReason: string | null;
  approvals: Array<{ id: string; name: string; status: ApprovalStatus; label: string }>;
  /** Not started and a linked approval is not Approved yet: cannot be started without an Admin override (FR-PIPE-04). */
  locked: boolean;
  lockedBy: string | null;
  openDateRequest: { id: string; proposedStart: string | null; proposedEnd: string; reason: string; requestedAt: string; requestedBy: string } | null;
  publishedUpdates: number;
}
export interface PipelinePhase { id: string; name: string; sortOrder: number; milestones: PipelineMilestone[]; done: number; total: number; stageNo: number | null }
export interface Pipeline {
  projectId: string; phases: PipelinePhase[]; progress: number; milestones: number; done: number; inProgress: number; delayed: number;
  /** phaseIndex counts from 1 ("phase 2 of 7"). */
  current: { phaseIndex: number; phaseName: string; milestoneName: string | null } | null;
  lastUpdateAt: string | null;
  /** Development phases when Admin has linked the work to the payment phases (progress then follows their %); else null. */
  development: DevelopmentPhase[] | null;
  /** Progress before rounding down, to compare with the payment reminder points. */
  exactProgress: number;
}

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
const day = (v: unknown): string | null => (v ? ymd(v) : null);

// ---------------------------------------------------------------- development phases (linked to the payment phases)
/** One development phase: the pipeline phases grouped under payment phase `stageNo`, with its share of the project. */
export interface DevelopmentPhase { stageNo: number; percent: number; targetDate: string; progress: number; phases: Array<{ id: string; name: string }> }

/** Exact project progress when work is linked to payments: each development phase counts for its payment phase's %. */
export function linkedProgress(dev: Array<{ percent: number; milestones: Array<{ weight: number; status: string }> }>): number {
  return dev.reduce((a, d) => a + d.percent * doneShare(d.milestones), 0);
}

/**
 * The project progress (%) at which payment phase `stageNo` is reminded: the end of the development phase two before it,
 * so the money is asked for about one phase before it is needed. Phases 1 and 2 are paid by date only (null).
 */
export function remindAtPercent(percents: number[], stageNo: number): number | null {
  return stageNo < 3 ? null : upTo(percents, stageNo - 2);
}
/** The project progress (%) at which the work of development phase `stageNo` starts: its payment should be in by then. */
export const neededAtPercent = (percents: number[], stageNo: number): number => upTo(percents, stageNo - 1);
const upTo = (percents: number[], n: number): number => Math.round(percents.slice(0, n).reduce((a, p) => a + p, 0) * 100) / 100;
/** Whether progress has reached a point (tolerant of decimals). */
export const reached = (progress: number, point: number): boolean => progress >= point - 1e-9;

/** Phases, milestones (with Delayed, locks and open date requests) and the progress % of one or more projects. */
export async function loadPipelines(db: Db, projectIds: string[], today: string): Promise<Map<string, Pipeline>> {
  const out = new Map<string, Pipeline>();
  if (!projectIds.length) return out;
  const [phases, milestones, links, requests, updates, dev] = await Promise.all([
    db.query('SELECT id, project_id, name, sort_order, stage_no FROM irm.phases WHERE project_id = ANY($1::uuid[]) ORDER BY sort_order, created_at', [projectIds]),
    db.query(
      `SELECT m.* FROM irm.milestones m JOIN irm.phases p ON p.id = m.phase_id WHERE p.project_id = ANY($1::uuid[]) ORDER BY m.sort_order, m.created_at`, [projectIds]),
    db.query(
      `SELECT ma.milestone_id, a.id, a.name, a.status FROM irm.milestone_approvals ma JOIN irm.approvals a ON a.id = ma.approval_id
        WHERE a.project_id = ANY($1::uuid[]) ORDER BY a.sort_order, a.name`, [projectIds]),
    db.query(
      `SELECT r.id, r.milestone_id, r.proposed_start, r.proposed_end, r.reason, r.requested_at, s.full_name
         FROM irm.milestone_date_requests r JOIN identity.staff_users s ON s.id = r.requested_by
         JOIN irm.milestones m ON m.id = r.milestone_id JOIN irm.phases p ON p.id = m.phase_id
        WHERE r.decision IS NULL AND p.project_id = ANY($1::uuid[])`, [projectIds]),
    publishedUpdateCounts(db, projectIds),
    db.query('SELECT project_id, stage_no, percent, target_date FROM irm.development_phases WHERE project_id = ANY($1::uuid[]) ORDER BY stage_no', [projectIds]),
  ]);
  const linkMap = new Map<string, PipelineMilestone['approvals']>();
  for (const l of links.rows) {
    const list = linkMap.get(l.milestone_id) ?? [];
    list.push({ id: l.id, name: l.name, status: l.status, label: APPROVAL_LABEL[l.status as ApprovalStatus] });
    linkMap.set(l.milestone_id, list);
  }
  const reqMap = new Map(requests.rows.map((r) => [r.milestone_id as string, {
    id: r.id as string, proposedStart: day(r.proposed_start), proposedEnd: day(r.proposed_end) as string, reason: r.reason as string,
    requestedAt: iso(r.requested_at) as string, requestedBy: r.full_name as string,
  }]));
  const byPhase = new Map<string, PipelineMilestone[]>();
  for (const m of milestones.rows) {
    const approvals = linkMap.get(m.id) ?? [];
    const blocking = approvals.filter((a) => !approvalClears(a.status));
    const status = m.status as MilestoneStatus;
    const plannedEnd = day(m.planned_end);
    const shown: MilestoneShown = isDelayed({ status, plannedEnd }, today) ? 'DELAYED' : status;
    const pm: PipelineMilestone = {
      id: m.id, phaseId: m.phase_id, name: m.name, weight: Number(m.weight), proofRequired: m.proof_required, sortOrder: m.sort_order,
      plannedStart: day(m.planned_start), plannedEnd, revisedStart: day(m.revised_start), revisedEnd: day(m.revised_end), revisedReason: m.revised_reason,
      status, shown, label: MILESTONE_LABEL[shown], holdReason: m.hold_reason, startedAt: iso(m.started_at), doneAt: iso(m.done_at),
      gateOverrideReason: m.gate_override_reason, approvals,
      locked: status === 'NOT_STARTED' && blocking.length > 0,
      lockedBy: status === 'NOT_STARTED' && blocking.length ? `Waiting for ${blocking.map((a) => `${a.name} (${a.label.toLowerCase()})`).join(', ')}` : null,
      openDateRequest: reqMap.get(m.id) ?? null,
      publishedUpdates: updates.counts.get(m.id) ?? 0,
    };
    const list = byPhase.get(m.phase_id) ?? [];
    list.push(pm);
    byPhase.set(m.phase_id, list);
  }
  for (const pid of projectIds) {
    const ph: PipelinePhase[] = phases.rows.filter((p) => p.project_id === pid).map((p) => {
      const ms = byPhase.get(p.id) ?? [];
      return { id: p.id, name: p.name, sortOrder: p.sort_order, milestones: ms, done: ms.filter((m) => m.status === 'DONE').length, total: ms.length, stageNo: p.stage_no === null ? null : Number(p.stage_no) };
    });
    const all = ph.flatMap((p) => p.milestones);
    const groups = dev.rows.filter((d) => d.project_id === pid).map((d) => {
      const mine = ph.filter((p) => p.stageNo === Number(d.stage_no));
      return { stageNo: Number(d.stage_no), percent: Number(d.percent), targetDate: ymd(d.target_date), phases: mine, milestones: mine.flatMap((p) => p.milestones) };
    });
    const exactProgress = groups.length ? linkedProgress(groups) : progressPercent(all);
    const ci = ph.findIndex((p) => p.milestones.some((m) => m.status !== 'DONE'));
    const cur = ci >= 0 ? ph[ci] : null;
    const working = cur?.milestones.find((m) => m.status === 'IN_PROGRESS') ?? cur?.milestones.find((m) => m.status !== 'DONE') ?? null;
    out.set(pid, {
      projectId: pid, phases: ph, progress: Math.floor(exactProgress + 1e-9), exactProgress,
      development: groups.length ? groups.map((g) => ({ stageNo: g.stageNo, percent: g.percent, targetDate: g.targetDate, progress: progressPercent(g.milestones), phases: g.phases.map((p) => ({ id: p.id, name: p.name })) })) : null, milestones: all.length,
      done: all.filter((m) => m.status === 'DONE').length, inProgress: all.filter((m) => m.status === 'IN_PROGRESS').length,
      delayed: all.filter((m) => m.shown === 'DELAYED').length,
      current: cur ? { phaseIndex: ci + 1, phaseName: cur.name, milestoneName: working?.name ?? null } : null,
      lastUpdateAt: updates.last.get(pid) ?? null,
    });
  }
  return out;
}

export async function loadPipeline(db: Db, projectId: string, today: string): Promise<Pipeline> {
  return (await loadPipelines(db, [projectId], today)).get(projectId)!;
}

/** Published site updates per milestone and the latest one per project (IRM Phase 3 table; empty before it exists). */
async function publishedUpdateCounts(db: Db, projectIds: string[]): Promise<{ counts: Map<string, number>; last: Map<string, string> }> {
  const counts = new Map<string, number>();
  const last = new Map<string, string>();
  if (!(await db.query(`SELECT to_regclass('irm.site_updates') AS t`)).rows[0].t) return { counts, last };
  const { rows } = await db.query(
    `SELECT u.project_id, u.milestone_id, count(*)::int AS n, max(u.published_at) AS last FROM irm.site_updates u
      WHERE u.status = 'PUBLISHED' AND u.project_id = ANY($1::uuid[]) GROUP BY u.project_id, u.milestone_id`, [projectIds]);
  for (const r of rows) {
    if (r.milestone_id) counts.set(r.milestone_id, r.n);
    const l = iso(r.last) as string;
    if (!last.get(r.project_id) || l > last.get(r.project_id)!) last.set(r.project_id, l);
  }
  return { counts, last };
}
