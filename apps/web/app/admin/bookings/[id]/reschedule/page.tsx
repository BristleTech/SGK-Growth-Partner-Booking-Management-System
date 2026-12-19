'use client';
import { PageLoading } from '../../../../../components/PageLoading';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { AdminShell } from '../../../../../components/AdminShell';
import { LockIcon } from '../../../../../components/LockIcon';
import { PartnerSlotPicker, Pick } from '../../../../../components/PartnerSlotPicker';
import { api, ApiCallError } from '../../../../../lib/api';
import { DM_LABEL, LEADER_NAME } from '../../../../../lib/booking';
import { shortDay } from '../../../../../lib/ops';
import { clock12, longDate } from '../../../../../lib/time';
import { WorkflowBooking } from '../../../../../lib/workflow';
import { BackIcon, BackLink } from '../../../../../components/BackLink';

/** Approved Phase 7 design: Reschedule for the partner (P7-9 = B, P7-10b = B). Only date, cabin and slot change. */
function Reschedule() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [b, setB] = useState<WorkflowBooking | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [hold, setHold] = useState<{ holdId: string; holdExpiresAt: string } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<WorkflowBooking>(`/admin/bookings/${id}`).then(setB).catch(() => undefined);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [id]);

  async function review() {
    if (!b || !pick) return;
    setBusy(true); setMsg(null);
    try {
      setHold(await api('/admin/booking-holds', { method: 'POST', body: { partnerId: b.partner.id, date: pick.date, cabinCode: pick.cabin.code, slotCode: pick.slotCode } }));
    } catch (e) { setMsg(e instanceof ApiCallError ? e.message : 'Something went wrong.'); } finally { setBusy(false); }
  }
  async function submit() {
    if (!hold) return;
    setBusy(true); setMsg(null);
    try {
      const n = await api<{ id: string }>(`/admin/bookings/${id}/reschedule`, { method: 'POST', body: { holdId: hold.holdId } });
      router.push(`/admin/bookings/${n.id}?done=rescheduled`);
    } catch (e) {
      setMsg(e instanceof ApiCallError ? e.message : 'Something went wrong.');
      if (e instanceof ApiCallError && ['SLOT_NO_LONGER_AVAILABLE', 'REVIEW_HOLD_EXPIRED'].includes(e.code)) setHold(null);
    } finally { setBusy(false); }
  }
  async function back() {
    if (hold) await api(`/admin/booking-holds/${hold.holdId}`, { method: 'DELETE' }).catch(() => undefined);
    setHold(null);
  }

  if (!b) return <PageLoading />;
  if (b.status !== 'CONFIRMED' || b.pendingReschedule) {
    return <div className="panel"><h1 className="h1">This booking can’t be rescheduled</h1><p className="body-sm">Only a confirmed, upcoming booking without a pending reschedule can be rescheduled.</p><BackLink fallback={`/admin/bookings/${id}`}>Back</BackLink></div>;
  }
  const leader = LEADER_NAME[b.decisionMaker];
  const slot = pick?.cabin.slots.find((s) => s.code === pick.slotCode);
  const secs = hold ? Math.max(0, Math.ceil((new Date(hold.holdExpiresAt).getTime() - now) / 1000)) : 0;
  return (
    <>
      <BackLink fallback={`/admin/bookings/${id}`}>Back</BackLink>
      <div><span className="label">Booking · <span style={{ fontFamily: 'var(--font-mono)' }}>{b.referenceId}</span></span><h1 className="h1">Reschedule for the partner</h1></div>
      {msg && <div className="banner banner-error" role="alert">{msg}</div>}
      <div className="flow">
        <div style={{ display: 'grid', gap: 18, minWidth: 0 }}>
          <div className="banner banner-info"><b>Rescheduling {b.referenceId} for {b.partner.name}.</b> Current booking: {b.cabin.name} · {longDate(b.date)} · {clock12(b.slot.start)}–{clock12(b.slot.end)}. It stays reserved until SGK confirms the new slot.</div>
          <section className="panel">
            <h2 className="section-title">New date, cabin and slot</h2>
            <p className="body-sm">The partner’s own availability: one booking per day counts the current booking, so another slot on {shortDay(b.date)} is not offered.</p>
            {b.partner.id && !hold && <PartnerSlotPicker partnerId={b.partner.id} value={pick} onChange={setPick} currentDateLabel={{ [b.date]: 'Current booking' }} />}
            {hold && pick && slot && <p className="body-sm"><b>{pick.cabin.name} · {longDate(pick.date)} · {clock12(slot.start)}–{clock12(slot.end)}</b> — held for this reschedule.</p>}
          </section>
          <section className="panel readonly-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}><h2 className="section-title">Copied to the new booking</h2><span className="locknote"><LockIcon /> Not changeable in a reschedule</span></div>
            <dl className="kvs">
              <div><dt>Guests</dt><dd>{b.guests.map((g) => g.name).join(' · ')}</dd></div>
              <div><dt>Purpose</dt><dd>{b.purpose.otherText ? `Other · ${b.purpose.otherText}` : b.purpose.label}</dd></div>
              <div><dt>Decision maker</dt><dd>{DM_LABEL[b.decisionMaker]}</dd></div>
              <div><dt>Special instructions</dt><dd>{b.specialRequirements.map((r) => r.label).join(' · ') || 'None'}</dd></div>
            </dl>
            <div><span className="help">Agenda</span><p className="body-sm" style={{ whiteSpace: 'pre-wrap' }}>{b.agenda}</p></div>
          </section>
        </div>
        <aside className="panel summary summary-top" aria-label="Summary">
          <h2 className="section-title">Summary</h2>
          <dl>
            <div><dt>Current</dt><dd>{b.cabin.name} · {shortDay(b.date)} · {clock12(b.slot.start)}</dd></div>
            <div><dt>New</dt><dd>{pick && slot ? `${pick.cabin.name} · ${shortDay(pick.date)} · ${clock12(slot.start)}–${clock12(slot.end)}` : '—'}</dd></div>
            <div><dt>New reference</dt><dd>Issued on submission, linked to {b.referenceId}</dd></div>
          </dl>
          <div className="banner" style={{ background: '#FDF3D3', color: '#8A5E00' }}>{leader ? `The ${leader} approves the new slot again. ` : ''}After Admin confirms the new booking, {b.referenceId} becomes Rescheduled and its original slot is released.</div>
          <p className="help">If the new request is rejected, declined, expires or is cancelled, the current booking stays Confirmed.</p>
          <p className="help">Only one pending reschedule per booking.</p>
          {hold && secs > 0 ? (
            <>
              <div className="banner banner-info hold" role="status"><span>New slot held.</span><b aria-label="Time left">{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}</b></div>
              <button className="btn btn-primary" disabled={busy} onClick={submit}>Submit reschedule</button>
              <button className="btn btn-ghost btn-sm" onClick={back}><BackIcon />Back</button>
            </>
          ) : (
            <>
              {hold && <div className="banner banner-error">The 5-minute hold has ended. Review again to hold the slot.</div>}
              <button className="btn btn-primary" disabled={busy || !pick} onClick={review}>Review reschedule</button>
              <p className="help">The new slot is held for 5 minutes once you open Review.</p>
            </>
          )}
        </aside>
      </div>
    </>
  );
}

export default function Page() {
  return <AdminShell need="booking.modify">{() => <Reschedule />}</AdminShell>;
}
