'use client';
import { ReactNode, useState } from 'react';
import { api, apiForm } from '../lib/api';
import { inr } from '../lib/prm';
import { fmtDate } from '../lib/labels';
import {
  CO_KYC_FILE, NOMINEE_KYC_FILE, ClosingPart, CoInvestor, CommissionLines, InvReturn, Investment, MODES, MarkStep, MoneyStatus, PURPOSE_LABEL, PartnerClosing, RETURN_TONE, STAGE_TONE,
  ScheduleReturn, ScheduleStage, StaffClosing, errorText, fmtDay, fmtWhen, todayIst,
} from '../lib/prm-closing';
import { MaskedAadhaar } from './PrmFiles';

type Open = (f: { id: string; name: string; label: string }) => void;
const KYC_TONE: Record<string, [string, string]> = {
  VERIFIED: ['badge-ok', 'Verified'], REJECTED: ['badge-bad', 'Rejected'], PENDING: ['badge-pending', 'To check'], MISSING: ['badge-neutral', 'Missing'],
};

// =====================================================================================================================
// Shared pieces
// =====================================================================================================================

/** "Payment terms" link: opens the project's payment clause and T&C. */
export function PaymentTerms({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="link" onClick={() => setOpen(true)}>Payment terms</button>
      {open && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="pt-title" onClick={() => setOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2 id="pt-title" className="section-title">Payment terms and conditions</h2>
            <p className="body-sm prm-pre">{text}</p>
            <div className="row"><button className="btn btn-outline" onClick={() => setOpen(false)}>Close</button></div>
          </div>
        </div>
      )}
    </>
  );
}

/** The visit card: SGK office with address and map, or the Sub-Registrar office by name only. */
export function VisitCard({ a, title }: { a: ClosingPart['appointments'][number]; title?: string }) {
  return (
    <div className="prm-visit">
      <b>{title ?? PURPOSE_LABEL[a.purpose]}</b>
      <span>{fmtWhen(a.visitAt)}</span>
      {a.placeType === 'SGK_OFFICE' ? (
        <span className="body-sm">{a.officeName} · {a.address}{a.mapUrl && <> · <a className="link" href={a.mapUrl} target="_blank" rel="noreferrer">Map</a></>}</span>
      ) : <span className="body-sm">Sub-Registrar office: {a.subRegistrarName}</span>}
      {(a.contactName || a.contactPhone) && <span className="help">Contact: {[a.contactName, a.contactPhone].filter(Boolean).join(' · ')}</span>}
      {a.note && <span className="help">{a.note}</span>}
    </div>
  );
}

/** Every line is paid and all the money behind the commission is in: the date of the last payout. */
function allPaidOn(c: CommissionLines): string | null {
  const full = c.lines.some((l) => l.wholeDeal) || (c.progress.total !== null && (c.progress.received ?? 0) >= c.progress.total - 0.005);
  if (!c.lines.length || c.totals.due > 0 || !full) return null;
  return c.lines.map((l) => l.paidOn ?? '').sort().at(-1) || null;
}

/**
 * Commission, one row per investor phase payment SGK received (19 Dec 2026): the GPL partner earns on the land part of
 * each payment, the GPI partner on each of their own payments. Each row is paid on its own date with its own UTR.
 */
function CommissionCard({ c, dealType, title = 'Commission' }: { c: CommissionLines; dealType: string; title?: string }) {
  const p = c.progress;
  const left = p.total !== null ? Math.max(0, p.total - (p.received ?? 0)) : null;
  return (
    <section className="panel">
      <div className="prm-card-top">
        <h2 className="section-title">{title}</h2>
        {c.lines.length > 0 && <span className={`badge ${c.totals.due > 0 ? 'badge-pending' : 'badge-ok'}`}>{c.totals.due > 0 ? `${inr(c.totals.due)} due` : 'All paid'}</span>}
      </div>
      <p className="help">
        {dealType === 'GPL'
          ? `Earned as investors pay for this land${p.projectName ? ` (project ${p.projectName})` : ''}: your rate on each payment, up to the final land price.`
          : 'Earned on each phase payment SGK receives on this investment.'}
        {p.total !== null && <> {inr(p.received ?? 0)} of {inr(p.total)} received{left ? `; ${inr(left)} still to come` : ''}.</>}
      </p>
      {c.lines.length === 0 ? <p className="body-sm">No payment received yet, so no commission is due yet.</p> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Phase</th><th>Received</th><th>On</th><th>Gross</th><th>TDS</th><th>Net</th><th>Status</th></tr></thead>
            <tbody>
              {c.lines.map((l) => (
                <tr key={l.id}>
                  <td>{l.wholeDeal ? 'Whole deal' : `Phase ${l.stageNo}`}{l.fromDealCode ? <small className="help"> · {l.fromDealCode}</small> : null}</td>
                  <td>{fmtDay(l.receivedOn)}</td>
                  <td>{inr(l.base)} × {l.ratePercent}%</td>
                  <td>{inr(l.gross)}</td>
                  <td>− {inr(l.tds)}</td>
                  <td><b>{inr(l.net)}</b></td>
                  <td>{l.status === 'PAID'
                    ? <span className="badge badge-ok" title={`UTR ${l.utr}${l.accountLast4 ? ` · A/c XXXX${l.accountLast4}` : ''}`}>Paid {fmtDay(l.paidOn)}</span>
                    : <span className="badge badge-pending">Due</span>}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td colSpan={5}>Total after TDS ({c.lines[0].tdsPercent}%)</td><td><b>{inr(c.totals.net)}</b></td><td>{inr(c.totals.paid)} paid</td></tr></tfoot>
          </table>
        </div>
      )}
    </section>
  );
}

const STEP_NAME: Record<MarkStep, string> = { ADVANCE: 'Advance', REGISTRATION: 'Registration', AGREEMENT: 'Agreement', CLOSE: 'Account entry and close', PAYOUT: 'Commission paid' };

/**
 * The physical steps after approval, each with an icon: ✓ done, ✗ failed, ⏸ on hold, ○ waiting.
 * Staff who record a step pick its icon: ✓ opens the record form, ✗ / ⏸ ask for a note (and optional proof image).
 */
function PhysicalStages({ id, d, dealType, onOpen, canMark, run }: {
  id?: string; d: ClosingPart; dealType: string; onOpen?: Open; canMark?: Partial<Record<MarkStep, boolean>>;
  run?: (fn: () => Promise<unknown>, done: string) => Promise<boolean>;
}) {
  const [marking, setMarking] = useState<{ step: MarkStep; mark: 'FAILED' | 'HOLD' } | null>(null);
  const [note, setNote] = useState('');
  const [proof, setProof] = useState<File | null>(null);
  const adv = d.payments.find((p) => p.kind === 'ADVANCE');
  const steps: Array<{ step: MarkStep; on: string | null; extra: string }> = [
    ...(dealType === 'GPL' ? [
      { step: 'ADVANCE' as const, on: adv ? fmtDay(adv.paidOn) : null, extra: adv ? `${inr(adv.amount)} · ${adv.mode}` : '' },
      { step: 'REGISTRATION' as const, on: d.milestones.REGISTRATION ? fmtDay(d.milestones.REGISTRATION.doneOn) : null, extra: d.milestones.REGISTRATION?.reference ?? '' },
    ] : []),
    { step: 'AGREEMENT', on: d.milestones.AGREEMENT ? fmtDay(d.milestones.AGREEMENT.doneOn) : null, extra: '' },
    { step: 'CLOSE', on: d.closedAt ? fmtDay(d.closedAt.slice(0, 10)) : null, extra: d.finalAmount ? `Final ${inr(d.finalAmount)}` : '' },
    { step: 'PAYOUT', on: allPaidOn(d.commissionLines) ? fmtDay(allPaidOn(d.commissionLines)) : null,
      extra: d.commissionLines.lines.length ? `${inr(d.commissionLines.totals.paid)} of ${inr(d.commissionLines.totals.net)} paid so far` : '' },
  ];
  async function save(clear?: MarkStep) {
    if (!run || !id) return;
    const fd = new FormData();
    if (clear) { fd.append('step', clear); fd.append('mark', 'CLEAR'); } else if (marking) {
      fd.append('step', marking.step); fd.append('mark', marking.mark); fd.append('note', note.trim());
      if (proof) fd.append('proof', proof);
    }
    if (await run(() => apiForm(`/prm/admin/deals/${id}/stage-mark`, fd), clear ? 'Step back in progress.' : marking?.mark === 'HOLD' ? 'Step put on hold; the partner is told.' : 'Step marked failed; the partner is told.')) {
      setMarking(null); setNote(''); setProof(null);
    }
  }
  return (
    <ul className="checks prm-steps">
      {steps.map(({ step, on, extra }) => {
        const m = d.marks?.[step];
        const current = d.currentStep === step;
        const icon = on ? '✓' : m?.mark === 'FAILED' ? '✗' : m?.mark === 'HOLD' ? '⏸' : '○';
        const cls = on ? 'is-ok' : m?.mark === 'FAILED' ? 'is-bad' : m?.mark === 'HOLD' ? 'is-hold' : current ? 'is-now' : '';
        const word = on ? on : m ? (m.mark === 'HOLD' ? 'On hold' : 'Failed') : current ? 'In progress' : '';
        return (
          <li key={step} className={cls}>
            <span><span className="prm-step-icon" aria-hidden="true">{icon}</span> {STEP_NAME[step]}{word ? ` · ${word}` : ''}</span>
            {extra && <small>{extra}</small>}
            {m && !on && <small>{m.note}{m.proofFileId && onOpen && <> · <button className="link" onClick={() => onOpen({ id: m.proofFileId!, name: '', label: `${STEP_NAME[step]}: proof` })}>Proof</button></>}</small>}
            {current && !on && canMark?.[step] && (
              <div className="prm-mark-btns" role="group" aria-label={`Mark ${STEP_NAME[step]}`}>
                <a className="btn btn-sm btn-outline prm-mark-ok" href={`#rec-${step}`} title="Done: record it">✓ Done</a>
                <button className={`btn btn-sm btn-outline prm-mark-bad${m?.mark === 'FAILED' ? ' is-on' : ''}`} title="Failed" onClick={() => { setMarking({ step, mark: 'FAILED' }); setNote(m?.note ?? ''); }}>✗ Failed</button>
                <button className={`btn btn-sm btn-outline prm-mark-hold${m?.mark === 'HOLD' ? ' is-on' : ''}`} title="On hold" onClick={() => { setMarking({ step, mark: 'HOLD' }); setNote(m?.note ?? ''); }}>⏸ On hold</button>
                {m && <button className="btn btn-sm btn-ghost" onClick={() => save(step)}>Resume</button>}
              </div>
            )}
            {marking?.step === step && (
              <div className="form prm-inline-form">
                <input className="input" aria-label="What happened" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)}
                  placeholder={marking.mark === 'HOLD' ? 'Why is it on hold? (the partner sees this)' : 'What went wrong? (the partner sees this)'} />
                <label className="field"><span className="label">Proof / status image (optional)</span><input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setProof(e.target.files?.[0] ?? null)} /></label>
                <div className="row-actions">
                  <button className={`btn btn-sm ${marking.mark === 'FAILED' ? 'btn-danger' : 'btn-primary'}`} disabled={!note.trim()} onClick={() => save()}>{marking.mark === 'FAILED' ? 'Mark failed' : 'Put on hold'}</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setMarking(null)}>Cancel</button>
                </div>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Status of a recorded payment (Success / Failed / On hold) with its note and proof. */
function MoneyNote({ p, onOpen, label }: { p?: MoneyStatus | null; onOpen?: Open; label: string }) {
  if (!p || (p.status === 'SUCCESS' && !p.proofFileId)) return null;
  return (
    <span className="help prm-money-note">
      {p.status !== 'SUCCESS' && <> {p.note}</>}
      {p.proofFileId && onOpen && <> · <button className="link" onClick={() => onOpen({ id: p.proofFileId!, name: '', label: `${label}: proof` })}>{p.status === 'SUCCESS' ? 'Receipt' : 'Proof'}</button></>}
    </span>
  );
}

// =====================================================================================================================
// Partner
// =====================================================================================================================

/** Go-ahead card, office-visit banner, physical stages and commission on the partner's project screen. */
export function PartnerClosingPanels({ id, d, dealType, onDone, onError, onOpen }: { id: string; d: PartnerClosing; dealType: string; onDone: () => void; onError: (t: string) => void; onOpen?: Open }) {
  const [busy, setBusy] = useState(false);
  async function confirm() {
    setBusy(true);
    try {
      await api(`/prm/deals/${id}/confirm`, { method: 'POST' });
      onDone();
    } catch (e) {
      onError(errorText(e, 'Could not confirm.'));
    } finally {
      setBusy(false);
    }
  }
  const started = !!d.goAhead;
  return (
    <>
      {d.canConfirm && d.goAhead && (
        <section className="panel prm-action">
          <b>SGK approved your project</b>
          {d.goAhead.message && <p className="body-sm">{d.goAhead.message}</p>}
          <span className="help">Sent {fmtWhen(d.goAhead.at)}. Confirm to continue; SGK then books your office visit.</span>
          <button className="btn btn-primary" disabled={busy} onClick={confirm}>{busy ? 'Confirming…' : 'Confirm and continue'}</button>
        </section>
      )}
      {d.nextVisit && (
        <section className="panel prm-action prm-visit-banner">
          <span className="eyebrow">Your next office visit</span>
          <VisitCard a={d.nextVisit} />
        </section>
      )}
      {started && !d.canConfirm && (
        <section className="panel">
          <h2 className="section-title">After approval</h2>
          <PhysicalStages d={d} dealType={dealType} onOpen={onOpen} />
          {d.appointments.filter((a) => a.id !== d.nextVisit?.id && !a.cancelled).length > 0 && <span className="help">Earlier visits: {d.appointments.filter((a) => a.id !== d.nextVisit?.id && !a.cancelled).map((a) => `${PURPOSE_LABEL[a.purpose]} ${fmtDay(a.visitAt.slice(0, 10))}`).join(' · ')}</span>}
        </section>
      )}
      {(d.commissionLines.lines.length > 0 || d.closedAt) && <CommissionCard c={d.commissionLines} dealType={dealType} title="Your commission" />}
    </>
  );
}

function StagesTable({ stages, action, onOpen }: { stages: Investment['stages']; action?: (s: Investment['stages'][number]) => ReactNode; onOpen?: Open }) {
  return (
    <div className="table-wrap">
      <table className="list">
        <thead><tr><th>Stage</th><th>%</th><th>Amount</th><th>Due date</th><th>End date</th><th>Status</th>{action && <th />}</tr></thead>
        <tbody>
          {stages.map((s) => {
            const [tone, word] = STAGE_TONE[s.state];
            return (
              <tr key={s.stageNo}>
                <td>Stage {s.stageNo}</td><td>{s.percent}%</td><td>{inr(s.amount)}</td><td>{fmtDay(s.dueDate)}</td><td>{fmtDay(s.endDate)}</td>
                <td><span className={`badge ${tone}`}>{word}</span>{s.paidOn && <span className="help"> {fmtDay(s.paidOn)}</span>}<MoneyNote p={s.payment} onOpen={onOpen} label={`Stage ${s.stageNo}`} /></td>
                {action && <td>{action(s)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ReturnsTable({ returns, people, action, onOpen }: { returns: InvReturn[]; people: CoInvestor[]; action?: (r: InvReturn) => ReactNode; onOpen?: Open }) {
  if (!returns.length) return <p className="help">No return schedule yet.</p>;
  return (
    <div className="table-wrap">
      <table className="list">
        <thead><tr><th>Year</th><th>Date</th><th>Return</th><th>Amount</th>{people.length > 1 && <th>Split</th>}<th>Status</th>{action && <th />}</tr></thead>
        <tbody>
          {returns.map((r) => {
            const [tone, word] = RETURN_TONE[r.state];
            return (
              <tr key={r.id}>
                <td>Year {r.yearNo}</td><td>{fmtDay(r.dueDate)}</td><td>{r.kind === 'PERCENT' ? `${r.value}% of investment` : inr(r.value)}{r.note && <span className="help"> · {r.note}</span>}</td>
                <td>{inr(r.amount)}</td>
                {people.length > 1 && <td className="help">{people.map((p) => `${p.fullName.split(' ')[0]} ${inr((r.amount * p.sharePercent) / 100)}`).join(' · ')}</td>}
                <td><span className={`badge ${tone}`}>{word}</span>{r.paidOn && <span className="help"> {fmtDay(r.paidOn)}</span>}<MoneyNote p={r.payment} onOpen={onOpen} label={`Year ${r.yearNo} return`} /></td>
                {action && <td>{action(r)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The investment part of the partner's project screen and of Payments. */
export function InvestmentPartnerPanel({ inv, onOpen }: { inv: Investment; onOpen?: Open }) {
  const next = inv.stages.find((s) => s.state !== 'PAID' && s.state !== 'NOT_COMMITTED');
  const nextOpen = inv.stages.find((s) => s.state === 'NOT_COMMITTED');
  return (
    <>
      <section className="panel">
        <div className="prm-card-top"><h2 className="section-title">{inv.project.name}</h2><PaymentTerms text={inv.project.paymentTerms} /></div>
        <dl className="kvs">
          <div><dt>Your investment</dt><dd><b>{inv.amount ? inr(inv.amount) : '—'}</b></dd></div>
          <div><dt>Tenure</dt><dd>{inv.project.tenureMonths} months</dd></div>
          <div><dt>Location</dt><dd>{inv.project.location}</dd></div>
          {inv.commission && <div><dt>Commission</dt><dd>{inv.commission.ratePercent}% · {inr(inv.commission.amount)} before TDS</dd></div>}
        </dl>
        {next && <p className="body-sm">Next payment: <b>Stage {next.stageNo} · {inr(next.amount)}</b> between {fmtDay(next.dueDate)} and {fmtDay(next.endDate)}.</p>}
        {nextOpen && <p className="help">Stages not committed yet are due on the dates shown; pay them by the end date.</p>}
      </section>
      <section className="panel"><h2 className="section-title">Payment stages</h2><StagesTable stages={inv.stages} onOpen={onOpen} /></section>
      <section className="panel"><h2 className="section-title">Return schedule</h2><ReturnsTable returns={inv.returns} people={inv.coInvestors} onOpen={onOpen} /></section>
      <section className="panel">
        <h2 className="section-title">Investors</h2>
        <ul className="kyc">
          {inv.coInvestors.map((p) => (
            <li key={p.id}>
              <div className="name"><b>{p.fullName}</b><span className="file">{p.sharePercent}% share{p.relation ? ` · ${p.relation}` : ''}</span>
                {p.nominee?.fullName && <span className="help">Nominee: {p.nominee.fullName}{p.nominee.relation ? ` (${p.nominee.relation})` : ''}</span>}
                {p.acceptedAt ? <span className="badge badge-ok">✓ Accepted by email code</span> : <span className="badge badge-pending">Not accepted yet</span>}</div>
              <div className="actions">{(['PHOTO', 'AADHAAR', 'PAN'] as const).map((k) => { const [t, w] = KYC_TONE[p.kyc[k].status]; return <span key={k} className={`badge ${t}`} title={p.kyc[k].note ?? undefined}>{k === 'PHOTO' ? 'Photo' : k === 'PAN' ? 'PAN' : 'Aadhaar'}: {w}</span>; })}</div>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

// =====================================================================================================================
// Staff
// =====================================================================================================================

/** A small form panel with a submit button; reports errors through onError. */
function ActionForm({ title, button, tone = 'primary', onSubmit, children, help, confirm, missing }: {
  title: string; button: string; tone?: 'primary' | 'outline' | 'danger'; help?: string; children: ReactNode; onSubmit: () => Promise<unknown>;
  /** Asked before saving ("Save the advance of ₹5,00,000?"). */
  confirm?: string;
  /** What is still needed; the button stays off until it is given. */
  missing?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  return (
    <section className="panel form">
      <h2 className="section-title">{title}</h2>
      {children}
      {help && <p className="help">{help}</p>}
      {missing && <p className="help">To save: {missing}.</p>}
      <button className={`btn btn-${tone}`} disabled={busy || !!missing} onClick={async () => {
        if (confirm && !window.confirm(confirm)) return;
        setBusy(true);
        try { if ((await onSubmit()) !== false) setSaved(true); } finally { setBusy(false); }
      }}>{busy ? 'Saving…' : saved ? '✓ Saved' : button}</button>
    </section>
  );
}

const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="field"><span className="label">{label}</span>{children}</label>;

/** The stages after the go-ahead as one bar across the page (staff design): done green, current amber, the rest grey. */
export function StageStepper({ d, dealType }: { d: ClosingPart; dealType: string }) {
  if (!d.goAhead?.confirmedAt) return null;
  const adv = d.payments.find((p) => p.kind === 'ADVANCE' && p.status === 'SUCCESS') ?? d.payments.find((p) => p.kind === 'ADVANCE');
  const visit = (purpose: string) => d.appointments.find((a) => !a.cancelled && a.purpose === purpose);
  const steps: Array<{ name: string; done: string | null; step?: MarkStep; purpose?: string }> = [
    { name: 'Confirmed', done: fmtDay(d.goAhead.confirmedAt.slice(0, 10)) },
    ...(dealType === 'GPL' ? [
      { name: 'Advance', done: adv ? fmtDay(adv.paidOn) : null, step: 'ADVANCE' as const, purpose: 'ADVANCE' },
      { name: 'Registration', done: d.milestones.REGISTRATION ? fmtDay(d.milestones.REGISTRATION.doneOn) : null, step: 'REGISTRATION' as const, purpose: 'REGISTRATION' },
    ] : []),
    { name: 'Agreement', done: d.milestones.AGREEMENT ? fmtDay(d.milestones.AGREEMENT.doneOn) : null, step: 'AGREEMENT', purpose: 'AGREEMENT' },
    { name: 'Close', done: d.closedAt ? fmtDay(d.closedAt.slice(0, 10)) : null, step: 'CLOSE' },
  ];
  const current = steps.findIndex((x) => !x.done);
  return (
    <ol className="prm-stepper" aria-label="Stages">
      {steps.map((x, i) => {
        const m = x.step ? d.marks?.[x.step] : undefined;
        const v = x.purpose ? visit(x.purpose) : undefined;
        const state = x.done ? 'is-done' : i === current ? (m?.mark === 'FAILED' ? 'is-bad' : 'is-now') : '';
        const sub = x.done ?? (i === current ? (m ? (m.mark === 'HOLD' ? 'On hold' : 'Failed') : v ? `Booked ${fmtDay(v.visitAt.slice(0, 10))}` : 'In progress') : 'Next');
        return <li key={x.name} className={state} aria-current={i === current ? 'step' : undefined}><b>{x.name}</b><span>{sub}</span></li>;
      })}
    </ol>
  );
}

/** The "Stages" card for the side column: every step with its date, and the Done / Failed / On hold marks. */
export function StaffStagesCard({ id, d, dealType, onOpen, run }: {
  id: string; d: StaffClosing; dealType: string; onOpen: Open; run: (fn: () => Promise<unknown>, done: string) => Promise<boolean>;
}) {
  const c = d.closing;
  if (!d.goAhead?.confirmedAt && d.payments.length === 0) return null;
  return (
    <section className="panel prm-stages-card"><h2 className="section-title">Stages</h2>
      {d.goAhead?.confirmedAt && <ul className="checks prm-steps"><li className="is-ok"><span><span className="prm-step-icon" aria-hidden="true">✓</span> Go-ahead confirmed · {fmtDay(d.goAhead.confirmedAt.slice(0, 10))}</span></li></ul>}
      <PhysicalStages id={id} d={d} dealType={dealType} onOpen={onOpen} run={run}
        canMark={{ ADVANCE: c.advance, REGISTRATION: c.registration, AGREEMENT: c.agreement, CLOSE: c.close, PAYOUT: c.payout }} />
      {d.accountEntryRef && <span className="help">Account entry {d.accountEntryRef}</span>}
    </section>
  );
}

/** Final approval → go-ahead → visits → advance → registration → agreement → close → payout (staff deal screen). */
export function StaffClosingPanels({ id, partnerId, d, dealType, readiness, run, onOpen }: {
  id: string; partnerId: string; d: StaffClosing; dealType: string; readiness: Record<string, boolean>; onOpen: Open;
  run: (fn: () => Promise<unknown>, done: string) => Promise<boolean>;
}) {
  const c = d.closing;
  const [msg, setMsg] = useState('');
  const [visit, setVisit] = useState({ purpose: dealType === 'GPL' ? 'ADVANCE' : 'AGREEMENT', placeType: 'SGK_OFFICE', officeId: d.offices[0]?.id ?? '', subRegistrarName: '', visitAt: '', contactName: '', contactPhone: '', note: '' });
  const [pay, setPay] = useState({ amount: '', paidOn: todayIst(), mode: 'NEFT', reference: '' });
  const [receipt, setReceipt] = useState<File | null>(null);
  const [ms, setMs] = useState({ doneOn: todayIst(), reference: '' });
  const [msFile, setMsFile] = useState<File | null>(null);
  const [close, setClose] = useState({ finalAmount: d.acceptedPrice ? String(d.acceptedPrice) : '', accountEntryRef: '' }); // starts at the accepted price; can be changed
  const dueLines = d.commissionLines.lines.filter((l) => l.status === 'DUE');
  const [payout, setPayout] = useState({ lineId: '', paidOn: todayIst(), utr: '', mode: 'NEFT' });
  const payLine = dueLines.find((l) => l.id === payout.lineId) ?? dueLines[0];
  const dueOwner = (d.commissionLines.landowner ?? []).filter((l) => l.status === 'DUE' && l.amount > 0);
  const [owner, setOwner] = useState({ payoutId: '', paidOn: todayIst(), utr: '', mode: 'RTGS' });
  const ownerLine = dueOwner.find((l) => l.id === owner.payoutId) ?? dueOwner[0];
  const [death, setDeath] = useState<{ note: string; file: File | null } | null>(null);
  const labels: Record<string, string> = {
    internalApproved: 'Internal review approved', kycVerified: dealType === 'GPL' ? 'Owner KYC verified (3/3)' : 'Every co-investor KYC verified',
    legalComplete: 'Legal checklist 4/4', noDuplicate: 'Duplicate check: no match',
  };
  const ready = Object.values(readiness).every(Boolean);
  const form = (o: Record<string, string>, file: File | null, field: string) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(o)) fd.append(k, v);
    if (file) fd.append(field, file);
    return fd;
  };
  const step = d.milestones.REGISTRATION || dealType === 'GPI' ? 'AGREEMENT' : 'REGISTRATION';
  // After the go-ahead, say plainly what SGK does next (bug sheet 18 Dec 2026: "what admin needs to do is not shown").
  const liveVisit = d.appointments.some((a) => !a.cancelled);
  const nextStep = !d.goAhead ? null
    : !d.goAhead.confirmedAt ? 'Wait for the partner to confirm the go-ahead. Reminders go automatically.'
      : c.advanceWaitsForPrice ? (d.acceptedPrice ? 'The landowner has to accept the price: the partner enters the landowner\'s code. Then book the visit and record the advance.' : 'Enter the accepted price (Admin or Accounts) in "Accepted price" above. The partner then gets the landowner\'s acceptance by code.')
        : c.advance && !liveVisit && c.bookVisit ? 'Book the office visit for the advance (below), then record the advance with its receipt.'
          : c.advance ? 'Record the advance with its receipt (below) after the office visit.'
            : c.registration ? 'Record the registration with the registered document (below).'
              : c.agreement ? 'Record the agreement with the signed copy (below).'
                : c.close ? 'Enter the account entry and close the deal (below).'
                  : c.payout ? 'Commission is due for a received payment: pay it and record it (below).'
                    : c.landownerPayout ? 'Pay the landowner their part of the received payment and record it (below).' : null;

  return (
    <>
      {nextStep && <div className="banner banner-info" role="status"><b>Next step for SGK:</b> {nextStep}</div>}
      {c.finalDecision && (
        <section className="panel">
          <h2 className="section-title">{ready ? 'Ready for final approval' : 'Not ready for final approval'}</h2>
          <ul className="prm-ready">{Object.entries(readiness).map(([k, ok]) => <li key={k} className={ok ? 'is-ok' : 'is-bad'}><span className="prm-tick" aria-hidden="true">{ok ? '✓' : '✗'}</span>{labels[k] ?? k}</li>)}</ul>
        </section>
      )}
      {c.finalDecision && (
        <ActionForm title="Approve and send go-ahead" button={ready ? 'Approve and send go-ahead' : 'Not ready yet'}
          onSubmit={() => run(() => api(`/prm/admin/deals/${id}/final-decision`, { method: 'POST', body: { decision: 'APPROVE', comment: msg } }), 'Go-ahead sent to the partner.').then((ok) => { if (ok) setMsg(''); return ok; })}
          help="The partner gets this message with the go-ahead and must tap Confirm. To reject instead, use Reject below.">
          <p className="help">Only Admin and Sub Admin can do this. One step: the deal is approved and the partner is told to confirm.</p>
          <Field label="Message to partner"><textarea className="input" maxLength={2000} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="e.g. Approved. Please confirm; we will book the advance visit." /></Field>
          <button className="btn btn-ghost btn-sm" disabled={!msg.trim()} onClick={() => run(() => api(`/prm/admin/deals/${id}/final-decision`, { method: 'POST', body: { decision: 'REJECT', comment: msg } }), 'Deal rejected.')}>Reject with this message</button>
        </ActionForm>
      )}
      {d.goAhead && !d.goAhead.confirmedAt && (
        <section className="panel">
          <h2 className="section-title">Waiting for the partner</h2>
          <p className="body-sm">Go-ahead sent {fmtWhen(d.goAhead.at)} · {d.goAhead.daysWaiting ?? 0} days waiting · {d.goAhead.reminders} reminder(s) sent.</p>
          {c.withdrawGoAhead ? <button className="btn btn-danger btn-sm" onClick={() => run(() => api(`/prm/admin/deals/${id}/withdraw-go-ahead`, { method: 'POST', body: { comment: 'No confirmation received' } }), 'Go-ahead withdrawn.')}>Withdraw the go-ahead</button>
            : <span className="help">Reminders go automatically. After {d.withdrawGoAheadAfterDays} days Admin can withdraw it.</span>}
        </section>
      )}
      {d.appointments.length > 0 && (
        <section className="panel">
          <h2 className="section-title">Office visits</h2>
          <ul className="history">
            {d.appointments.map((a) => (
              <li key={a.id} className={a.cancelled ? 'prm-cancelled' : ''}>
                <VisitCard a={a} />
                {a.cancelled ? <span className="badge badge-neutral">Cancelled</span> : c.bookVisit && <button className="link" onClick={() => run(() => api(`/prm/admin/deals/${id}/appointments/${a.id}/cancel`, { method: 'POST' }), 'Visit cancelled.')}>Cancel visit</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {c.bookVisit && (
        <ActionForm title="Book an office visit" button="Book visit and tell the partner"
          onSubmit={() => run(() => api(`/prm/admin/deals/${id}/appointments`, { method: 'POST', body: { ...visit, visitAt: visit.visitAt ? new Date(visit.visitAt).toISOString() : '' } }), 'Visit booked; the partner is told.')}>
          <Field label="For"><select className="input" value={visit.purpose} onChange={(e) => setVisit({ ...visit, purpose: e.target.value })}>{Object.entries(PURPOSE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <div className="radios">
            <label><input type="radio" checked={visit.placeType === 'SGK_OFFICE'} onChange={() => setVisit({ ...visit, placeType: 'SGK_OFFICE' })} /> SGK office</label>
            <label><input type="radio" checked={visit.placeType === 'SUB_REGISTRAR'} onChange={() => setVisit({ ...visit, placeType: 'SUB_REGISTRAR' })} /> Sub-Registrar office</label>
          </div>
          {visit.placeType === 'SGK_OFFICE'
            ? (d.offices.length ? <Field label="Office"><select className="input" value={visit.officeId} onChange={(e) => setVisit({ ...visit, officeId: e.target.value })}>{d.offices.map((o) => <option key={o.id} value={o.id}>{o.name} — {o.address}</option>)}</select></Field>
              : <p className="error">Add an SGK office in PRM settings first.</p>)
            : <Field label="Sub-Registrar office name"><input className="input" maxLength={160} value={visit.subRegistrarName} onChange={(e) => setVisit({ ...visit, subRegistrarName: e.target.value })} placeholder="e.g. Hoskote Sub-Registrar office" /></Field>}
          <Field label="Date and time"><input className="input" type="datetime-local" step={900}
            min={new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16)}
            value={visit.visitAt} onChange={(e) => setVisit({ ...visit, visitAt: e.target.value })} /></Field>
          <span className="help">Office hours: start between 9:00 AM and 6:30 PM. Visits at the same SGK office must be at least 30 minutes apart, and one step can have only one open visit.</span>
          <div className="prm-two">
            <Field label="Contact person (optional)"><input className="input" maxLength={120} value={visit.contactName} onChange={(e) => setVisit({ ...visit, contactName: e.target.value })} /></Field>
            <Field label="Contact phone (optional)"><input className="input" maxLength={20} value={visit.contactPhone} onChange={(e) => setVisit({ ...visit, contactPhone: e.target.value })} /></Field>
          </div>
          <Field label="Note for the partner (optional)"><input className="input" maxLength={500} value={visit.note} onChange={(e) => setVisit({ ...visit, note: e.target.value })} placeholder="e.g. Bring original Aadhaar and PAN" /></Field>
        </ActionForm>
      )}
      {c.advance && (
        <span id="rec-ADVANCE" />
      )}
      {c.advanceWaitsForPrice && (
        <section className="panel"><h2 className="section-title">Record the advance</h2>
          <p className="help">Waiting for the accepted price: enter it above, then the partner sends the landowner a code to accept it. The advance can be recorded after that.</p></section>
      )}
      {c.advance && (
        <ActionForm title="Record the advance" button="Save advance" missing={!receipt ? 'add the receipt or payment proof' : undefined}
          confirm={`Save the advance of ${pay.amount ? inr(Number(pay.amount)) : '—'} paid on ${pay.paidOn}? It cannot be edited after saving.`}
          onSubmit={() => run(() => apiForm(`/prm/admin/deals/${id}/advance`, form(pay, receipt, 'receipt')), 'Advance recorded.')}>
          <PaymentFields v={pay} set={setPay} />
          <Field label="Receipt / payment proof (required)"><input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setReceipt(e.target.files?.[0] ?? null)} /></Field>
        </ActionForm>
      )}
      {(c.registration || c.agreement) && <span id={`rec-${step}`} />}
      {(c.registration || c.agreement) && (
        <ActionForm title={step === 'REGISTRATION' ? 'Record the registration' : 'Record the agreement'} button="Save"
          missing={!msFile ? (step === 'REGISTRATION' ? 'add the registered document' : 'add the signed agreement') : step === 'REGISTRATION' && !ms.reference.trim() ? 'enter the registration number' : undefined}
          confirm={`Save the ${step === 'REGISTRATION' ? 'registration' : 'agreement'} dated ${ms.doneOn}?`}
          onSubmit={() => run(() => apiForm(`/prm/admin/deals/${id}/milestones`, form({ step, ...ms }, msFile, 'file')), `${step === 'REGISTRATION' ? 'Registration' : 'Agreement'} recorded.`)}>
          <Field label="Date"><input className="input" type="date" max={todayIst()} value={ms.doneOn} onChange={(e) => setMs({ ...ms, doneOn: e.target.value })} /></Field>
          {step === 'REGISTRATION' && <Field label="Registration number"><input className="input" maxLength={80} value={ms.reference} onChange={(e) => setMs({ ...ms, reference: e.target.value })} /></Field>}
          <Field label={step === 'REGISTRATION' ? 'Registered document (required)' : 'Signed agreement (required)'}><input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setMsFile(e.target.files?.[0] ?? null)} /></Field>
        </ActionForm>
      )}
      {c.close && <span id="rec-CLOSE" />}
      {c.close && (
        <ActionForm title="Account entry and close" button="Close deal"
          onSubmit={() => run(() => api(`/prm/admin/deals/${id}/close`, { method: 'POST', body: close }), 'Deal closed.')}
          help={dealType === 'GPL'
            ? `The rate comes from the slab of the final price. Commission is then due in parts, as investors pay for the land (less TDS ${d.tdsPercent}%).`
            : `The rate comes from the slab of the investment amount. Commission is due on each phase payment received (less TDS ${d.tdsPercent}%).`}>
          {dealType === 'GPL' && <Field label="Final agreed land price (₹)"><input className="input" inputMode="numeric" value={close.finalAmount} onChange={(e) => setClose({ ...close, finalAmount: e.target.value.replace(/[^0-9]/g, '') })} />{close.finalAmount && <span className="help">{inr(Number(close.finalAmount))}</span>}</Field>}
          <Field label="Account entry reference"><input className="input" maxLength={80} value={close.accountEntryRef} onChange={(e) => setClose({ ...close, accountEntryRef: e.target.value })} placeholder="e.g. JV-2026-0142" /></Field>
        </ActionForm>
      )}
      {(d.commissionLines.lines.length > 0 || d.closedAt) && <CommissionCard c={d.commissionLines} dealType={dealType} />}
      {c.payout && <span id="rec-PAYOUT" />}
      {c.payout && payLine && (
        <ActionForm title="Pay the commission" button="Mark paid"
          confirm={`Mark ${inr(payLine.net)} paid${payLine.stageNo ? ` for phase ${payLine.stageNo}` : ''}?`}
          onSubmit={() => run(() => api(`/prm/admin/deals/${id}/payout`, { method: 'POST', body: { ...payout, lineId: payLine.id } }), 'Commission marked paid; the partner is told.')
            .then((ok) => { if (ok) setPayout({ ...payout, lineId: '', utr: '' }); return ok; })}>
          <Field label="Which payment">
            <select className="input" value={payLine.id} onChange={(e) => setPayout({ ...payout, lineId: e.target.value })}>
              {dueLines.map((l) => <option key={l.id} value={l.id}>{l.wholeDeal ? 'Whole deal' : `Phase ${l.stageNo}${l.fromDealCode ? ` (${l.fromDealCode})` : ''} received ${fmtDay(l.receivedOn)}`} · {inr(l.net)} after TDS</option>)}
            </select>
          </Field>
          {d.payee ? (
            <>
              {d.payee.paidTo === 'NOMINEE' && <p className="prm-nominee-flag">The partner&apos;s death is recorded: pay the nominee, {d.payee.nomineeName}.</p>}
              <p className="body-sm">To {d.payee.holderName} · A/c {d.payee.account} · {d.payee.ifsc}{d.payee.bankName ? ` · ${d.payee.bankName}` : ''}</p>
            </>
          ) : <p className="error">{d.nominee?.deathRecordedAt ? 'The nominee has no bank details on file.' : 'The partner has not added bank details yet (Projects → Payments).'}</p>}
          <div className="prm-two">
            <Field label="Paid on"><input className="input" type="date" max={todayIst()} value={payout.paidOn} onChange={(e) => setPayout({ ...payout, paidOn: e.target.value })} /></Field>
            <Field label="UTR / reference"><input className="input" maxLength={40} value={payout.utr} onChange={(e) => setPayout({ ...payout, utr: e.target.value })} /></Field>
          </div>
        </ActionForm>
      )}
      {d.commissionLines.landowner && d.commissionLines.landowner.length > 0 && (
        <section className="panel">
          <div className="prm-card-top">
            <h2 className="section-title">Landowner payments</h2>
            <span className={`badge ${dueOwner.length ? 'badge-pending' : 'badge-ok'}`}>{dueOwner.length ? `${inr(dueOwner.reduce((a, l) => a + l.amount, 0))} to pay` : 'All paid'}</span>
          </div>
          <p className="help">For each investor payment towards this land: the land part, less the GPL and GPI commission on it, less SGK&apos;s Advance (taken back from the first payments; the landowner already has it).</p>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Payment</th><th>Received</th><th>Land part</th><th>GPL comm.</th><th>GPI comm.</th><th>Advance back to SGK</th><th>To landowner</th><th>Status</th></tr></thead>
              <tbody>
                {d.commissionLines.landowner.map((l) => (
                  <tr key={l.id}>
                    <td>{l.fromDealCode} · phase {l.stageNo}</td>
                    <td>{fmtDay(l.receivedOn)} · {inr(l.received)}</td>
                    <td>{inr(l.landPart)}</td>
                    <td>− {inr(l.gplCommission)}</td>
                    <td>− {inr(l.gpiCommission)}</td>
                    <td>{l.advanceRecovered ? `− ${inr(l.advanceRecovered)}` : '—'}</td>
                    <td><b>{inr(l.amount)}</b></td>
                    <td>{l.status === 'PAID' ? <span className="badge badge-ok" title={`UTR ${l.utr} · ${l.mode}`}>Paid {fmtDay(l.paidOn)}</span> : l.amount > 0 ? <span className="badge badge-pending">To pay</span> : <span className="badge badge-neutral">Nothing to pay</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {c.landownerPayout && ownerLine && (
        <ActionForm title="Record a landowner payment" button="Mark paid"
          confirm={`Mark ${inr(ownerLine.amount)} paid to the landowner?`}
          onSubmit={() => run(() => api(`/prm/admin/deals/${id}/landowner-payout`, { method: 'POST', body: { ...owner, payoutId: ownerLine.id } }), 'Landowner payment recorded.')
            .then((ok) => { if (ok) setOwner({ ...owner, payoutId: '', utr: '' }); return ok; })}>
          <Field label="Which payment">
            <select className="input" value={ownerLine.id} onChange={(e) => setOwner({ ...owner, payoutId: e.target.value })}>
              {dueOwner.map((l) => <option key={l.id} value={l.id}>{l.fromDealCode} phase {l.stageNo} received {fmtDay(l.receivedOn)} · {inr(l.amount)}</option>)}
            </select>
          </Field>
          <div className="prm-two">
            <Field label="Paid on"><input className="input" type="date" max={todayIst()} value={owner.paidOn} onChange={(e) => setOwner({ ...owner, paidOn: e.target.value })} /></Field>
            <Field label="How"><select className="input" value={owner.mode} onChange={(e) => setOwner({ ...owner, mode: e.target.value })}>{MODES.map((m) => <option key={m}>{m}</option>)}</select></Field>
          </div>
          <Field label="UTR / reference"><input className="input" maxLength={40} value={owner.utr} onChange={(e) => setOwner({ ...owner, utr: e.target.value })} /></Field>
        </ActionForm>
      )}
      <section className="panel">
        <div className="prm-card-top"><h2 className="section-title">Nominee</h2>{d.nominee?.deathRecordedAt && <span className="badge badge-bad">Partner&apos;s death recorded</span>}</div>
        {d.nominee ? (
          <>
            <dl className="kvs">
              <div><dt>Name</dt><dd>{d.nominee.fullName} ({d.nominee.relation})</dd></div>
              <div><dt>Mobile</dt><dd>{d.nominee.mobile ?? '—'}</dd></div>
              <div><dt>Bank</dt><dd>{d.nominee.account ? `${d.nominee.holderName} · A/c ${d.nominee.account} · ${d.nominee.ifsc}` : 'Not given'}</dd></div>
              <div><dt>Named by the partner</dt><dd>{fmtDay(d.nominee.consentAt.slice(0, 10))}</dd></div>
            </dl>
            <p className="help">Used only after SGK records the partner&apos;s death with the certificate. Until then commission goes to the partner.</p>
            {d.nominee.deathRecordedAt && <p className="body-sm">Death recorded {fmtWhen(d.nominee.deathRecordedAt)}{d.nominee.deathProofFileId && <> · <button className="link" onClick={() => onOpen({ id: d.nominee!.deathProofFileId!, name: '', label: 'Death certificate' })}>Certificate</button></>}</p>}
            {d.nominee.canRecordDeath && !death && <button className="btn btn-ghost btn-sm" onClick={() => setDeath({ note: '', file: null })}>Record the partner&apos;s death…</button>}
            {death && (
              <div className="form prm-inline-form">
                <label className="field"><span className="label">Death certificate</span><input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setDeath({ ...death, file: e.target.files?.[0] ?? null })} /></label>
                <input className="input" aria-label="Note" maxLength={500} value={death.note} onChange={(e) => setDeath({ ...death, note: e.target.value })} placeholder="Note (optional), e.g. certificate number" />
                <p className="help">From then on, commission for this partner is paid to the nominee. This cannot be undone here.</p>
                <div className="row-actions">
                  <button className="btn btn-danger btn-sm" disabled={!death.file} onClick={async () => {
                    const fd = new FormData(); fd.append('note', death.note); if (death.file) fd.append('file', death.file);
                    if (await run(() => apiForm(`/prm/admin/partners/${partnerId}/death`, fd), "Recorded. Commission now goes to the nominee.")) setDeath(null);
                  }}>Record</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setDeath(null)}>Cancel</button>
                </div>
              </div>
            )}
          </>
        ) : <p className="help">The partner has not named a nominee (they do it in Projects → Payments).</p>}
      </section>
    </>
  );
}

function PaymentFields({ v, set }: { v: { amount: string; paidOn: string; mode: string; reference: string }; set: (v: { amount: string; paidOn: string; mode: string; reference: string }) => void }) {
  return (
    <>
      <div className="prm-two">
        <Field label="Amount (₹)"><input className="input" inputMode="numeric" value={v.amount} onChange={(e) => set({ ...v, amount: e.target.value.replace(/[^0-9.]/g, '') })} /></Field>
        <Field label="Date received"><input className="input" type="date" max={todayIst()} value={v.paidOn} onChange={(e) => set({ ...v, paidOn: e.target.value })} /></Field>
      </div>
      <div className="prm-two">
        <Field label="Mode"><select className="input" value={v.mode} onChange={(e) => set({ ...v, mode: e.target.value })}>{MODES.map((m) => <option key={m}>{m}</option>)}</select></Field>
        <Field label="Reference (optional)"><input className="input" maxLength={80} value={v.reference} onChange={(e) => set({ ...v, reference: e.target.value })} /></Field>
      </div>
    </>
  );
}

/** The investment part of the staff deal screen: co-investors with KYC, stages, returns, schedule edit, payments. */
export function InvestmentStaffPanels({ id, inv, canVerify, kycOpen, run, onOpen }: {
  id: string; inv: Investment; canVerify: boolean; kycOpen: boolean; onOpen: Open;
  run: (fn: () => Promise<unknown>, done: string) => Promise<boolean>;
}) {
  const [rejecting, setRejecting] = useState<{ subject: string; item: string } | null>(null);
  const [note, setNote] = useState('');
  const [paying, setPaying] = useState<{ kind: 'STAGE' | 'RETURN'; key: string; amount: number } | null>(null);
  const [pay, setPay] = useState({ amount: '', paidOn: todayIst(), mode: 'NEFT', reference: '' });
  const [receipt, setReceipt] = useState<File | null>(null);
  const [payStatus, setPayStatus] = useState<{ status: 'SUCCESS' | 'FAILED' | 'HOLD'; note: string }>({ status: 'SUCCESS', note: '' });
  const [editing, setEditing] = useState(false);
  const kyc = (subject: string, item: string, decision: 'VERIFY' | 'REJECT', n = '') =>
    run(() => api(`/prm/admin/deals/${id}/kyc`, { method: 'POST', body: { subject, item, decision, note: n } }), decision === 'VERIFY' ? 'Verified.' : 'Rejected.').then(() => { setRejecting(null); setNote(''); });
  async function savePay() {
    if (!paying) return;
    const fd = new FormData();
    for (const [k, v] of Object.entries({ ...pay, ...payStatus, ...(paying.kind === 'STAGE' ? { stageNo: paying.key } : {}) })) fd.append(k, v);
    const word = payStatus.status === 'SUCCESS' ? (paying.kind === 'STAGE' ? 'received' : 'paid') : payStatus.status === 'HOLD' ? 'on hold' : 'failed';
    if (paying.kind === 'STAGE') {
      if (receipt) fd.append('receipt', receipt);
      if (await run(() => apiForm(`/prm/admin/deals/${id}/stage-payments`, fd), `Stage ${paying.key} marked ${word}.`)) setPaying(null);
    } else {
      if (receipt) fd.append('proof', receipt);
      if (await run(() => apiForm(`/prm/admin/deals/${id}/returns/${paying.key}/paid`, fd), `Return marked ${word}.`)) setPaying(null);
    }
  }
  const startPay = (kind: 'STAGE' | 'RETURN', key: string, amount: number) => { setPaying({ kind, key, amount }); setPay({ amount: String(amount), paidOn: todayIst(), mode: 'NEFT', reference: '' }); setReceipt(null); setPayStatus({ status: 'SUCCESS', note: '' }); };
  const total = inv.coInvestors.reduce((a, p) => a + p.sharePercent, 0);

  return (
    <>
      <section className="panel">
        <div className="prm-card-top"><h2 className="section-title">Investment · {inv.project.name}</h2><PaymentTerms text={inv.project.paymentTerms} /></div>
        <dl className="kvs">
          <div><dt>Amount</dt><dd><b>{inv.amount ? inr(inv.amount) : '—'}</b></dd></div>
          <div><dt>Project value</dt><dd>{inr(inv.project.projectValue)}</dd></div>
          <div><dt>Tenure</dt><dd>{inv.project.tenureMonths} months</dd></div>
          <div><dt>Commission</dt><dd>{inv.commission ? `${inv.commission.ratePercent}% · ${inr(inv.commission.amount)}` : '—'}</dd></div>
          {inv.openBefore !== undefined && <div><dt>Open before this investment</dt><dd>{inr(inv.openBefore)}</dd></div>}
          {inv.openAfter !== undefined && <div><dt>Open after it</dt><dd>{inr(inv.openAfter)}</dd></div>}
        </dl>
      </section>
      <section className="panel">
        <div className="prm-card-top"><h2 className="section-title">Investors and KYC</h2><span className={`badge ${Math.abs(total - 100) < 0.01 ? 'badge-ok' : 'badge-bad'}`}>Shares {total}%</span></div>
        {inv.coInvestors.map((p) => (
          <div key={p.id} className="prm-coinv">
            <b>{p.fullName}</b> {p.acceptedAt ? <span className="badge badge-ok">✓ Accepted {fmtDate(p.acceptedAt)}{p.acceptedAmount ? ` · ${inr(p.acceptedAmount)}` : ''}</span> : <span className="badge badge-pending">Not accepted by email code</span>}
            <span className="help">{p.email ?? 'no email'} · {p.sharePercent}% · {p.relation ?? '—'} · {p.mobile ?? 'no mobile'} · PAN {p.panNumber ?? '—'} · {p.isAdult ? '18+' : 'age not confirmed'} · {p.consent ? 'consent given' : 'no consent'}</span>
            <ul className="kyc prm-kyc-rows">
              {(['PHOTO', 'AADHAAR', 'PAN'] as const).map((k) => {
                const f = p.files.find((x) => x.kind === CO_KYC_FILE[k]);
                const [tone, word] = KYC_TONE[p.kyc[k].status];
                return (
                  <li key={k}>
                    <div className="name"><b>{k === 'PHOTO' ? 'Photo' : k === 'PAN' ? 'PAN card' : 'Aadhaar'}</b>{f ? <span className="file" title={f.name}>{f.name}</span> : <span className="file">Not added</span>}{k === 'AADHAAR' && f && <MaskedAadhaar last4={f.aadhaarLast4} />}</div>
                    <div className="status"><span className={`badge ${tone}`} title={p.kyc[k].note ?? undefined}>{p.kyc[k].status === 'VERIFIED' ? '✓ Verified' : p.kyc[k].status === 'REJECTED' ? '✗ Rejected' : word}</span></div>
                    <div className="actions">
                      <div className="prm-verify">
                        {f && canVerify && kycOpen && <>
                          <button className={`btn btn-sm ${p.kyc[k].status === 'VERIFIED' ? 'btn-verified' : 'btn-outline'}`} disabled={p.kyc[k].status === 'VERIFIED'} onClick={() => kyc(p.id, k, 'VERIFY')}>{p.kyc[k].status === 'VERIFIED' ? 'Verified' : 'Verify'}</button>
                          <button className={`btn btn-sm ${p.kyc[k].status === 'REJECTED' ? 'btn-rejected' : 'btn-outline'}`} disabled={p.kyc[k].status === 'REJECTED'} onClick={() => { setRejecting({ subject: p.id, item: k }); setNote(''); }}>{p.kyc[k].status === 'REJECTED' ? 'Rejected' : 'Reject'}</button>
                        </>}
                      </div>
                      {f && (f.canOpen ? <button className="btn btn-outline btn-sm" onClick={() => onOpen({ id: f.id, name: f.name, label: `${p.fullName}: ${k}` })}>Open</button> : <span className="help">Masked</span>)}
                    </div>
                  </li>
                );
              })}
            </ul>
            {rejecting?.subject === p.id && (
              <div className="form prm-inline-form">
                <input className="input" aria-label="Reason" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why is it rejected?" />
                <div className="row-actions"><button className="btn btn-danger btn-sm" disabled={!note.trim()} onClick={() => kyc(p.id, rejecting.item, 'REJECT', note.trim())}>Reject</button><button className="btn btn-ghost btn-sm" onClick={() => setRejecting(null)}>Cancel</button></div>
              </div>
            )}
            <div className="prm-nominee">
              <b>Nominee</b>
              <span className="help">{p.nominee?.fullName ? `${p.nominee.fullName} · ${p.nominee.relation ?? '—'} · ${p.nominee.mobile ? `+91 ${p.nominee.mobile}` : 'no mobile'}` : 'Not added'}</span>
              <ul className="kyc prm-kyc-rows">
                {(['PHOTO', 'AADHAAR', 'PAN'] as const).map((k) => {
                  const f = p.files.find((x) => x.kind === NOMINEE_KYC_FILE[k]);
                  const label = k === 'PHOTO' ? 'Photo' : k === 'PAN' ? 'PAN card' : 'Aadhaar';
                  return (
                    <li key={k}>
                      <div className="name"><b>{label}</b><span className="file" title={f?.name}>{f ? f.name : 'Not added'}</span>{k === 'AADHAAR' && f && <MaskedAadhaar last4={f.aadhaarLast4} />}</div>
                      <div className="status">{!f && <span className="badge badge-neutral">Missing</span>}</div>
                      <div className="actions">{f && (f.canOpen ? <button className="btn btn-outline btn-sm" onClick={() => onOpen({ id: f.id, name: f.name, label: `${p.fullName}'s nominee: ${label}` })}>Open</button> : <span className="help">Masked</span>)}</div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        ))}
      </section>
      <section className="panel">
        <div className="prm-card-top"><h2 className="section-title">Payment stages</h2>{inv.canSchedule && !editing && <button className="btn btn-outline btn-sm" onClick={() => setEditing(true)}>Edit dates and returns</button>}</div>
        <StagesTable stages={inv.stages} onOpen={onOpen} action={inv.canRecordPayments ? (s) => s.state !== 'PAID' && <button className="link" onClick={() => startPay('STAGE', String(s.stageNo), s.amount)}>{s.payment ? 'Update status' : 'Record payment'}</button> : undefined} />
      </section>
      <section className="panel">
        <h2 className="section-title">Return schedule</h2>
        <ReturnsTable returns={inv.returns} people={inv.coInvestors} onOpen={onOpen} action={inv.canRecordPayments ? (r) => r.state !== 'PAID' && <button className="link" onClick={() => startPay('RETURN', r.id, r.amount)}>{r.payment ? 'Update status' : 'Record payment'}</button> : undefined} />
      </section>
      {editing && (
        <ScheduleEditor title="This investment's schedule" percentsFixed
          initial={{ stages: inv.stages.map((s) => ({ stageNo: s.stageNo, percent: s.percent, dueDate: s.dueDate, endDate: s.endDate })), returns: inv.returns.map((r) => ({ yearNo: r.yearNo, dueDate: r.dueDate, kind: r.kind, value: r.value, note: r.note })) }}
          onCancel={() => setEditing(false)}
          onSave={async (body) => { if (await run(() => api(`/prm/admin/deals/${id}/schedule`, { method: 'PUT', body }), 'Schedule saved; the partner sees the new dates.')) setEditing(false); }} />
      )}
      {paying && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="pay-t" onClick={() => setPaying(null)}>
          <div className="modal form" onClick={(e) => e.stopPropagation()}>
            <h2 id="pay-t" className="section-title">{paying.kind === 'STAGE' ? `Stage ${paying.key}: payment` : 'Return to the investors'}</h2>
            <p className="help">Money moves outside SGK&apos;s panel. Record what the bank shows: Success counts as paid; Failed or On hold needs a note and the transaction status image.</p>
            <div className="radios" role="radiogroup" aria-label="Transaction status">
              {(['SUCCESS', 'FAILED', 'HOLD'] as const).map((k) => (
                <label key={k}><input type="radio" checked={payStatus.status === k} onChange={() => setPayStatus({ ...payStatus, status: k })} /> {k === 'SUCCESS' ? '✓ Success' : k === 'FAILED' ? '✗ Failed' : '⏸ On hold'}</label>
              ))}
            </div>
            <PaymentFields v={pay} set={setPay} />
            {payStatus.status !== 'SUCCESS' && <Field label="What happened (the partner sees this)"><input className="input" maxLength={500} value={payStatus.note} onChange={(e) => setPayStatus({ ...payStatus, note: e.target.value })} placeholder="e.g. Bank returned the transfer: wrong IFSC" /></Field>}
            <Field label={payStatus.status === 'SUCCESS' ? 'Receipt / proof (optional)' : 'Proof: transaction status image'}><input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setReceipt(e.target.files?.[0] ?? null)} /></Field>
            <div className="row"><button className="btn btn-outline" onClick={() => setPaying(null)}>Cancel</button><button className="btn btn-primary" onClick={savePay}>Save</button></div>
          </div>
        </div>
      )}
    </>
  );
}

// =====================================================================================================================
// Schedule editor: payment phases (4 to start with, Admin can add more; % typed, due + end date by calendar) and the return rows.
// =====================================================================================================================

export function ScheduleEditor({ title, initial, percentsFixed, onSave, onCancel }: {
  title: string; initial: { stages: ScheduleStage[]; returns: ScheduleReturn[] }; percentsFixed?: boolean;
  onSave: (body: { stages: ScheduleStage[]; returns: ScheduleReturn[] }) => Promise<void>; onCancel?: () => void;
}) {
  const blankStages = [1, 2, 3, 4].map((n) => ({ stageNo: n, percent: null, dueDate: null, endDate: null }));
  const [stages, setStages] = useState<ScheduleStage[]>(initial.stages.length ? initial.stages : blankStages);
  const MAX_PHASES = 20;
  const [returns, setReturns] = useState<ScheduleReturn[]>(initial.returns.length ? initial.returns : [{ yearNo: 1, dueDate: null, kind: 'PERCENT', value: null, note: null }]);
  const [busy, setBusy] = useState(false);
  const total = stages.reduce((a, s) => a + (Number(s.percent) || 0), 0);
  const setStage = (i: number, k: keyof ScheduleStage, v: string) => setStages(stages.map((s, j) => (j === i ? { ...s, [k]: k === 'percent' ? (v === '' ? null : Number(v)) : v || null } : s)));
  const setRet = (i: number, k: keyof ScheduleReturn, v: string) => setReturns(returns.map((r, j) => (j === i ? { ...r, [k]: k === 'yearNo' || k === 'value' ? (v === '' ? null : Number(v)) : v || null } : r)));
  return (
    <section className="panel form">
      <h2 className="section-title">{title}</h2>
      <div className="table-wrap">
        <table className="list prm-edit">
          <thead><tr><th>Phase</th><th>% of investment</th><th>Due date</th><th>End date</th>{!percentsFixed && <th />}</tr></thead>
          <tbody>
            {stages.map((s, i) => (
              <tr key={i}>
                <td>Phase {i + 1}</td>
                <td><input className="input" aria-label={`Phase ${i + 1} percent`} inputMode="decimal" disabled={percentsFixed} value={s.percent ?? ''} onChange={(e) => setStage(i, 'percent', e.target.value.replace(/[^0-9.]/g, ''))} /></td>
                <td><input className="input" type="date" aria-label={`Phase ${i + 1} due date`} value={s.dueDate ?? ''} onChange={(e) => setStage(i, 'dueDate', e.target.value)} /></td>
                <td><input className="input" type="date" aria-label={`Phase ${i + 1} end date`} min={s.dueDate ?? undefined} value={s.endDate ?? ''} onChange={(e) => setStage(i, 'endDate', e.target.value)} /></td>
                {!percentsFixed && <td><button className="link" disabled={stages.length === 1} onClick={() => setStages(stages.filter((_, j) => j !== i))}>Remove</button></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!percentsFixed && stages.length < MAX_PHASES && (
        <button className="btn btn-ghost btn-sm" onClick={() => setStages([...stages, { stageNo: stages.length + 1, percent: null, dueDate: null, endDate: null }])}>+ Add a phase</button>
      )}
      {!percentsFixed && <span className={Math.abs(total - 100) < 0.01 ? 'help' : 'error'}>{stages.length} phases · total {total}% (must be 100%)</span>}
      <h3 className="section-title" style={{ fontSize: 15 }}>Return schedule</h3>
      <div className="table-wrap">
        <table className="list prm-edit">
          <thead><tr><th>Row</th><th>Year</th><th>Date</th><th>% or ₹</th><th>Value</th><th>Note</th><th /></tr></thead>
          <tbody>
            {returns.map((r, i) => (
              <tr key={i}>
                {/* IRM: a yearly return, the principal given back at the end of the tenure, or a refund */}
                <td><select className="input" aria-label="Row" value={r.rowType ?? 'RETURN'} onChange={(e) => setRet(i, 'rowType', e.target.value)}><option value="RETURN">Return</option><option value="PRINCIPAL">Principal</option><option value="REFUND">Refund</option></select></td>
                <td><input className="input" aria-label="Year" inputMode="numeric" value={r.yearNo ?? ''} onChange={(e) => setRet(i, 'yearNo', e.target.value.replace(/[^0-9]/g, ''))} /></td>
                <td><input className="input" type="date" aria-label="Return date" value={r.dueDate ?? ''} onChange={(e) => setRet(i, 'dueDate', e.target.value)} /></td>
                <td><select className="input" aria-label="Kind" value={r.kind} onChange={(e) => setRet(i, 'kind', e.target.value)}><option value="PERCENT">% of investment</option><option value="AMOUNT">₹ amount</option></select></td>
                <td><input className="input" aria-label="Value" inputMode="decimal" value={r.value ?? ''} onChange={(e) => setRet(i, 'value', e.target.value.replace(/[^0-9.]/g, ''))} /></td>
                <td><input className="input" aria-label="Note" maxLength={300} value={r.note ?? ''} onChange={(e) => setRet(i, 'note', e.target.value)} /></td>
                <td><button className="link" disabled={returns.length === 1} onClick={() => setReturns(returns.filter((_, j) => j !== i))}>Remove</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button className="btn btn-ghost btn-sm" onClick={() => setReturns([...returns, { yearNo: Math.min(20, (returns[returns.length - 1]?.yearNo ?? 0) + 1), dueDate: null, kind: 'PERCENT', value: null, note: null }])}>+ Add a return row</button>
      <p className="help">A % return is a % of each investment, split by the co-investors&apos; shares. Each investment copies this schedule; it can be changed per investment until that investment is approved.</p>
      <div className="row-actions">
        <button className="btn btn-primary" disabled={busy} onClick={async () => { setBusy(true); try { await onSave({ stages: stages.map((x, i) => ({ ...x, stageNo: i + 1 })), returns }); } finally { setBusy(false); } }}>{busy ? 'Saving…' : 'Save schedule'}</button>
        {onCancel && <button className="btn btn-ghost" onClick={onCancel}>Cancel</button>}
      </div>
    </section>
  );
}
