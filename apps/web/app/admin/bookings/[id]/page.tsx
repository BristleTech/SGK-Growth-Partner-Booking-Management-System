'use client';
import { PageLoading } from '../../../../components/PageLoading';
import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { AdminShell } from '../../../../components/AdminShell';
import { BookingFacts } from '../../../../components/BookingFacts';
import { CancelModal, RejectModal } from '../../../../components/RejectModal';
import { CheckInModal, CompleteModal, HandoverModal, NoShowModal } from '../../../../components/ReceptionModals';
import { RView, receptionView } from '../../../../lib/reception';
import { api, ApiCallError } from '../../../../lib/api';
import { DM_LABEL, LEADER_NAME, STATUS_LABEL, statusClass } from '../../../../lib/booking';
import { clock12, longDate } from '../../../../lib/time';
import { WorkflowBooking } from '../../../../lib/workflow';
import { BackLink } from '../../../../components/BackLink';

interface Check { key: string; label: string; passed: boolean; detail: string }

/** V0.5 Admin booking detail (P6-1): Send to the leader, Confirm / Approve & confirm (8 checks), Reject. Nothing from Phase 7. */
function Detail({ can }: { can: (p: string) => boolean }) {
  const { id } = useParams<{ id: string }>();
  const [b, setB] = useState<WorkflowBooking | null>(null);
  const [modal, setModal] = useState<null | 'route' | 'confirm' | 'reject' | 'cancel'>(null);
  const done = useSearchParams().get('done');
  const [rv, setRv] = useState<RView | null>(null);
  const [hv, setHv] = useState<RView | null>(null);
  const [rmodal, setRmodal] = useState<null | 'checkin' | 'handover' | 'noshow' | 'complete'>(null);
  const [note, setNote] = useState('');
  const [checks, setChecks] = useState<Check[]>([]);
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const DONE: Record<string, string> = {
    edited: 'Booking updated.', moved: 'Booking moved. Same reference.', 'moved-leader': 'Booking moved. It has gone back to the leader for approval.',
    rescheduled: 'Reschedule created. It follows the normal approval path; the original stays reserved until this is confirmed.',
  };
  const [toast, setToast] = useState<string | null>(done ? DONE[done] ?? null : null);
  const load = useCallback(() => {
    api<WorkflowBooking>(`/admin/bookings/${id}`).then((x) => {
      setB(x);
      // Reception actions use the same Reception endpoints and timing rules (Admin has checkin.create).
      if (['CONFIRMED', 'CHECKED_IN'].includes(x.status) && can('checkin.create')) receptionView(id).then(setRv).catch(() => setRv(null));
      else setRv(null);
    }).catch(() => setB(null));
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    load();
  }, [load]);

  async function run(fn: () => Promise<unknown>, done: string) {
    setError(null);
    try {
      await fn();
      setModal(null);
      setToast(done);
      load();
    } catch (e) {
      setError(e instanceof ApiCallError ? e.message : 'Something went wrong.');
      if (e instanceof ApiCallError && e.code === 'CONFIRMATION_CHECK_FAILED') setChecks((e.details?.checks as Check[]) ?? checks);
    }
  }

  async function openConfirm() {
    setError(null);
    setVerified(false);
    setChecks((await api<{ checks: Check[] }>(`/admin/bookings/${id}/confirmation-check`)).checks);
    setModal('confirm');
  }

  if (!b) return <PageLoading />;
  const leader = LEADER_NAME[b.decisionMaker];
  const direct = b.decisionMaker === 'NONE';
  const line = `${b.partner.name} · ${b.cabin.name} · ${longDate(b.date)} · ${clock12(b.slot.start)}–${clock12(b.slot.end)}`;
  const bad = checks.filter((c) => !c.passed).length;
  const canRoute = b.status === 'UNDER_REVIEW' && !direct && can('booking.route');
  const canConfirm = ((b.status === 'UNDER_REVIEW' && direct) || b.status === 'AWAITING_CONFIRMATION') && can('booking.confirm');
  const canReject = ['UNDER_REVIEW', 'AWAITING_CONFIRMATION'].includes(b.status) && can('booking.reject');
  const started = new Date(`${b.date}T${b.slot.start}:00+05:30`).getTime() <= Date.now();
  const open = ['UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED', 'AWAITING_CONFIRMATION', 'CONFIRMED'].includes(b.status) && !started;
  const canEdit = open && can('booking.modify');
  const canMove = open && b.status !== 'NEW_SLOT_SUGGESTED' && !b.pendingReschedule && can('booking.modify');
  const canResched = b.status === 'CONFIRMED' && !started && !b.pendingReschedule && can('booking.modify');
  const canCancel = open && can('booking.cancel');

  return (
    <>
      <BackLink fallback="/admin/bookings">Back</BackLink>
      {toast && <div className="banner banner-info" role="status">{toast}</div>}
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <div><span className="help">Booking Reference ID</span><div className="ref">{b.referenceId}</div></div>
        <span className={statusClass(b.status)}>{STATUS_LABEL[b.status]}</span>
      </div>
      <div className="cols">
        <div style={{ display: 'grid', gap: 18, minWidth: 0 }}><BookingFacts b={b} showFullMobiles /></div>
        <div style={{ display: 'grid', gap: 18, alignContent: 'start' }}>
          <section className="panel">
            <h2 className="section-title">Next step</h2>
            {b.status === 'AWAITING_LEADERSHIP' && <p className="body-sm">Waiting for the {leader}’s decision.</p>}
            {b.suggestedSlot && (
              <div className="alt"><b>The {LEADER_NAME[b.suggestedSlot.suggestedBy]} suggested another slot</b>
                <span>{b.suggestedSlot.cabin.name} · {longDate(b.suggestedSlot.date)} · {clock12(b.suggestedSlot.slot.start)}–{clock12(b.suggestedSlot.slot.end)}</span>
                <span className="help">Both slots are held until {new Date(b.suggestedSlot.expiresAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}.</span></div>
            )}
            {b.approvalNote && <p className="body-sm"><b>Note from the {leader}:</b> {b.approvalNote}</p>}
            {b.routingNote && <p className="help">Your note for the {leader}: “{b.routingNote}”</p>}
            {b.rejectionReason && <div className="banner banner-error"><b>Rejected{b.rejectedBy ? ` by ${b.rejectedBy === 'ADMIN' ? 'SGK admin' : `the ${LEADER_NAME[b.rejectedBy]}`}` : ''}:</b> {b.rejectionReason}</div>}
            {canRoute && <button className="btn btn-primary" onClick={() => { setNote(''); setError(null); setModal('route'); }}>Send to the {leader}</button>}
            {canConfirm && <button className="btn btn-primary" onClick={openConfirm}>{direct && b.status === 'UNDER_REVIEW' ? 'Approve & confirm' : 'Confirm booking'}</button>}
            {canReject && <button className="btn btn-ghost" style={{ color: '#C40D0D' }} onClick={() => { setError(null); setModal('reject'); }}>Reject request</button>}
            {direct && <p className="help">No specific person was requested, so SGK admin approves operationally. It is never sent to a leader.</p>}
            {!canRoute && !canConfirm && !canReject && !b.suggestedSlot && b.status !== 'AWAITING_LEADERSHIP' && <p className="help">No action needed.</p>}
          </section>
          {(canEdit || canMove || canResched || canCancel) && (
            <section className="panel">
              <h2 className="section-title">Manage booking</h2>
              {canEdit && <Link className="btn btn-outline btn-sm" href={`/admin/bookings/${id}/edit`}>Edit booking</Link>}
              {canMove && <Link className="btn btn-outline btn-sm" href={`/admin/bookings/${id}/move`}>Change cabin/slot</Link>}
              {canResched && <Link className="btn btn-outline btn-sm" href={`/admin/bookings/${id}/reschedule`}>Reschedule for the partner</Link>}
              {canCancel && <button className="btn btn-ghost btn-sm" style={{ color: '#C40D0D' }} onClick={() => { setError(null); setModal('cancel'); }}>Cancel booking</button>}
            </section>
          )}
          {(b.status === 'CONFIRMED' || b.status === 'CHECKED_IN') && rv && (rv.actions.includes('CHECK_IN') || rv.actions.includes('NO_SHOW') || rv.actions.includes('COMPLETE')) && (
            <section className="panel">
              <h2 className="section-title">Reception</h2>
              {rv.actions.includes('CHECK_IN') && can('checkin.create') && <button className="btn btn-primary btn-sm" onClick={() => setRmodal('checkin')}>Check in</button>}
              {rv.actions.includes('NO_SHOW') && can('booking.no_show') && <button className="btn btn-outline btn-sm" onClick={() => setRmodal('noshow')}>Mark no-show</button>}
              {rv.actions.includes('COMPLETE') && can('meeting.complete') && <button className="btn btn-primary btn-sm" onClick={() => setRmodal('complete')}>Mark completed</button>}
            </section>
          )}
          {(b.checkIn || b.outcome || b.noShowAt) && (
            <section className="panel">
              <h2 className="section-title">Meeting</h2>
              <dl className="kvs">
                {b.checkIn && <div><dt>Checked in</dt><dd>{new Date(b.checkIn.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} by {b.checkIn.by} · {b.checkIn.guestsPresent} guest{b.checkIn.guestsPresent > 1 ? 's' : ''} · {b.checkIn.method === 'QR_SCAN' ? 'QR scan' : 'Search'}{b.checkIn.notes ? ` · “${b.checkIn.notes}”` : ''}</dd></div>}
                {b.noShowAt && <div><dt>No-show</dt><dd>Marked {new Date(b.noShowAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}{b.noShowBy ? ` by ${b.noShowBy}` : ''}</dd></div>}
                {b.outcome && <div><dt>Outcome</dt><dd><b>{b.outcome.label}</b>{b.outcome.notes ? ` · ${b.outcome.notes}` : ''}{b.outcome.followUp ? <><br /><span className="help">Follow-up {longDate(b.outcome.followUp.date)} · {b.outcome.followUp.owner}</span></> : null}</dd></div>}
              </dl>
            </section>
          )}
          {(b.rescheduleOf || b.rescheduledTo || b.pendingReschedule || b.createdBySgk || b.cancelledBySgk) && (
            <section className="panel">
              <h2 className="section-title">Related</h2>
              {b.createdBySgk && <span className="badge badge-neutral">Booked by SGK admin</span>}
              {b.rescheduleOf && <p className="body-sm">Reschedule of <span style={{ fontFamily: 'var(--font-mono)' }}>{b.rescheduleOf.referenceId}</span> ({STATUS_LABEL[b.rescheduleOf.status]})</p>}
              {b.pendingReschedule && <p className="body-sm">Reschedule requested → <span style={{ fontFamily: 'var(--font-mono)' }}>{b.pendingReschedule.referenceId}</span> ({STATUS_LABEL[b.pendingReschedule.status]})</p>}
              {b.rescheduledTo && <p className="body-sm">Rescheduled to <span style={{ fontFamily: 'var(--font-mono)' }}>{b.rescheduledTo}</span></p>}
              {b.cancelledBySgk && <p className="body-sm"><b>Cancelled by SGK:</b> {b.cancellationReason}</p>}
            </section>
          )}
        </div>
      </div>

      {modal === 'route' && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="rt-title">
          <div className="modal">
            <h2 id="rt-title" className="section-title">Send to the {leader}</h2>
            <p className="body-sm">{line}</p>
            <div className="handover"><span className="help">Requested by the partner</span><b>{leader}</b>
              <span className="body-sm">Only this person receives the request. It is never re-routed to another leader.</span></div>
            <p className="help">The cabin stays reserved. The {leader} confirms their own availability when deciding. You confirm the booking after they approve.</p>
            <label className="label" htmlFor="rt-note">Note for the {leader} (optional)</label>
            <textarea id="rt-note" className="input" maxLength={500} placeholder="e.g. Partner verified, documents ready" value={note} onChange={(e) => setNote(e.target.value)} />
            {error && <span className="error" role="alert">{error}</span>}
            <div className="row">
              <button className="btn btn-ghost" onClick={() => setModal(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={() => run(() => api(`/admin/bookings/${id}/route`, { method: 'POST', body: { note } }), `Sent to the ${leader}.`)}>Send to the {leader}</button>
            </div>
          </div>
        </div>
      )}

      {modal === 'confirm' && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="cf-title">
          <div className="modal">
            <h2 id="cf-title" className="section-title">{direct && b.status === 'UNDER_REVIEW' ? 'Approve & confirm' : 'Confirm booking'}</h2>
            <p className="body-sm">{line}</p>
            <p className="help">{direct ? 'No specific person was requested, so Admin approves operationally. Leadership can see it under “For information”.' : 'Leadership decision is recorded. Your operational confirmation confirms the booking.'}</p>
            <ul className="checks">{checks.map((c) => <li key={c.key} className={c.passed ? 'is-ok' : 'is-bad'}><b>{c.passed ? '✓' : '✗'} {c.label}</b><small>{c.detail}</small></li>)}</ul>
            {bad ? <div className="banner banner-error">{bad} check{bad > 1 ? 's' : ''} failed. Resolve before confirming.</div> : (
              <label className="check"><input type="checkbox" checked={verified} onChange={(e) => setVerified(e.target.checked)} /><span>I have verified these details</span></label>
            )}
            {error && <span className="error" role="alert">{error}</span>}
            <div className="row">
              <button className="btn btn-ghost" onClick={() => setModal(null)}>Cancel</button>
              {!bad && <button className="btn btn-primary" disabled={!verified} onClick={() => run(() => api(`/admin/bookings/${id}/confirm`, { method: 'POST', body: { verified } }), 'Booking confirmed.')}>{direct && b.status === 'UNDER_REVIEW' ? 'Approve & confirm' : 'Confirm booking'}</button>}
            </div>
          </div>
        </div>
      )}

      {rmodal === 'checkin' && <CheckInModal id={id} onClose={() => setRmodal(null)} onDone={(x) => { setHv(x); setRmodal('handover'); load(); }} />}
      {rmodal === 'handover' && hv && <HandoverModal v={hv} onClose={() => setRmodal(null)} />}
      {rmodal === 'noshow' && rv && <NoShowModal v={rv} onClose={() => setRmodal(null)} onDone={() => { setRmodal(null); load(); }} />}
      {rmodal === 'complete' && rv && <CompleteModal v={rv} onClose={() => setRmodal(null)} onDone={() => { setRmodal(null); load(); }} />}
      {modal === 'cancel' && (
        <CancelModal line={line} error={error} onCancel={() => setModal(null)}
          onConfirm={(reasonCode, message) => run(() => api(`/admin/bookings/${id}/cancel`, { method: 'POST', body: { reasonCode, message } }), 'Booking cancelled. The cabin slot was released.')} />
      )}
      {modal === 'reject' && (
        <RejectModal line={line} error={error} onCancel={() => setModal(null)}
          onConfirm={(reasonCode, message) => run(() => api(`/admin/bookings/${id}/reject`, { method: 'POST', body: { reasonCode, message } }), 'Request rejected. The cabin slot was released.')} />
      )}
      <p className="help">Decision maker: {DM_LABEL[b.decisionMaker]}</p>
    </>
  );
}

export default function Page() {
  return <AdminShell need="booking.view.all">{(me) => <Suspense><Detail can={(p) => me.permissions.includes(p)} /></Suspense>}</AdminShell>;
}
