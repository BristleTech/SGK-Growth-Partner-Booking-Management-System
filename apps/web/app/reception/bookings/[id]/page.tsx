'use client';
import { PageLoading } from '../../../../components/PageLoading';
import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { AdminShell } from '../../../../components/AdminShell';
import { CheckInModal, CompleteModal, HandoverModal, NoShowModal } from '../../../../components/ReceptionModals';
import { BADGE, RView, receptionView } from '../../../../lib/reception';
import { clock12, longDate } from '../../../../lib/time';
import { BackLink } from '../../../../components/BackLink';

const STATUS: Record<string, [string, string]> = { CONFIRMED: ['Confirmed', 'badge-ok'], CHECKED_IN: ['Checked in', 'badge-info'], COMPLETED: ['Completed', 'badge-neutral'], NO_SHOW: ['No-show', 'badge-bad'] };

/** Approved Phase 10 design: Reception booking view — operational information only (R22: no agenda; R15: no outcome). */
function View({ can }: { can: (p: string) => boolean }) {
  const { id } = useParams<{ id: string }>();
  const [v, setV] = useState<RView | null>(null);
  const [missing, setMissing] = useState(false);
  const [modal, setModal] = useState<null | 'checkin' | 'noshow' | 'complete' | 'handover'>(null);
  const load = useCallback(() => receptionView(id).then(setV).catch(() => setMissing(true)), [id]);
  useEffect(() => {
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [load]);
  if (missing) return <div className="panel"><h1 className="h1">Booking not found</h1><BackLink fallback="/reception">Back</BackLink></div>;
  if (!v) return <PageLoading />;
  const noShowFrom = new Date(v.noShowFrom).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
  return (
    <>
      <BackLink fallback="/reception">Back</BackLink>
      <div><span className="label">Reception booking view</span><h1 className="h1">{v.partnerName}</h1></div>
      <div className="flow">
        <section className="panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <div style={{ display: 'grid', gap: 2 }}><span className="label">Booking Reference ID</span><span className="ref" style={{ fontSize: 20 }}>{v.referenceId}</span></div>
            <span className={`badge ${STATUS[v.status][1]}`}>{STATUS[v.status][0]}</span>
          </div>
          <dl className="kvs">
            <div><dt>Growth Partner</dt><dd>{v.partnerName} · {v.gpId}</dd></div>
            <div><dt>Date</dt><dd>{longDate(v.date)}</dd></div>
            <div><dt>Slot</dt><dd>{clock12(v.slot.start)}–{clock12(v.slot.end)} · {v.slot.code}</dd></div>
            <div><dt>Cabin</dt><dd><span className="cabin-name">{v.cabin.name}</span> · up to {v.cabin.capacityTotal} people</dd></div>
            <div><dt>Decision maker</dt><dd>{v.decisionMaker}</dd></div>
            <div><dt>Purpose</dt><dd>{v.purpose ?? '—'}</dd></div>
          </dl>
          <h3 className="section-title" style={{ fontSize: 16 }}>Guests</h3>
          <ul className="history">{v.guests.map((g, i) => <li key={i}><span>{g.name}</span><span style={{ fontFamily: 'var(--font-mono)' }}>{g.mobile}</span></li>)}</ul>
          <h3 className="section-title" style={{ fontSize: 16 }}>To prepare</h3>
          <p className="body-sm">{v.toPrepare.join(' · ') || 'Nothing extra'}{v.specialInstructions ? ` · ${v.specialInstructions}` : ''}</p>
          {v.checkIn && (
            <>
              <h3 className="section-title" style={{ fontSize: 16 }}>Check-in</h3>
              <dl className="kvs">
                <div><dt>Checked in</dt><dd>{new Date(v.checkIn.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })} by {v.checkIn.by} ({v.checkIn.byRole === 'RECEPTION' ? 'Reception' : 'Admin'})</dd></div>
                <div><dt>Guests present</dt><dd>{v.checkIn.guestsPresent} of {v.guestCount}</dd></div>
                <div><dt>Method</dt><dd>{v.checkIn.method === 'QR_SCAN' ? 'QR scan' : 'Search'}</dd></div>
              </dl>
            </>
          )}
        </section>
        <aside className="panel summary summary-top">
          {v.status === 'CONFIRMED' && (
            <>
              <h2 className="section-title">Reception</h2>
              {v.arrivingEarly && <div className="banner banner-info">Arriving more than 30 minutes early.</div>}
              {v.actions.includes('CHECK_IN') ? <button className="btn btn-primary" onClick={() => setModal('checkin')}>Check in</button>
                : <p className="help">{v.today ? 'Check-in closed when the slot ended.' : `Check-in opens on ${longDate(v.date)}.`}</p>}
              {can('booking.no_show') && <button className="btn btn-outline" disabled={!v.actions.includes('NO_SHOW')} onClick={() => setModal('noshow')}>Mark no-show</button>}
              {!v.actions.includes('NO_SHOW') && <p className="help">No-show can be marked from {noShowFrom} (start + {v.graceMinutes}-minute grace).</p>}
              {v.today && v.actions.includes('CHECK_IN') && <p className="help">Check-in closes when the slot ends at {clock12(v.slot.end)}.</p>}
            </>
          )}
          {v.status === 'CHECKED_IN' && (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}><h2 className="section-title">In meeting</h2><span className={`badge ${BADGE[v.badge]?.[1]}`}>{BADGE[v.badge]?.[0]}</span></div>
              <div className="body-sm" style={{ fontWeight: 600, color: v.badge === 'ALERT_10' ? '#8A5E00' : v.badge === 'OVERRUN' ? '#C40D0D' : undefined }}>{v.detail} · ends {clock12(v.slot.end)}{v.partnerNotified ? ' · partner notified' : ''}</div>
              {can('meeting.complete') && <button className="btn btn-primary" onClick={() => setModal('complete')}>Mark completed</button>}
              <p className="help">Completion records the outcome, notes and any follow-up. It is visible to SGK admin only.</p>
            </>
          )}
          {(v.status === 'COMPLETED' || v.status === 'NO_SHOW') && (
            <>
              <h2 className="section-title">Done</h2>
              <p className="body-sm">{v.status === 'COMPLETED' ? 'This meeting is complete. Nothing more to do at reception.' : 'Marked as no-show. Nothing more to do at reception.'}</p>
              {v.status === 'COMPLETED' && <p className="help">The outcome appears in today’s Done lane and on the SGK admin booking page.</p>}
            </>
          )}
        </aside>
      </div>
      {modal === 'checkin' && <CheckInModal id={v.id} onClose={() => setModal(null)} onDone={(x) => { setV(x); setModal('handover'); }} />}
      {modal === 'handover' && <HandoverModal v={v} onClose={() => setModal(null)} />}
      {modal === 'noshow' && <NoShowModal v={v} onClose={() => setModal(null)} onDone={() => { setModal(null); load(); }} />}
      {modal === 'complete' && <CompleteModal v={v} onClose={() => setModal(null)} onDone={() => { setModal(null); load(); }} />}
    </>
  );
}

export default function Page() {
  return <AdminShell need="checkin.create">{(me) => <View can={(p) => me.permissions.includes(p)} />}</AdminShell>;
}
