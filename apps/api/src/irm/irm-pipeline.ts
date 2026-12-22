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
  const total = ms.reduce((a, m) => a + m.weight, 0);
  if (total <= 0) return 0;
  const got = ms.reduce((a, m) => a + (m.status === 'DONE' ? m.weight : m.status === 'IN_PROGRESS' ? m.weight / 2 : 0), 0);
  return Math.floor((got / total) * 100 + 1e-9);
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
export interface PipelinePhase { id: string; name: string; sortOrder: number; milestones: PipelineMilestone[]; done: number; total: number }
export interface Pipeline {
  projectId: string; phases: PipelinePhase[]; progress: number; milestones: number; done: number; inProgress: number; delayed: number;
  /** phaseIndex counts from 1 ("phase 2 of 7"). */
  current: { phaseIndex: number; phaseName: string; milestoneName: string | null } | null;
  lastUpdateAt: string | null;
}

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
const day = (v: unknown): string | null => (v ? ymd(v) : null);

/** Phases, milestones (with Delayed, locks and open date requests) and the progress % of one or more projects. */
export async function loadPipelines(db: Db, projectIds: string[], today: string): Promise<Map<string, Pipeline>> {
  const out = new Map<string, Pipeline>();
  if (!projectIds.length) return out;
  const [phases, milestones, links, requests, updates] = await Promise.all([
    db.query('SELECT id, project_id, name, sort_order FROM irm.phases WHERE project_id = ANY($1::uuid[]) ORDER BY sort_order, created_at', [projectIds]),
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
      return { id: p.id, name: p.name, sortOrder: p.sort_order, milestones: ms, done: ms.filter((m) => m.status === 'DONE').length, total: ms.length };
    });
    const all = ph.flatMap((p) => p.milestones);
    const ci = ph.findIndex((p) => p.milestones.some((m) => m.status !== 'DONE'));
    const cur = ci >= 0 ? ph[ci] : null;
    const working = cur?.milestones.find((m) => m.status === 'IN_PROGRESS') ?? cur?.milestones.find((m) => m.status !== 'DONE') ?? null;
    out.set(pid, {
      projectId: pid, phases: ph, progress: progressPercent(all), milestones: all.length,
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
