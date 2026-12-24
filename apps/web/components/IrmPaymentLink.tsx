'use client';
import { useState } from 'react';
import { api } from '../lib/api';
import { PaymentLink, StaffPipeline, day, inr } from '../lib/irm';
import { Field, FormModal, errFields, errText } from './IrmStaff';
import { TableScroll } from './TableScroll';

type LinkStage = PaymentLink['stages'][number];

/** Runs a save and keeps its errors: field errors next to the fields, anything else as one message. */
function useSave(onDone: (r: unknown) => void) {
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null); setFields({});
    try { onDone(await fn()); } catch (e) { const f = errFields(e); setFields(f); if (!Object.keys(f).length) setError(errText(e)); } finally { setBusy(false); }
  }
  return { fields, error, busy, run };
}

/** Groups the project's phases into development phases (one per payment phase) and sets each target date. */
function LinkDialog({ projectId, link, onClose, onDone }: { projectId: string; link: PaymentLink; onClose: () => void; onDone: (msg: string) => void }) {
  const s = link.suggestion;
  const [groups, setGroups] = useState<Record<string, number>>(Object.fromEntries(s.phases.map((p) => [p.id, p.stageNo])));
  const [targets, setTargets] = useState<Record<number, string>>(Object.fromEntries(s.stages.map((x) => [x.stageNo, x.targetDate ?? ''])));
  const { fields, error, busy, run } = useSave(() => onDone('Development phases saved. Payment dates are not changed.'));
  return (
    <FormModal title="Development phases" line="Each development phase goes with one payment phase and counts for the same % of the project." error={error ?? fields.phases ?? null} busy={busy}
      submitLabel={link.linked ? 'Save' : 'Link work to payments'} onCancel={onClose}
      onSubmit={() => run(() => api(`/irm/admin/projects/${projectId}/payment-link`, { method: 'PUT', body: { phases: groups, targets } }))}>
      <b>1. Target date of each development phase</b>
      <div className="irm-grid2">
        {s.stages.map((x) => (
          <Field key={x.stageNo} id={`t${x.stageNo}`} label={`Development phase ${x.stageNo} (${x.percent}%)`} error={fields[`targets.${x.stageNo}`]}>
            <input id={`t${x.stageNo}`} type="date" className="input" value={targets[x.stageNo]} onChange={(e) => setTargets({ ...targets, [x.stageNo]: e.target.value })} />
          </Field>
        ))}
      </div>
      <b>2. Which work belongs to which development phase</b>
      {s.phases.map((p, i) => (
        <Field key={p.id} id={`g${p.id}`} label={`${i + 1}. ${p.name}`} error={fields[`phases.${p.id}`]}>
          <select id={`g${p.id}`} className="input" value={groups[p.id]} onChange={(e) => setGroups({ ...groups, [p.id]: Number(e.target.value) })}>
            {s.stages.map((x) => <option key={x.stageNo} value={x.stageNo}>Development phase {x.stageNo}</option>)}
          </select>
        </Field>
      ))}
      <p className="caption">Saving can change the progress % that investors see, because it now follows the payment phases. If work has already passed a reminder point, that reminder goes out at the next 9 AM.</p>
    </FormModal>
  );
}

/** Moves one payment phase for everyone in the project who has not fully paid it. */
function MoveDialog({ projectId, s, onClose, onDone }: { projectId: string; s: LinkStage; onClose: () => void; onDone: (msg: string) => void }) {
  const p = s.payment!;
  const [newDueDate, setDue] = useState(p.dueDate ?? '');
  const [newEndDate, setEnd] = useState(p.endDate ?? '');
  const [reason, setReason] = useState('');
  const { fields, error, busy, run } = useSave((r) => {
    const n = (r as { investors: number }).investors;
    onDone(n ? `Phase ${s.stageNo} dates moved. ${n} investor${n === 1 ? '' : 's'} and their Growth Partners were told.` : `Phase ${s.stageNo} dates moved for new investments. No investor was affected.`);
  });
  const open = p.investors - p.paidInvestors;
  return (
    <FormModal title={`Move phase ${s.stageNo} payment dates`} line={`Changes the dates for ${open} investor${open === 1 ? '' : 's'} who still owe, and for new investments. Investors marked Defaulted keep their dates.`}
      error={error} busy={busy} submitLabel="Move and tell everyone" onCancel={onClose}
      onSubmit={() => run(() => api(`/irm/admin/projects/${projectId}/stages/${s.stageNo}/dates`, { method: 'POST', body: { newDueDate, newEndDate, reason } }))}>
      <div className="irm-grid2">
        <Field id="mDue" label="New due date" error={fields.newDueDate}><input id="mDue" type="date" className="input" value={newDueDate} onChange={(e) => setDue(e.target.value)} /></Field>
        <Field id="mEnd" label="New last date" error={fields.newEndDate}><input id="mEnd" type="date" className="input" min={newDueDate} value={newEndDate} onChange={(e) => setEnd(e.target.value)} /></Field>
      </div>
      {p.suggestedDue && p.suggestedDue !== newDueDate && <p className="caption">Development phase {s.stageNo - 1} is planned to finish on {day(p.suggestedDue)}. <button type="button" className="link" onClick={() => setDue(p.suggestedDue!)}>Use this as the due date</button></p>}
      <Field id="mReason" label="Why? (kept in the audit log)" error={fields.reason}><textarea id="mReason" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </FormModal>
  );
}

/** A02: development phases and payment phases side by side, with warnings for Admin. Work is never stopped by a payment. */
export function PaymentLinkPanel({ projectId, link, canSetUp, canDates, onSaved }: { projectId: string; link: PaymentLink; canSetUp: boolean; canDates: boolean; onSaved: (msg: string) => void }) {
  const [dialog, setDialog] = useState<{ kind: 'LINK' } | { kind: 'MOVE'; s: LinkStage } | null>(null);
  const [err, setErr] = useState('');
  const name = (id: string) => link.suggestion.phases.find((p) => p.id === id)?.name ?? '';
  const done = (msg: string) => { setDialog(null); onSaved(msg); };
  async function unlink() {
    if (!confirm('Stop linking work to payments? Reminders then go out by date only. Payment dates stay as they are.')) return;
    setErr('');
    try { await api(`/irm/admin/projects/${projectId}/payment-link`, { method: 'PUT', body: { unlink: true } }); done('Work is no longer linked to payments.'); } catch (e) { setErr(errText(e)); }
  }
  if (!link.stages.length) return null;
  return (
    <section className="panel" aria-labelledby="link-title">
      <div className="irm-risk">
        <h2 id="link-title" className="section-title">Development and payment phases</h2>
        {canSetUp && (
          <span className="irm-actions">
            {link.linked && <button className="btn btn-ghost btn-sm" onClick={unlink}>Stop linking</button>}
            <button className={`btn btn-sm ${link.linked ? 'btn-outline' : 'btn-primary'}`} onClick={() => setDialog({ kind: 'LINK' })}>{link.linked ? 'Edit development phases' : 'Link work to payments'}</button>
          </span>
        )}
      </div>
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {!link.linked && <p className="body-sm">Work and payments are not linked yet, so payment reminders go out by date only. Link them to remind investors of the next payment when the work reaches a point.</p>}
      {link.needsReview && <div className="banner banner-warn">The payment phases or the project steps changed since these were linked. Open “Edit development phases” and save them again.</div>}
      {link.stages.filter((s) => s.payment?.warning).map((s) => (
        <div key={s.stageNo} className="banner banner-warn irm-risk">
          {s.payment!.warning === 'UNPAID'
            ? <span><b>Phase {s.stageNo} is not fully paid.</b> Work is {link.progress}% done and {s.payment!.investors - s.payment!.paidInvestors} of {s.payment!.investors} investors still owe {inr(s.payment!.unpaid)}. Work is not stopped.</span>
            : <span><b>Work is behind the phase {s.stageNo} payment.</b> It is due on {day(s.payment!.dueDate)}, but work is {link.progress}% done (reminder point {s.remindAt}%). Move the date if investors should wait.</span>}
          {canDates && <button className="btn btn-outline btn-sm" onClick={() => setDialog({ kind: 'MOVE', s })}>Move dates</button>}
        </div>
      ))}
      <TableScroll label="Development and payment phases">
        <table className="list">
          <thead><tr><th>Phase</th>{link.linked && <><th>Development</th><th>Target date</th><th>Reminder</th></>}<th>Payment due / last date</th><th>Paid</th><th /></tr></thead>
          <tbody>
            {link.stages.map((s) => (
              <tr key={s.stageNo}>
                <td><b>Phase {s.stageNo}</b> · {s.percent}%</td>
                {link.linked && <>
                  <td>{s.progress}% done<br /><small className="caption">{s.phaseIds.map(name).join(', ')}</small></td>
                  <td>{day(s.targetDate, true)}</td>
                  <td>{s.remindAt === null ? 'By date' : `When work reaches ${s.remindAt}%`}</td>
                </>}
                <td>{s.payment ? <>{day(s.payment.dueDate, true)}{s.payment.lastDueDate !== s.payment.dueDate ? ` to ${day(s.payment.lastDueDate, true)}` : ''} / {day(s.payment.endDate, true)}</> : '—'}</td>
                <td>{s.payment ? s.payment.investors ? <>{s.payment.paidInvestors} of {s.payment.investors}<br /><small className="caption">{s.payment.unpaid ? `${inr(s.payment.unpaid)} open` : 'all paid'}</small></> : 'No investors yet' : '—'}</td>
                <td className="irm-actions">{canDates && s.payment && (s.payment.investors === 0 || s.payment.paidInvestors < s.payment.investors) && <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: 'MOVE', s })}>Move dates</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      {dialog?.kind === 'LINK' && <LinkDialog projectId={projectId} link={link} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'MOVE' && <MoveDialog projectId={projectId} s={dialog.s} onClose={() => setDialog(null)} onDone={done} />}
    </section>
  );
}

/** M02: the target date of each development phase for the Project Manager (no money). */
export function DevelopmentTargets({ development }: { development: NonNullable<StaffPipeline['development']> }) {
  return (
    <div className="inv-card inv-list">
      <b className="inv-h3">Development phases</b>
      {development.map((d) => (
        <div key={d.stageNo} className="inv-li col">
          <div className="inv-row"><b>Phase {d.stageNo} · {d.percent}%</b><span>{d.progress}% done</span></div>
          <small className="caption">Target {day(d.targetDate)} · {d.phases.map((p) => p.name).join(', ')}</small>
        </div>
      ))}
    </div>
  );
}
