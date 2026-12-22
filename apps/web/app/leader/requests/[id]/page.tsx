'use client';
import { PageLoading } from '../../../../components/PageLoading';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { BookingFacts } from '../../../../components/BookingFacts';
import { LeaderShell } from '../../../../components/LeaderShell';
import { RejectModal } from '../../../../components/RejectModal';
import { api, ApiCallError } from '../../../../lib/api';
import { STATUS_LABEL, shortDate, statusClass } from '../../../../lib/booking';
import { clock12, longDate } from '../../../../lib/time';
import { WorkflowBooking } from '../../../../lib/workflow';
import { BackLink } from '../../../../components/BackLink';

interface Opt { date: string; cabinCode: string; cabinName: string; slotCode: string; start: string; end: string }

/** V0.5 leader request: Approve, Reject, Suggest another slot (only own role, only while Awaiting leadership). */
function Request() {
  const { id } = useParams<{ id: string }>();
  const [b, setB] = useState<WorkflowBooking | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [modal, setModal] = useState<null | 'approve' | 'reject' | 'suggest'>(null);
  const [note, setNote] = useState('');
  const [dates, setDates] = useState<Array<{ date: string; count: number }>>([]);
  const [date, setDate] = useState<string | null>(null);
  const [opts, setOpts] = useState<Opt[]>([]);
  const [pick, setPick] = useState<Opt | null>(null);
  const [needsScreen, setNeedsScreen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const load = useCallback(() => api<WorkflowBooking>(`/leadership/requests/${id}`).then(setB).catch((e) => setMissing(e instanceof ApiCallError ? e.message : 'Not found')), [id]);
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
    }
  }

  async function openSuggest() {
    setError(null); setNote(''); setPick(null);
    const r = await api<{ dates: Array<{ date: string; count: number }>; needsPresentationScreen: boolean }>(`/leadership/requests/${id}/suggestion-options`);
    setDates(r.dates); setNeedsScreen(r.needsPresentationScreen);
    if (r.dates[0]) await chooseDate(r.dates[0].date);
    setModal('suggest');
  }
  async function chooseDate(d: string) {
    setDate(d); setPick(null);
    setOpts((await api<{ options: Opt[] }>(`/leadership/requests/${id}/suggestion-options?date=${d}`)).options);
  }

  if (missing) return <div className="panel"><h1 className="h1">{missing}</h1><Link className="link" href="/leader">Meeting requests</Link></div>;
  if (!b) return <PageLoading />;
  const line = `${b.partner.name} · ${b.cabin.name} · ${longDate(b.date)} · ${clock12(b.slot.start)}–${clock12(b.slot.end)}`;
  return (
    <>
      <BackLink fallback="/leader">Back</BackLink>
      {toast && <div className="banner banner-info" role="status">{toast}</div>}
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <div><span className="help">Booking Reference ID</span><div className="ref">{b.referenceId}</div></div>
        <span className={statusClass(b.status)}>{STATUS_LABEL[b.status]}</span>
      </div>
      {b.readOnly && <div className="banner banner-info">For information only. The partner asked for no specific person; SGK admin confirmed it. No action needed.</div>}
      {b.routingNote && <div className="banner banner-info"><b>Note from SGK admin:</b> {b.routingNote}</div>}
      {b.canDecide && (
        <section className="panel" style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button className="btn btn-primary btn-sm" onClick={() => { setNote(''); setError(null); setModal('approve'); }}>Approve</button>
          <button className="btn btn-outline btn-sm" onClick={openSuggest}>Suggest another slot</button>
          <button className="btn btn-ghost btn-sm" style={{ color: '#C40D0D' }} onClick={() => { setError(null); setModal('reject'); }}>Reject</button>
        </section>
      )}
      <BookingFacts b={b} />

      {modal === 'approve' && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="ap-title">
          <div className="modal">
            <h2 id="ap-title" className="section-title">Approve this meeting?</h2>
            <p className="body-sm">{line}</p>
            <label className="label" htmlFor="ap-note">Note to SGK admin (optional)</label>
            <textarea id="ap-note" className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            {error && <span className="error" role="alert">{error}</span>}
            <div className="row">
              <button className="btn btn-ghost" onClick={() => setModal(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={() => run(() => api(`/leadership/requests/${id}/approve`, { method: 'POST', body: { note } }), 'Approved. SGK admin will confirm the booking.')}>Approve</button>
            </div>
          </div>
        </div>
      )}
      {modal === 'reject' && (
        <RejectModal line={line} error={error} onCancel={() => setModal(null)}
          onConfirm={(reasonCode, message) => run(() => api(`/leadership/requests/${id}/reject`, { method: 'POST', body: { reasonCode, message } }), 'Rejected. The cabin slot was released.')} />
      )}
      {modal === 'suggest' && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="sg-title">
          <div className="modal viewer">
            <h2 id="sg-title" className="section-title">Suggest another slot</h2>
            <p className="body-sm">{line}</p>
            <div className="chips">{dates.map((d) => <button key={d.date} className={`chip${d.date === date ? ' on' : ''}`} aria-pressed={d.date === date} onClick={() => chooseDate(d.date)}>{shortDate(d.date)} · {d.count}</button>)}</div>
            <span className="label">Available on {date ? shortDate(date) : '—'}{needsScreen ? ' · cabins with a Presentation Screen only (requested)' : ''} · fits {b.guestCount + 1} people</span>
            <div className="opt-grid">
              {opts.map((o) => {
                const on = pick?.cabinCode === o.cabinCode && pick?.slotCode === o.slotCode;
                return <button key={`${o.cabinCode}${o.slotCode}`} className={`choice${on ? ' on' : ''}`} aria-pressed={on} onClick={() => setPick(o)}>{o.cabinName} · {clock12(o.start)}</button>;
              })}
              {!opts.length && <p className="help">No suitable slots on this date.</p>}
            </div>
            <label className="label" htmlFor="sg-note">Note to the partner (optional)</label>
            <textarea id="sg-note" className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            <p className="help">Both the original and the suggested slot are held for the partner for up to 24 hours.</p>
            {error && <span className="error" role="alert">{error}</span>}
            <div className="row">
              <button className="btn btn-ghost" onClick={() => setModal(null)}>Cancel</button>
              <button className="btn btn-primary" disabled={!pick} onClick={() => pick && run(() => api(`/leadership/requests/${id}/suggest-slot`, { method: 'POST', body: { date: pick.date, cabinCode: pick.cabinCode, slotCode: pick.slotCode, note } }), 'Slot suggested. The partner has been asked to accept or decline.')}>Suggest this slot</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default function Page() {
  return <LeaderShell>{() => <Request />}</LeaderShell>;
}
