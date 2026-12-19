'use client';
import { PageLoading } from '../../../components/PageLoading';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { GpShell } from '../../../components/GpShell';
import { api, ApiCallError } from '../../../lib/api';
import { CLOSED, DM_LABEL, LEADER_NAME, STATUS_LABEL, statusClass } from '../../../lib/booking';
import { BookingDetail } from '../../../lib/bookings-api';
import { clock12, longDate } from '../../../lib/time';
import { BackLink } from '../../../components/BackLink';

/** V0.5 booking detail: status, details and Withdraw request / Cancel booking until the slot starts (P5-8). */
function Detail() {
  const { ref } = useParams<{ ref: string }>();
  const [b, setB] = useState<BookingDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answerError, setAnswerError] = useState<string | null>(null);
  const load = useCallback(() => api<BookingDetail>(`/bookings/${ref}`).then(setB).catch(() => setMissing(true)), [ref]);
  useEffect(() => {
    load();
  }, [load]);

  async function cancel() {
    setError(null);
    try {
      await api(`/bookings/${ref}/cancel`, { method: 'POST' });
      setConfirm(false);
      load();
    } catch (e) {
      setError(e instanceof ApiCallError ? e.message : 'Something went wrong.');
    }
  }

  async function answer(kind: 'accept' | 'decline') {
    setAnswerError(null);
    try {
      const r = await api<{ referenceId?: string }>(`/bookings/${ref}/alternative/${kind}`, { method: 'POST' });
      if (r.referenceId && r.referenceId !== ref) window.location.replace(`/bookings/${r.referenceId}`);
      else load();
    } catch (e) {
      setAnswerError(e instanceof ApiCallError ? e.message : 'Something went wrong.');
      load();
    }
  }

  if (missing) return <div className="panel"><h1 className="h1">Booking not found</h1><Link className="link" href="/bookings">My bookings</Link></div>;
  if (!b) return <PageLoading />;
  const confirmed = b.status === 'CONFIRMED';
  const line = `${b.cabin.name} · ${longDate(b.date)} · ${clock12(b.slot.start)}–${clock12(b.slot.end)}`;
  const dl = (l: string, v: React.ReactNode) => <div><dt>{l}</dt><dd>{v}</dd></div>;
  return (
    <>
      <BackLink fallback="/bookings">Back</BackLink>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <div><span className="help">Booking Reference ID</span><div className="ref">{b.referenceId}</div></div>
        <span className={statusClass(b.status)}>{STATUS_LABEL[b.status]}</span>
      </div>
      {b.suggestedSlot && (
        <section className="alt">
          <h2 className="section-title">The {LEADER_NAME[b.suggestedSlot.suggestedBy]} suggested another slot</h2>
          <b>{b.suggestedSlot.cabin.name} · {longDate(b.suggestedSlot.date)} · {clock12(b.suggestedSlot.slot.start)}–{clock12(b.suggestedSlot.slot.end)}</b>
          {b.suggestedSlot.note && <p className="body-sm">“{b.suggestedSlot.note}”</p>}
          <span className="help">Both your original slot and this slot are held for you until {new Date(b.suggestedSlot.expiresAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}.</span>
          {answerError && <span className="error" role="alert">{answerError}</span>}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button className="btn btn-primary btn-sm" onClick={() => answer('accept')}>Accept new slot</button>
            <button className="btn btn-outline btn-sm" onClick={() => answer('decline')}>Decline</button>
          </div>
        </section>
      )}
      {/* R23: approved partner wording; no outcome and no QR pass in these states */}
      {b.status === 'CHECKED_IN' && <div className="banner banner-info"><b>You’re checked in.</b> Cabin {b.cabin.name} is yours until {clock12(b.slot.end)}. We’ll remind you 10 minutes before the end.</div>}
      {b.status === 'COMPLETED' && <div className="banner" style={{ background: '#EEF5E3', color: '#3B7A14' }}><b>Meeting completed.</b> Thank you for visiting SGK.</div>}
      {b.status === 'NO_SHOW' && <div className="banner" style={{ background: '#FDF3D3', color: '#8A5E00' }}><b>Marked as no-show.</b> We missed you for {b.cabin.name.charAt(0) + b.cabin.name.slice(1).toLowerCase()}, {longDate(b.date)}, {clock12(b.slot.start)}–{clock12(b.slot.end)}. Book a new slot any time.</div>}
      {b.cancelledBySgk && <div className="banner banner-error"><b>Cancelled by SGK.</b> {b.cancellationReason}. The slot has been released.</div>}
      {b.pendingReschedule && <div className="banner banner-info">Reschedule requested → <b>{b.pendingReschedule.referenceId}</b>. This booking stays reserved until SGK confirms the new slot.</div>}
      {b.rescheduledTo && <div className="banner banner-info">Rescheduled to <Link className="link" href={`/bookings/${b.rescheduledTo}`}>{b.rescheduledTo}</Link>.</div>}
      {b.rescheduleOf && <div className="banner banner-info">Reschedule of <Link className="link" href={`/bookings/${b.rescheduleOf.referenceId}`}>{b.rescheduleOf.referenceId}</Link>.</div>}
      {b.createdBySgk && <span className="badge badge-neutral">Booked by SGK</span>}
      {b.status === 'REJECTED' && <div className="banner banner-error"><b>Not approved.</b> Reason: {b.rejectionReason}. The slot has been released.</div>}
      {b.status === 'EXPIRED' && <div className="banner banner-info">This request expired before it was confirmed, or the suggested slot was not answered in time. The slot has been released.</div>}
      {b.status === 'DECLINED' && <div className="banner banner-info">You declined the suggested slot. Both slots have been released.</div>}
      <section className="panel">
        <h2 className="section-title">{line}</h2>
        <dl className="kvs">
          {dl('Cabin', `${b.cabin.name} · ${b.cabin.descriptor}`)}
          {dl('Slot', `${b.slot.code} · 1 hour`)}
          {dl('Purpose', b.purpose.otherText ? `Other · ${b.purpose.otherText}` : b.purpose.label)}
          {dl('Decision maker', DM_LABEL[b.decisionMaker])}
          {dl('Submitted', new Date(b.submittedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }))}
          {dl('Special requirements', b.specialRequirements.length ? b.specialRequirements.map((r) => r.label).join(', ') : 'None')}
        </dl>
        {b.specialInstructions && <p className="body-sm"><b>Additional instructions:</b> {b.specialInstructions}</p>}
        <div><span className="label">Agenda</span><p className="body-sm" style={{ whiteSpace: 'pre-wrap' }}>{b.agenda}</p></div>
      </section>
      <section className="panel">
        <h2 className="section-title">Guests ({b.guests.length})</h2>
        <ul className="history">{b.guests.map((g, i) => <li key={i}><b>{g.name}</b> · {g.mobileMasked}{g.email ? ` · ${g.email}` : ''}</li>)}</ul>
      </section>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {b.status === 'CONFIRMED' && <Link className="btn btn-primary btn-sm" href={`/bookings/${b.referenceId}/pass`}>Show QR pass</Link>}
        {b.canReschedule && <Link className="btn btn-primary btn-sm" href={`/book?reschedule=${b.referenceId}`}>Reschedule</Link>}
        {b.canCancel && <button className="btn btn-outline btn-sm" style={{ color: '#C40D0D', borderColor: '#C40D0D' }} onClick={() => setConfirm(true)}>{confirmed ? 'Cancel booking' : 'Withdraw request'}</button>}
        {CLOSED.includes(b.status) && <Link className="btn btn-primary btn-sm" href="/book">Book again</Link>}
      </div>
      {confirm && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="c-title">
          <div className="modal">
            <h2 id="c-title" className="section-title">{confirmed ? 'Cancel this booking?' : 'Withdraw this request?'}</h2>
            <p className="body-sm">{line} will be released for other Growth Partners.</p>
            {error && <span className="error" role="alert">{error}</span>}
            <div className="row">
              <button className="btn btn-ghost" onClick={() => setConfirm(false)}>Keep it</button>
              <button className="btn btn-danger" onClick={cancel}>{confirmed ? 'Cancel booking' : 'Withdraw request'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default function Page() {
  return <GpShell>{() => <Detail />}</GpShell>;
}
