'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { AdminShell } from '../../../../../components/AdminShell';
import { Field, FormModal, IrmTabs, IrmViewOnly, errFields, errText } from '../../../../../components/IrmStaff';
import { MaterialForm, QualityForm, RemoveMaterialDialog, StaffMaterialsList } from '../../../../../components/IrmMaterials';
import { PaymentLinkPanel } from '../../../../../components/IrmPaymentLink';
import { api } from '../../../../../lib/api';
import { PaymentLink, StaffMaterial, StaffMaterials, StaffMilestone, StaffProject, approvalBadge, day, milestoneBadge } from '../../../../../lib/irm';
import { BackLink } from '../../../../../components/BackLink';

type Phase = StaffProject['pipeline']['phases'][number];
type Dialog =
  | { kind: 'SETTINGS' }
  | { kind: 'PHASE'; phase?: Phase }
  | { kind: 'MILESTONE'; phase: Phase; m?: StaffMilestone }
  | { kind: 'STATUS'; m: StaffMilestone }
  | { kind: 'DATES'; m: StaffMilestone }
  | { kind: 'DECIDE'; m: StaffMilestone }
  | { kind: 'TEMPLATE' }
  | { kind: 'PM' }
  | { kind: 'MATERIAL' }
  | { kind: 'QUALITY' }
  | { kind: 'REMOVE_MATERIAL'; m: StaffMaterial }
  | null;
const STATUS_LABEL: Record<string, string> = { ACTIVE: 'Active', ON_HOLD: 'On hold', COMPLETED: 'Completed', CANCELLED: 'Cancelled' };

function useRun(onDone: () => void) {
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null); setFields({});
    try { await fn(); onDone(); } catch (e) { const f = errFields(e); setFields(f); if (!Object.keys(f).length) setError(errText(e)); } finally { setBusy(false); }
  }
  return { fields, error, busy, run };
}

function SettingsDialog({ v, onClose, onDone }: { v: StaffProject; onClose: () => void; onDone: () => void }) {
  const [radius, setRadius] = useState(String(v.project.radius));
  const [autoPublish, setAutoPublish] = useState(v.project.autoPublish);
  const [status, setStatus] = useState<string>(v.project.status);
  const [statusReason, setStatusReason] = useState(v.project.statusReason ?? '');
  const { fields, error, busy, run } = useRun(onDone);
  return (
    <FormModal title="Project settings" line={v.project.name} error={error} busy={busy} submitLabel="Save" onCancel={onClose}
      onSubmit={() => run(() => api(`/irm/admin/projects/${v.project.id}/settings`, { method: 'PUT', body: { radius, autoPublish, status, statusReason } }))}>
      <Field id="radius" label="Site radius for photos (metres)" error={fields.radius}><input id="radius" className="input" inputMode="numeric" value={radius} onChange={(e) => setRadius(e.target.value)} /></Field>
      <label className="check"><input type="checkbox" checked={autoPublish} onChange={(e) => setAutoPublish(e.target.checked)} /> Publish site updates without review</label>
      <Field id="status" label="Project status" error={fields.status}>
        <select id="status" className="input" value={status} onChange={(e) => setStatus(e.target.value)}>{Object.entries(STATUS_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </Field>
      {status !== 'ACTIVE' && <Field id="statusReason" label="Reason" error={fields.statusReason}><textarea id="statusReason" className="input" maxLength={300} value={statusReason} onChange={(e) => setStatusReason(e.target.value)} /></Field>}
      <p className="caption">The project pin is set in Projects (PRM): {v.project.latitude !== null ? `${v.project.latitude}, ${v.project.longitude}` : 'not set yet — site photos cannot be checked until it is'}.</p>
    </FormModal>
  );
}

function PhaseDialog({ v, phase, onClose, onDone }: { v: StaffProject; phase?: Phase; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(phase?.name ?? '');
  const { fields, error, busy, run } = useRun(onDone);
  return (
    <FormModal title={phase ? 'Rename phase' : 'Add phase'} error={error} busy={busy} submitLabel={phase ? 'Save' : 'Add phase'} onCancel={onClose}
      onSubmit={() => run(() => phase ? api(`/irm/admin/phases/${phase.id}`, { method: 'PATCH', body: { name } }) : api(`/irm/admin/projects/${v.project.id}/phases`, { method: 'POST', body: { name } }))}>
      <Field id="name" label="Phase name" error={fields.name}><input id="name" className="input" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
    </FormModal>
  );
}

function MilestoneDialog({ v, phase, m, onClose, onDone }: { v: StaffProject; phase: Phase; m?: StaffMilestone; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(m?.name ?? '');
  const [weight, setWeight] = useState(String(m?.weight ?? 1));
  const [plannedStart, setPlannedStart] = useState(m?.plannedStart ?? '');
  const [plannedEnd, setPlannedEnd] = useState(m?.plannedEnd ?? '');
  const [proofRequired, setProofRequired] = useState(m?.proofRequired ?? true);
  const [phaseId, setPhaseId] = useState(phase.id);
  const [approvalIds, setApprovalIds] = useState<string[]>(m?.approvals.map((a) => a.id) ?? []);
  const { fields, error, busy, run } = useRun(onDone);
  const body = { name, weight, plannedStart: plannedStart || null, plannedEnd: plannedEnd || null, proofRequired, approvalIds, ...(m && phaseId !== phase.id ? { phaseId } : {}) };
  return (
    <FormModal title={m ? 'Edit milestone' : `Add milestone to ${phase.name}`} error={error} busy={busy} submitLabel={m ? 'Save' : 'Add milestone'} onCancel={onClose}
      onSubmit={() => run(() => m ? api(`/irm/admin/milestones/${m.id}`, { method: 'PATCH', body }) : api(`/irm/admin/phases/${phase.id}/milestones`, { method: 'POST', body }))}>
      <Field id="name" label="Milestone name" error={fields.name}><input id="name" className="input" maxLength={160} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <div className="irm-grid2">
        <Field id="plannedStart" label="Planned start" optional error={fields.plannedStart}><input id="plannedStart" type="date" className="input" value={plannedStart} onChange={(e) => setPlannedStart(e.target.value)} /></Field>
        <Field id="plannedEnd" label="Planned end" optional error={fields.plannedEnd}><input id="plannedEnd" type="date" className="input" value={plannedEnd} onChange={(e) => setPlannedEnd(e.target.value)} /></Field>
      </div>
      <Field id="weight" label="Weight" error={fields.weight}>
        <input id="weight" className="input" inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value)} />
        <span className="caption">Bigger work counts more in the progress %. Most milestones are 1.</span>
      </Field>
      {m && (
        <Field id="phaseId" label="Phase" error={fields.phaseId}>
          <select id="phaseId" className="input" value={phaseId} onChange={(e) => setPhaseId(e.target.value)}>{v.pipeline.phases.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </Field>
      )}
      <label className="check"><input type="checkbox" checked={proofRequired} onChange={(e) => setProofRequired(e.target.checked)} /> Needs photo and video proof to be Done (untick for paperwork)</label>
      {v.approvals.length > 0 && (
        <fieldset className="field">
          <legend className="label">Waits for these approvals (optional)</legend>
          {v.approvals.map((a) => (
            <label key={a.id} className="check">
              <input type="checkbox" checked={approvalIds.includes(a.id)} onChange={(e) => setApprovalIds(e.target.checked ? [...approvalIds, a.id] : approvalIds.filter((x) => x !== a.id))} />
              {a.name} <span className={approvalBadge(a.status)}>{a.status === 'APPROVED' ? 'Approved' : 'Not approved yet'}</span>
            </label>
          ))}
          {fields.approvalIds && <span className="error" role="alert">{fields.approvalIds}</span>}
        </fieldset>
      )}
    </FormModal>
  );
}

function StatusDialog({ m, canSetUp, onClose, onDone }: { m: StaffMilestone; canSetUp: boolean; onClose: () => void; onDone: () => void }) {
  const [status, setStatus] = useState<string>(m.status === 'NOT_STARTED' ? 'IN_PROGRESS' : m.status);
  const [reason, setReason] = useState('');
  const [override, setOverride] = useState(false);
  const { fields, error, busy, run } = useRun(onDone);
  const options: Array<[string, string]> = canSetUp
    ? [['NOT_STARTED', 'Not started'], ['IN_PROGRESS', 'In progress'], ['DONE', 'Done'], ['ON_HOLD', 'On hold']]
    : [['IN_PROGRESS', 'In progress']];
  const gated = m.locked && status === 'IN_PROGRESS';
  return (
    <FormModal title="Change status" line={m.name} error={error || fields.status || null} busy={busy} submitLabel="Save" onCancel={onClose}
      onSubmit={() => run(() => api(`/irm/admin/milestones/${m.id}/status`, { method: 'POST', body: { status, reason, override } }))}>
      <Field id="st" label="Status"><select id="st" className="input" value={status} onChange={(e) => setStatus(e.target.value)}>{options.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      {status === 'DONE' && m.proofRequired && <div className="banner banner-warn">This milestone becomes Done when a site update with a photo and a video that marks it Done is published.</div>}
      {gated && (
        <div className="banner banner-warn">
          {m.lockedBy}.{canSetUp ? ' You can start it earlier with a reason; this is recorded in the audit log.' : ' Only Admin can start it earlier.'}
        </div>
      )}
      {gated && canSetUp && <label className="check"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> Start before the approval</label>}
      {(status === 'ON_HOLD' || (gated && override)) && (
        <Field id="reason" label={status === 'ON_HOLD' ? 'Why is it on hold? (investors see this)' : 'Why may work start before the approval?'} error={fields.reason}>
          <textarea id="reason" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      )}
    </FormModal>
  );
}

function DatesDialog({ m, onClose, onDone }: { m: StaffMilestone; onClose: () => void; onDone: () => void }) {
  const [proposedStart, setProposedStart] = useState('');
  const [proposedEnd, setProposedEnd] = useState(m.revisedEnd ?? m.plannedEnd ?? '');
  const [reason, setReason] = useState('');
  const { fields, error, busy, run } = useRun(onDone);
  return (
    <FormModal title="Propose new dates" line={`${m.name} · planned end ${day(m.plannedEnd)}`} error={error} busy={busy} submitLabel="Send to Admin" onCancel={onClose}
      onSubmit={() => run(() => api(`/irm/admin/milestones/${m.id}/date-requests`, { method: 'POST', body: { proposedStart: proposedStart || null, proposedEnd, reason } }))}>
      <div className="irm-grid2">
        <Field id="ps" label="New start" optional error={fields.proposedStart}><input id="ps" type="date" className="input" value={proposedStart} onChange={(e) => setProposedStart(e.target.value)} /></Field>
        <Field id="pe" label="New end" error={fields.proposedEnd}><input id="pe" type="date" className="input" value={proposedEnd} onChange={(e) => setProposedEnd(e.target.value)} /></Field>
      </div>
      <Field id="reason" label="Reason (investors see it if Admin accepts)" error={fields.reason}><textarea id="reason" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </FormModal>
  );
}

function DecideDialog({ m, onClose, onDone }: { m: StaffMilestone; onClose: () => void; onDone: () => void }) {
  const r = m.openDateRequest!;
  const [accept, setAccept] = useState(true);
  const [note, setNote] = useState('');
  const { fields, error, busy, run } = useRun(onDone);
  return (
    <FormModal title="New dates proposed" line={`${m.name} · by ${r.requestedBy}`} error={error} busy={busy} submitLabel={accept ? 'Accept and tell investors' : 'Decline'} danger={!accept} onCancel={onClose}
      onSubmit={() => run(() => api(`/irm/admin/date-requests/${r.id}/decision`, { method: 'POST', body: { accept, note } }))}>
      <dl className="irm-dl">
        <dt>Planned end</dt><dd>{day(m.plannedEnd)}</dd>
        <dt>Proposed</dt><dd>{r.proposedStart ? `${day(r.proposedStart)} to ` : ''}{day(r.proposedEnd)}</dd>
        <dt>Reason</dt><dd>{r.reason}</dd>
      </dl>
      <label className="check"><input type="radio" name="d" checked={accept} onChange={() => setAccept(true)} /> Accept: investors and the Growth Partner see the new date and reason</label>
      <label className="check"><input type="radio" name="d" checked={!accept} onChange={() => setAccept(false)} /> Decline: only the person who asked is told</label>
      {!accept && <Field id="note" label="Why declined" error={fields.note}><textarea id="note" className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>}
    </FormModal>
  );
}

function TemplateDialog({ v, onClose, onDone }: { v: StaffProject; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(`${v.project.name} template`);
  const { fields, error, busy, run } = useRun(onDone);
  return (
    <FormModal title="Save as template" line="Copies the phases, milestones, weights and approval links (not dates) so the next project can start from it." error={error} busy={busy} submitLabel="Save template" onCancel={onClose}
      onSubmit={() => run(() => api(`/irm/admin/projects/${v.project.id}/save-template`, { method: 'POST', body: { name } }))}>
      <Field id="tname" label="Template name" error={fields.name}><input id="tname" className="input" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
    </FormModal>
  );
}

type PmPick = { staffId: string; name: string; mobile: string | null; authenticatorReady: boolean };
function PmDialog({ v, onClose, onDone }: { v: StaffProject; onClose: () => void; onDone: () => void }) {
  const [list, setList] = useState<PmPick[] | null>(null);
  const [staffId, setStaffId] = useState('');
  const { fields, error, busy, run } = useRun(onDone);
  useEffect(() => { api<PmPick[]>('/irm/admin/project-managers').then(setList).catch(() => setList([])); }, []);
  const taken = new Set(v.projectManagers.map((m) => m.staffId));
  const free = (list ?? []).filter((m) => !taken.has(m.staffId));
  return (
    <FormModal title="Assign a Project Manager" line="They can post site updates for this project from their phone. Add a person as Project Manager (IRM) in Staff first." error={error} busy={busy} submitLabel="Assign" onCancel={onClose}
      onSubmit={() => run(() => api(`/irm/admin/projects/${v.project.id}/managers`, { method: 'POST', body: { staffId } }))}>
      {list && !free.length ? <p className="body-sm">No other Project Manager to assign. <Link className="link" href="/admin/staff">Add one in Staff</Link>.</p> : (
        <Field id="pm" label="Project Manager" error={fields.staffId}>
          <select id="pm" className="input" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">Choose…</option>
            {free.map((m) => <option key={m.staffId} value={m.staffId}>{m.name}{m.mobile ? ` · ${m.mobile}` : ''}{m.authenticatorReady ? '' : ' · authenticator not set up yet'}</option>)}
          </select>
        </Field>
      )}
    </FormModal>
  );
}

/** A02 Project setup: settings, the phase and milestone pipeline (edit, order, gate, status), date requests and approvals. */
function ProjectSetup({ permissions }: { permissions: string[] }) {
  const { id } = useParams<{ id: string }>();
  const [v, setV] = useState<StaffProject | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const canSetUp = permissions.includes('irm.project.setup');
  const canPost = permissions.includes('irm.update.post');
  const canTemplate = permissions.includes('irm.settings');
  const [link, setLink] = useState<PaymentLink | null>(null);
  const [mats, setMats] = useState<StaffMaterials | null>(null);
  const load = useCallback(() => {
    api<StaffProject>(`/irm/admin/projects/${id}`).then(setV).catch((e) => setErr(errText(e)));
    api<PaymentLink>(`/irm/admin/projects/${id}/payment-link`).then(setLink).catch(() => setLink(null));
    api<StaffMaterials>(`/irm/admin/projects/${id}/materials`).then(setMats).catch(() => setMats(null));
  }, [id]);
  useEffect(load, [load]);
  const done = (text: string) => () => { setDialog(null); setMsg(text); load(); };
  async function quick(path: string, method: string, body?: unknown) {
    setErr(''); setMsg('');
    try { await api(path, { method, body }); load(); } catch (e) { setErr(errText(e)); }
  }
  if (!v) return <>{<IrmTabs permissions={permissions} />}{err ? <div className="banner banner-error" role="alert">{err}</div> : <p className="body-sm">Loading…</p>}</>;
  const pl = v.pipeline;
  const requests = pl.phases.flatMap((p) => p.milestones.filter((m) => m.openDateRequest));
  const isOpen = (p: Phase, i: number) => open[p.id] ?? (i === (pl.current?.phaseIndex ?? 1) - 1 || pl.phases.length <= 3);
  return (
    <>
      <IrmTabs permissions={permissions} />
      <BackLink fallback="/admin/irm">Projects board</BackLink>
      <div className="prm-head">
        <div>
          <span className="eyebrow">{v.project.kindLabel}</span>
          <h1 className="h1">{v.project.name}</h1>
          <p className="body-sm">{v.project.location ?? ''}{v.project.status !== 'ACTIVE' ? ` · ${STATUS_LABEL[v.project.status]}: ${v.project.statusReason}` : ''} · site radius {v.project.radius} m · {v.project.autoPublish ? 'updates publish without review' : 'updates are checked before publishing'}</p>
          <p className="body-sm"><b>Template:</b> {v.project.templateName ?? 'None (built by hand)'}</p>
        </div>
        <div className="irm-actions">
          {canTemplate && <button className="btn btn-outline btn-sm" onClick={() => setDialog({ kind: 'TEMPLATE' })}>Save as template</button>}
          {canSetUp && <button className="btn btn-outline btn-sm" onClick={() => setDialog({ kind: 'SETTINGS' })}>Settings</button>}
        </div>
      </div>
      <IrmViewOnly permissions={permissions} />
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {msg && <div className="banner banner-info" role="status">{msg}</div>}
      <div className="kpis">
        <div className="kpi"><span>Progress</span><b>{pl.progress}%</b><small>{pl.done} of {pl.milestones} milestones done</small></div>
        <div className="kpi"><span>Now</span><b style={{ fontSize: 18 }}>{pl.current?.phaseName ?? '—'}</b><small>{pl.current?.milestoneName ?? ''}</small></div>
        <div className="kpi"><span>In progress</span><b>{pl.inProgress}</b></div>
        <div className="kpi"><span>Delayed</span><b style={{ color: pl.delayed ? 'var(--status-error)' : undefined }}>{pl.delayed}</b></div>
        <div className="kpi"><span>Approvals</span><b>{v.approvals.filter((a) => a.status === 'APPROVED' || a.status === 'NOT_REQUIRED').length} / {v.approvals.length}</b><small><Link className="link" href={`/admin/irm/approvals?projectId=${v.project.id}`}>Open approvals</Link></small></div>
      </div>
      {canSetUp && requests.map((m) => (
        <div key={m.id} className="banner banner-warn irm-risk">
          <span><b>New dates proposed:</b> {m.name}, end {day(m.plannedEnd)} → {day(m.openDateRequest!.proposedEnd)} by {m.openDateRequest!.requestedBy}. “{m.openDateRequest!.reason}”</span>
          <button className="btn btn-outline btn-sm" onClick={() => setDialog({ kind: 'DECIDE', m })}>Decide</button>
        </div>
      ))}
      {link && <PaymentLinkPanel projectId={v.project.id} link={link} canSetUp={canSetUp} canDates={permissions.includes('irm.dates.change')} onSaved={(m) => { setMsg(m); load(); }} />}
      <section className="panel">
        <div className="irm-risk">
          <h2 className="section-title">Phases and milestones</h2>
          {canSetUp && <button className="btn btn-outline btn-sm" onClick={() => setDialog({ kind: 'PHASE' })}>Add phase</button>}
        </div>
        {pl.phases.length === 0 && <p className="body-sm">No phases yet. {canSetUp ? 'Add the first phase.' : ''}</p>}
        {pl.phases.map((p, i) => (
          <div key={p.id} className="irm-phase">
            <div className="irm-phase-head">
              <button type="button" className="irm-phase-toggle" aria-expanded={isOpen(p, i)} onClick={() => setOpen({ ...open, [p.id]: !isOpen(p, i) })}>
                <span className="inv-num">{i + 1}</span><b>{p.name}</b><small className="caption">{p.done} of {p.total} done</small>
              </button>
              {canSetUp && (
                <span className="irm-actions">
                  <button className="btn btn-ghost btn-sm" aria-label={`Move ${p.name} up`} disabled={i === 0} onClick={() => quick(`/irm/admin/phases/${p.id}`, 'PATCH', { move: 'up' })}>↑</button>
                  <button className="btn btn-ghost btn-sm" aria-label={`Move ${p.name} down`} disabled={i === pl.phases.length - 1} onClick={() => quick(`/irm/admin/phases/${p.id}`, 'PATCH', { move: 'down' })}>↓</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: 'PHASE', phase: p })}>Rename</button>
                  {p.total === 0 && <button className="btn btn-ghost btn-sm" onClick={() => quick(`/irm/admin/phases/${p.id}`, 'DELETE')}>Remove</button>}
                  <button className="btn btn-outline btn-sm" onClick={() => setDialog({ kind: 'MILESTONE', phase: p })}>Milestone</button>
                </span>
              )}
            </div>
            {isOpen(p, i) && (
              <table className="list irm-ms">
                <thead><tr><th>Milestone</th><th>Weight</th><th>Needs approval</th><th>Planned</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {p.milestones.map((m, j) => (
                    <tr key={m.id}>
                      <td><b>{m.name}</b><br /><small className="caption">{m.proofRequired ? 'photo + video proof' : 'paperwork'}{m.publishedUpdates ? ` · ${m.publishedUpdates} updates` : ''}</small>
                        {m.gateOverrideReason && <><br /><small className="caption">Started before approval: {m.gateOverrideReason}</small></>}</td>
                      <td>{m.weight}</td>
                      <td>{m.approvals.length === 0 ? <span className="caption">No</span> : m.approvals.map((a) => <span key={a.id} className={approvalBadge(a.status)} title={a.label}>{a.status === 'APPROVED' || a.status === 'NOT_REQUIRED' ? '✓ ' : '🔒 '}{a.name}</span>)}</td>
                      <td>{m.plannedStart ? `${day(m.plannedStart, true)} – ` : ''}{day(m.plannedEnd, true)}
                        {m.revisedEnd && <><br /><small className="caption">revised to {day(m.revisedEnd, true)}</small></>}</td>
                      <td><span className={milestoneBadge(m.shown)}>{m.label}</span>{m.holdReason && <><br /><small className="caption">{m.holdReason}</small></>}</td>
                      <td className="irm-actions">
                        {(canSetUp || (canPost && m.status === 'NOT_STARTED')) && m.status !== 'DONE' && <button className="btn btn-outline btn-sm" onClick={() => setDialog({ kind: 'STATUS', m })}>Status</button>}
                        {canSetUp && m.status === 'DONE' && <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: 'STATUS', m })}>Status</button>}
                        {canPost && m.status !== 'DONE' && !m.openDateRequest && <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: 'DATES', m })}>New dates</button>}
                        {canSetUp && <>
                          <button className="btn btn-ghost btn-sm" aria-label={`Move ${m.name} up`} disabled={j === 0} onClick={() => quick(`/irm/admin/milestones/${m.id}`, 'PATCH', { move: 'up' })}>↑</button>
                          <button className="btn btn-ghost btn-sm" aria-label={`Move ${m.name} down`} disabled={j === p.milestones.length - 1} onClick={() => quick(`/irm/admin/milestones/${m.id}`, 'PATCH', { move: 'down' })}>↓</button>
                          <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: 'MILESTONE', phase: p, m })}>Edit</button>
                          {m.publishedUpdates === 0 && <button className="btn btn-ghost btn-sm" onClick={() => { if (confirm(`Remove “${m.name}”?`)) quick(`/irm/admin/milestones/${m.id}`, 'DELETE'); }}>Remove</button>}
                        </>}
                      </td>
                    </tr>
                  ))}
                  {p.milestones.length === 0 && <tr><td colSpan={6} className="caption">No milestones in this phase.</td></tr>}
                </tbody>
              </table>
            )}
          </div>
        ))}
      </section>
      {mats && (
        <section className="panel">
          <div className="inv-row"><h2 className="section-title">Materials and quality</h2>
            {canPost && <span className="irm-actions"><button className="btn btn-outline btn-sm" onClick={() => setDialog({ kind: 'MATERIAL' })}>Log material</button><button className="btn btn-outline btn-sm" onClick={() => setDialog({ kind: 'QUALITY' })}>Test result</button></span>}</div>
          <p className="body-sm">Investors see material, quantity, date and the site photo only. Supplier, invoice and notes stay inside SGK.</p>
          <StaffMaterialsList data={mats} canRemove={permissions.includes('irm.update.publish')} canEdit={canPost} onRemove={(m) => setDialog({ kind: 'REMOVE_MATERIAL', m })}
            onToggle={(q) => quick(`/irm/admin/quality-records/${q.id}`, 'PATCH', { investorVisible: !q.investorVisible })} />
        </section>
      )}
      <section className="panel">
        <div className="inv-row"><h2 className="section-title">Project managers</h2>{canSetUp && <button className="btn btn-outline btn-sm" onClick={() => setDialog({ kind: 'PM' })}>Assign</button>}</div>
        {v.projectManagers.length === 0 ? <p className="body-sm">No project manager on this project yet. Site updates need one.</p> : (
          <ul className="irm-plain">{v.projectManagers.map((m) => <li key={m.staffId}><b>{m.name}</b> · {m.mobile} · since {day(m.since.slice(0, 10))}
            {canSetUp && <> · <button type="button" className="link" onClick={() => { if (confirm(`Remove ${m.name} from ${v.project.name}? Their sent updates stay.`)) quick(`/irm/admin/projects/${v.project.id}/managers/${m.staffId}`, 'DELETE'); }}>Remove</button></>}</li>)}</ul>
        )}
      </section>
      {dialog?.kind === 'SETTINGS' && <SettingsDialog v={v} onClose={() => setDialog(null)} onDone={done('Settings saved.')} />}
      {dialog?.kind === 'PHASE' && <PhaseDialog v={v} phase={dialog.phase} onClose={() => setDialog(null)} onDone={done(dialog.phase ? 'Phase renamed.' : 'Phase added.')} />}
      {dialog?.kind === 'MILESTONE' && <MilestoneDialog v={v} phase={dialog.phase} m={dialog.m} onClose={() => setDialog(null)} onDone={done(dialog.m ? 'Milestone saved.' : 'Milestone added.')} />}
      {dialog?.kind === 'STATUS' && <StatusDialog m={dialog.m} canSetUp={canSetUp} onClose={() => setDialog(null)} onDone={done('Status saved.')} />}
      {dialog?.kind === 'DATES' && <DatesDialog m={dialog.m} onClose={() => setDialog(null)} onDone={done('New dates sent to Admin. Investors are told only if Admin accepts.')} />}
      {dialog?.kind === 'DECIDE' && <DecideDialog m={dialog.m} onClose={() => setDialog(null)} onDone={done('Decision saved.')} />}
      {dialog?.kind === 'MATERIAL' && <MaterialForm projectId={v.project.id} milestones={pl.phases.flatMap((p) => p.milestones)} onCancel={() => setDialog(null)} onSaved={done('Material logged. The site photo is taken from the Project Manager app; investors see the arrival once it has one.')} />}
      {dialog?.kind === 'QUALITY' && <QualityForm projectId={v.project.id} milestones={pl.phases.flatMap((p) => p.milestones)} onCancel={() => setDialog(null)} onSaved={done('Test result saved.')} />}
      {dialog?.kind === 'REMOVE_MATERIAL' && <RemoveMaterialDialog m={dialog.m} onCancel={() => setDialog(null)} onDone={done('Removed. Investors no longer see it.')} />}
      {dialog?.kind === 'PM' && <PmDialog v={v} onClose={() => setDialog(null)} onDone={done('Project Manager assigned. They were told.')} />}
      {dialog?.kind === 'TEMPLATE' && <TemplateDialog v={v} onClose={() => setDialog(null)} onDone={done('Saved as a template. Find it in IRM settings › Templates.')} />}
    </>
  );
}

export default function Page() {
  return <AdminShell need="irm.view">{(me) => <ProjectSetup permissions={me.permissions} />}</AdminShell>;
}
