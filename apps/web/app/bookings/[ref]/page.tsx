'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { GpShell } from '../../../components/GpShell';
import { api, ApiCallError } from '../../../lib/api';
import { CLOSED, DM_LABEL, STATUS_LABEL, statusClass } from '../../../lib/booking';
import { BookingDetail } from '../../../lib/bookings-api';
import { clock12, longDate } from '../../../lib/time';

/** V0.5 booking detail: status, details and Withdraw request / Cancel booking until the slot starts (P5-8). */
function Detail() {
  const { ref } = useParams<{ ref: string }>();
  const [b, setB] = useState<BookingDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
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

  if (missing) return <div className="panel"><h1 className="h1">Booking not found</h1><Link className="link" href="/bookings">My bookings</Link></div>;
  if (!b) return null;
  const confirmed = b.status === 'CONFIRMED';
  const line = `${b.cabin.name} · ${longDate(b.date)} · ${clock12(b.slot.start)}–${clock12(b.slot.end)}`;
  const dl = (l: string, v: React.ReactNode) => <div><dt>{l}</dt><dd>{v}</dd></div>;
  return (
    <>
      <Link className="link" href="/bookings">← My bookings</Link>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <div><span className="help">Booking Reference ID</span><div className="ref">{b.referenceId}</div></div>
        <span className={statusClass(b.status)}>{STATUS_LABEL[b.status]}</span>
      </div>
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
