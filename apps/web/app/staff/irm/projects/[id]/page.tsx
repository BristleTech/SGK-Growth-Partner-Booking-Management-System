'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ApprovalDialog } from '../../../../../components/IrmApprovalDialog';
import { Field, FormModal, errFields, errText } from '../../../../../components/IrmStaff';
import { DevelopmentTargets } from '../../../../../components/IrmPaymentLink';
import { PageLoading } from '../../../../../components/PageLoading';
import { PmShell } from '../../../../../components/PmShell';
import { api } from '../../../../../lib/api';
import { PmSite, StaffApproval, StaffMilestone, approvalBadge, day, milestoneBadge } from '../../../../../lib/irm';
import { BackLink } from '../../../../../components/BackLink';

type Tab = 'milestones' | 'approvals';

function DatesDialog({ m, onClose, onDone }: { m: StaffMilestone; onClose: () => void; onDone: () => void }) {
  const [proposedEnd, setProposedEnd] = useState(m.revisedEnd ?? m.plannedEnd ?? '');
  const [reason, setReason] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true); setError(null); setFields({});
    try { await api(`/irm/admin/milestones/${m.id}/date-requests`, { method: 'POST', body: { proposedEnd, reason } }); onDone(); } catch (e) { const f = errFields(e); setFields(f); if (!Object.keys(f).length) setError(errText(e)); } finally { setBusy(false); }
  }
  return (
    <FormModal title="Propose new dates" line={`${m.name} · planned end ${day(m.plannedEnd)}`} error={error} busy={busy} submitLabel="Send to Admin" onCancel={onClose} onSubmit={submit}>
      <Field id="pe" label="New end date" error={fields.proposedEnd}><input id="pe" type="date" className="input" value={proposedEnd} onChange={(e) => setProposedEnd(e.target.value)} /></Field>
      <Field id="reason" label="Reason" error={fields.reason}><textarea id="reason" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <p className="caption">Investors are told only if Admin accepts.</p>
    </FormModal>
  );
}

/** M02: one site for the PM: milestones (post update, propose dates, locked ones) and approvals. */
function Site() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [s, setS] = useState<PmSite | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [tab, setTab] = useState<Tab>('milestones');
  const [dates, setDates] = useState<StaffMilestone | null>(null);
  const [approval, setApproval] = useState<StaffApproval | null>(null);
  const [approvals, setApprovals] = useState<StaffApproval[]>([]);
  const load = useCallback(() => {
    api<PmSite>(`/irm/pm/projects/${id}`).then(setS).catch(() => setErr('This site is not assigned to you.'));
    api<{ approvals: StaffApproval[] }>(`/irm/admin/approvals?projectId=${id}`).then((r) => setApprovals(r.approvals)).catch(() => undefined);
  }, [id]);
  useEffect(load, [load]);
  async function post(m: StaffMilestone) {
    setErr('');
    try {
      const r = await api<{ id: string }>('/irm/admin/updates', { method: 'POST', body: { milestoneId: m.id } });
      // M02 → M03: Camera or Gallery is asked straight away; closing it leaves the PM on M04 with the form.
      router.push(`/staff/irm/updates/${r.id}?camera=1`);
    } catch (e) { setErr(errText(e)); }
  }
  if (!s) return err ? <div className="banner banner-error">{err}</div> : <PageLoading />;
  const pl = s.pipeline;
  const cur = (pl.current?.phaseIndex ?? 1) - 1;
  const draftFor = (mid: string) => s.updates.find((u) => u.milestoneId === mid && (u.status === 'DRAFT' || u.status === 'SENT_BACK'));
  const waitingFor = (mid: string) => s.updates.find((u) => u.milestoneId === mid && u.status === 'WAITING');
  return (
    <>
      <BackLink fallback="/staff/irm">My sites</BackLink>
      <div><small className="inv-type">{s.project.location ?? ''}</small><h1 className="inv-h2">{s.project.name}</h1><small className="caption">{pl.progress}% · {pl.done} of {pl.milestones} done{pl.delayed ? ` · ${pl.delayed} delayed` : ''}</small></div>
      {s.project.latitude === null && <div className="banner banner-warn">The site pin is not set yet. You can still post photos; Admin sees their GPS but not the distance from the site.</div>}
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {msg && <div className="banner banner-info" role="status">{msg}</div>}
      <div className="inv-pills" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'milestones'} className={tab === 'milestones' ? 'on' : ''} onClick={() => setTab('milestones')}>Milestones</button>
        <Link href={`/staff/irm/projects/${id}/materials`} role="tab" aria-selected={false}>Materials</Link>
        <button type="button" role="tab" aria-selected={tab === 'approvals'} className={tab === 'approvals' ? 'on' : ''} onClick={() => setTab('approvals')}>Approvals</button>
      </div>
      {tab === 'milestones' && (
      <div className={`inv-split${pl.development ? ' has-aside' : ''}`}>
      {pl.development && <div className="inv-aside"><DevelopmentTargets development={pl.development} /></div>}
      <div className="inv-body">
      {pl.phases.map((ph, i) => (
        <details key={ph.id} className="inv-card" open={i === cur}>
          <summary className="inv-row"><b>{i + 1}. {ph.name}</b><small className="caption">{ph.done}/{ph.total}</small></summary>
          {ph.milestones.map((m) => {
            const draft = draftFor(m.id);
            const sent = waitingFor(m.id);
            return (
              <div key={m.id} className="inv-li col">
                <div className="inv-row"><b>{m.name}</b><span className={m.locked ? 'badge badge-neutral' : milestoneBadge(m.shown)}>{m.locked ? 'Locked' : m.label}</span></div>
                {m.locked ? <small className="caption">{m.lockedBy}</small> : (
                  <small className="caption">
                    {m.openDateRequest ? `Was ${day(m.plannedEnd, true)} · proposed ${day(m.openDateRequest.proposedEnd, true)} (waiting Admin)` : m.revisedEnd ? `Revised end ${day(m.revisedEnd, true)}` : m.plannedEnd ? `Planned end ${day(m.plannedEnd, true)}` : 'No dates yet'}
                    {sent ? ' · update waiting for Admin' : ''}
                  </small>
                )}
                {!m.locked && m.status !== 'DONE' && (
                  <div className="irm-actions" style={{ justifyContent: 'flex-start' }}>
                    {m.proofRequired && <button type="button" className="btn btn-primary btn-sm" onClick={() => (draft ? router.push(`/staff/irm/updates/${draft.id}${draft.status === 'SENT_BACK' ? '?camera=1' : ''}`) : post(m))}>{draft ? (draft.status === 'SENT_BACK' ? 'Re-shoot' : 'Continue update') : 'Post update'}</button>}
                    {!m.openDateRequest && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDates(m)}>Propose new dates</button>}
                  </div>
                )}
              </div>
            );
          })}
        </details>
      ))}
      </div>
      </div>
      )}
      {tab === 'approvals' && (
        <div className="inv-card inv-list two">
          {approvals.map((a) => (
            <div key={a.id} className="inv-li col">
              <div className="inv-row"><b>{a.name}</b><span className={approvalBadge(a.status)}>{a.statusLabel}</span></div>
              <small className="caption">{a.authority ?? ''}{a.expectedOn && a.status !== 'APPROVED' ? ` · expected ${day(a.expectedOn, true)}` : ''}{a.late ? ' · late' : ''}</small>
              <button type="button" className="btn btn-outline btn-sm" style={{ justifySelf: 'start' }} onClick={() => setApproval(a)}>Update</button>
            </div>
          ))}
          {approvals.length === 0 && <p className="inv-text">No approvals on this project.</p>}
          <p className="caption">Admin checks changes before they unlock milestones.</p>
        </div>
      )}
      {dates && <DatesDialog m={dates} onClose={() => setDates(null)} onDone={() => { setDates(null); setMsg('New dates sent to Admin.'); load(); }} />}
      {approval && <ApprovalDialog a={approval} projects={[]} projectId={id} canApprove={false} onClose={() => setApproval(null)} onDone={() => { setApproval(null); setMsg('Approval saved.'); load(); }} />}
    </>
  );
}

export default function Page() {
  return <PmShell>{() => <Site />}</PmShell>;
}
