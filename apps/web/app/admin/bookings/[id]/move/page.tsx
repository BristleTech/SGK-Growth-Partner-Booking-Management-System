'use client';
import { PageLoading } from '../../../../../components/PageLoading';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { AdminShell } from '../../../../../components/AdminShell';
import { api, ApiCallError } from '../../../../../lib/api';
import { DM_LABEL, LEADER_NAME, STATUS_LABEL } from '../../../../../lib/booking';
import { shortDay } from '../../../../../lib/ops';
import { clock12, longDate } from '../../../../../lib/time';
import { WorkflowBooking } from '../../../../../lib/workflow';
import { TableScroll } from '../../../../../components/TableScroll';
import { BackLink } from '../../../../../components/BackLink';

interface Opt { date: string; cabinCode: string; cabinName: string; slotCode: string; start: string; end: string }
const CABINS: Array<[string, string]> = [['CAB-LOTUS', 'Lotus'], ['CAB-NANDI', 'Nandi'], ['CAB-VAJRA', 'Vajra'], ['CAB-AAKASH', 'Aakash'], ['CAB-SURYA', 'Surya']];
const SLOTS: Array<[string, string]> = [['SGK-01', '10:00'], ['SGK-02', '11:00'], ['SGK-03', '12:00'], ['SGK-04', '15:00'], ['SGK-05', '16:00'], ['SGK-06', '17:00'], ['SGK-07', '18:00']];

/** Approved Phase 7 design: Change cabin or slot (P7-8 = A) — a direct move on the same booking and reference. */
function Move() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [b, setB] = useState<WorkflowBooking | null>(null);
  const [dates, setDates] = useState<Array<{ date: string; count: number }>>([]);
  const [date, setDate] = useState<string | null>(null);
  const [opts, setOpts] = useState<Opt[]>([]);
  const [pick, setPick] = useState<Opt | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const choose = useCallback(async (d: string) => {
    setDate(d); setPick(null);
    setOpts((await api<{ options: Opt[] }>(`/admin/bookings/${id}/move-options?date=${d}`)).options);
  }, [id]);
  useEffect(() => {
    api<WorkflowBooking>(`/admin/bookings/${id}`).then((x) => {
      setB(x);
      api<{ dates: Array<{ date: string; count: number }> }>(`/admin/bookings/${id}/move-options`).then((r) => {
        const list = r.dates.some((d) => d.date === x.date) ? r.dates : [{ date: x.date, count: 0 }, ...r.dates].sort((a, c) => a.date.localeCompare(c.date));
        setDates(list);
        choose(x.date);
      }).catch(() => undefined);
    }).catch(() => undefined);
  }, [id, choose]);

  async function move() {
    if (!b || !pick) return;
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ leaderApprovalRequired: boolean }>(`/admin/bookings/${id}/change-slot`, { method: 'POST', body: { version: b.version, date: pick.date, cabinCode: pick.cabinCode, slotCode: pick.slotCode } });
      router.push(`/admin/bookings/${id}?done=${r.leaderApprovalRequired ? 'moved-leader' : 'moved'}`);
    } catch (e) {
      setMsg(e instanceof ApiCallError ? e.message : 'Something went wrong.');
      if (date) choose(date);
    } finally { setBusy(false); }
  }

  if (!b) return <PageLoading />;
  const leader = LEADER_NAME[b.decisionMaker];
  const timeChanged = !!pick && (pick.date !== b.date || pick.slotCode !== b.slot.code);
  const cellState = (cabin: string, slot: string) => {
    if (date === b.date && cabin === b.cabin.code && slot === b.slot.code) return 'current';
    if (pick && pick.cabinCode === cabin && pick.slotCode === slot) return 'pick';
    return opts.some((o) => o.cabinCode === cabin && o.slotCode === slot) ? 'free' : 'taken';
  };
  return (
    <>
      <BackLink fallback={`/admin/bookings/${id}`}>Back</BackLink>
      <div><span className="label">Booking · <span style={{ fontFamily: 'var(--font-mono)' }}>{b.referenceId}</span></span><h1 className="h1">Change cabin or slot</h1></div>
      {msg && <div className="banner banner-error" role="alert">{msg}</div>}
      <div className="flow">
        <div style={{ display: 'grid', gap: 18, minWidth: 0 }}>
          <section className="panel readonly-card">
            <h2 className="section-title">Current</h2>
            <dl className="kvs">
              <div><dt>Booking</dt><dd>{b.referenceId} · {b.partner.name}</dd></div>
              <div><dt>Now</dt><dd>{b.cabin.name} · {longDate(b.date)} · {clock12(b.slot.start)}–{clock12(b.slot.end)}</dd></div>
              <div><dt>Decision maker</dt><dd>{DM_LABEL[b.decisionMaker]}</dd></div>
              <div><dt>Status</dt><dd>{STATUS_LABEL[b.status]}</dd></div>
            </dl>
          </section>
          <section className="panel">
            <h2 className="section-title">Choose the new cabin and slot</h2>
            <span className="label">Date</span>
            <div className="chips pick">{dates.map((d) => <button type="button" key={d.date} className={`chip${date === d.date ? ' on' : ''}`} aria-pressed={date === d.date} onClick={() => choose(d.date)}>{shortDay(d.date)}<small>{d.date === b.date ? 'Current date' : `${d.count} free`}</small></button>)}</div>
            <span className="label">{date ? shortDay(date) : ''} · fits 1 + {b.guestCount} guests · shown only where the booking’s rules pass</span>
            <TableScroll label="Choose the new cabin and slot">
              <div className="movegrid">
                <div />
                {CABINS.map(([c, n]) => <div key={c} className="h">{n}{c === 'CAB-SURYA' ? ' · screen' : ''}</div>)}
                {SLOTS.map(([s, t]) => (
                  <div key={s} style={{ display: 'contents' }}>
                    <div className="t">{clock12(t)}</div>
                    {CABINS.map(([c, n]) => {
                      const st = cellState(c, s);
                      const o = opts.find((x) => x.cabinCode === c && x.slotCode === s);
                      return st === 'free' || st === 'pick'
                        ? <button type="button" key={c} className={`mv ${st}`} aria-label={`${n} ${clock12(t)}${st === 'pick' ? ', selected' : ', available'}`} onClick={() => o && setPick(o)}>{st === 'pick' ? 'Selected' : 'Available'}</button>
                        : <div key={c} className={`mv ${st}`}>{st === 'current' ? 'Current' : 'Unavailable'}</div>;
                    })}
                  </div>
                ))}
              </div>
            </TableScroll>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14 }} className="help"><span>Available = selectable</span><span>Dashed = unavailable</span><span>Blue = current cell</span></div>
          </section>
        </div>
        <aside className="panel summary summary-top" aria-label="What happens">
          <h2 className="section-title">What happens</h2>
          <dl>
            <div><dt>From</dt><dd>{b.cabin.name} · {shortDay(b.date)} · {clock12(b.slot.start)}</dd></div>
            <div><dt>To</dt><dd>{pick ? `${pick.cabinName} · ${shortDay(pick.date)} · ${clock12(pick.start)}` : '—'}</dd></div>
          </dl>
          {pick && (timeChanged
            ? <div className="banner" style={{ background: '#FDF3D3', color: '#8A5E00' }}><b>Date or time change — {leader ? 'leader approval required.' : 'no leader is involved for “No specific person”.'}</b>{leader ? ` The booking goes back to the ${leader} for approval.` : ''} The new cell is reserved and the old cell released in one step.</div>
            : <div className="banner banner-info"><b>Same date and time — leader approval not required.</b> The new cell is reserved and the old cell released in one step.</div>)}
          <p className="help">Same reference: {b.referenceId}. The move is recorded in the booking history.</p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button className="btn btn-primary btn-sm" disabled={busy || !pick} onClick={move}>Move booking</button>
            <Link className="btn btn-ghost btn-sm" href={`/admin/bookings/${id}`}>Cancel</Link>
          </div>
        </aside>
      </div>
    </>
  );
}

export default function Page() {
  return <AdminShell need="booking.modify">{() => <Move />}</AdminShell>;
}
