'use client';
import { PageLoading } from '../../components/PageLoading';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../components/AdminShell';
import { CheckInModal, CompleteModal, HandoverModal, NoShowModal } from '../../components/ReceptionModals';
import { api, ApiCallError } from '../../lib/api';
import { BADGE, RCard, RView } from '../../lib/reception';
import { STATUS_LABEL, statusClass } from '../../lib/booking';
import { clock12, longDate } from '../../lib/time';

interface Hit { id: string; referenceId: string; status: string; partnerName: string; gpId: string; date: string; notToday: boolean; cabin: { name: string }; slot: { start: string; end: string }; guests: Array<{ name: string; mobile: string }> }

/** Approved Phase 10 design: the Reception board (V0.5 lanes) for Reception and Admin (checkin.create). */
function Board({ can }: { can: (p: string) => boolean }) {
  const [data, setData] = useState<{ date: string; now: string; items: RCard[] } | null>(null);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  const [modal, setModal] = useState<null | { kind: 'checkin' | 'noshow' | 'complete'; card: RCard } | { kind: 'handover'; view: RView }>(null);
  const load = useCallback(() => api<{ date: string; now: string; items: RCard[] }>('/reception/today').then(setData).catch(() => undefined), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);
  async function search(e: FormEvent) {
    e.preventDefault();
    setSearchErr(null);
    try {
      setHits((await api<{ items: Hit[] }>(`/reception/bookings/search?q=${encodeURIComponent(q.trim())}`)).items); // one audited search per submit (R20)
    } catch (err) { setSearchErr(err instanceof ApiCallError ? err.message : 'Something went wrong.'); setHits(null); }
  }
  if (!data) return <PageLoading />;
  const lane = (l: RCard['lane']) => data.items.filter((c) => c.lane === l);
  const card = (c: RCard) => (
    <article className="rc" key={c.id}>
      <div className="top">
        <div style={{ minWidth: 0, display: 'grid', gap: 2 }}>
          <span><b>{c.partnerName}</b>{c.firstGuestName && <span className="help"> + {c.firstGuestName}{c.guestCount > 1 ? ` +${c.guestCount - 1}` : ''}</span>}</span>
          <span className="body-sm">{c.cabin.name} · {clock12(c.slot.start)}–{clock12(c.slot.end)}</span>
          <span className="help" style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{c.referenceId}</span>
        </div>
        <span className={`badge ${BADGE[c.badge]?.[1] ?? 'badge-neutral'}`}>{c.badge === 'LATE' ? c.detail : BADGE[c.badge]?.[0] ?? c.badge}</span>
      </div>
      {c.lane === 'IN_MEETING' && <div className={`left${c.badge === 'ALERT_10' ? ' alert' : c.badge === 'OVERRUN' ? ' over' : ''}`}>{c.badge === 'OVERRUN' ? `Slot ended at ${clock12(c.slot.end)}` : `${c.detail} · ends ${clock12(c.slot.end)}`}{c.partnerNotified ? ' · partner notified' : ''}</div>}
      {c.outcome && <div className="body-sm">Outcome: {c.outcome.label}{c.outcome.followUp ? ` · Follow-up ${longDate(c.outcome.followUp.date)} · ${c.outcome.followUp.owner}` : ''}</div>}
      {c.lane !== 'DONE' && (
        <div className="acts">
          {c.actions.includes('CHECK_IN') && <button className="btn btn-primary btn-sm" onClick={() => setModal({ kind: 'checkin', card: c })}>Check in</button>}
          {c.actions.includes('NO_SHOW') && can('booking.no_show') && <button className="btn btn-outline btn-sm" onClick={() => setModal({ kind: 'noshow', card: c })}>Mark no-show</button>}
          {c.actions.includes('COMPLETE') && can('meeting.complete') && <button className="btn btn-primary btn-sm" onClick={() => setModal({ kind: 'complete', card: c })}>Mark completed</button>}
          <Link className="btn btn-ghost btn-sm" href={`/reception/bookings/${c.id}`}>Open booking</Link>
        </div>
      )}
    </article>
  );
  return (
    <>
      <div><span className="label">{longDate(data.date)} · {new Date(data.now).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })}</span><h1 className="h1">Reception</h1></div>
      <section className="panel">
        <form onSubmit={search} style={{ display: 'grid', gap: 10 }}>
          <label className="label" htmlFor="rq">Find a booking</label>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <input id="rq" className="input" style={{ flex: 1, minWidth: 240 }} placeholder="Reference ID, GP ID, mobile, partner or guest name" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn btn-outline" type="submit">Search</button>
            <Link className="btn btn-outline" href="/scan">Scan QR pass</Link>
          </div>
        </form>
        <p className="help">Shows confirmed, checked-in, completed and no-show bookings. Mobile numbers appear masked.</p>
        {searchErr && <span className="error" role="alert">{searchErr}</span>}
        {hits && (hits.length ? (
          <div style={{ display: 'grid', gap: 8 }}>{hits.map((h) => (
            <Link key={h.id} href={`/reception/bookings/${h.id}`} className="partner-pick" style={{ textDecoration: 'none' }}>
              <span style={{ flex: 1, display: 'grid', gap: 2 }}>
                <span style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}><b>{h.partnerName}</b><span className="help">{h.gpId}</span><span className={statusClass(h.status)}>{STATUS_LABEL[h.status]}</span></span>
                <span className="body-sm">{h.cabin.name} · {longDate(h.date)} · {clock12(h.slot.start)} · <span style={{ fontFamily: 'var(--font-mono)' }}>{h.referenceId}</span></span>
                <span className="help">{h.guests.map((g) => `${g.name} ${g.mobile}`).join(' · ')}</span>
                {h.notToday && h.status === 'CONFIRMED' && <span className="help" style={{ color: '#8A5E00' }}>This booking is for {longDate(h.date)}, not today.</span>}
              </span>
            </Link>
          ))}</div>
        ) : <p className="body-sm">No booking matches “{q}”.</p>)}
      </section>
      <div className="lanes">
        <section><h2 className="lane-title">Expected <span>{lane('EXPECTED').length}</span></h2>{lane('EXPECTED').map(card)}{!lane('EXPECTED').length && <p className="help">No more arrivals today.</p>}</section>
        <section><h2 className="lane-title">In meeting <span>{lane('IN_MEETING').length}</span></h2>{lane('IN_MEETING').map(card)}{!lane('IN_MEETING').length && <p className="help">No meetings in progress.</p>}</section>
        <section><h2 className="lane-title">Done <span>{lane('DONE').length}</span></h2>{lane('DONE').map(card)}{!lane('DONE').length && <p className="help">Nothing completed yet today.</p>}</section>
      </div>
      {modal?.kind === 'checkin' && <CheckInModal id={modal.card.id} onClose={() => setModal(null)} onDone={(v) => { setModal({ kind: 'handover', view: v }); load(); }} />}
      {modal?.kind === 'handover' && <HandoverModal v={modal.view} onClose={() => setModal(null)} />}
      {modal?.kind === 'noshow' && <NoShowModal v={modal.card} onClose={() => setModal(null)} onDone={() => { setModal(null); load(); }} />}
      {modal?.kind === 'complete' && <CompleteModal v={modal.card} onClose={() => setModal(null)} onDone={() => { setModal(null); load(); }} />}
    </>
  );
}

export default function Page() {
  return <AdminShell need="checkin.create">{(me) => <Board can={(p) => me.permissions.includes(p)} />}</AdminShell>;
}
