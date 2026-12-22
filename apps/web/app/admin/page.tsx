'use client';
import { PageLoading } from '../../components/PageLoading';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../components/AdminShell';
import { api } from '../../lib/api';
import { clock12, longDate } from '../../lib/time';

interface Dash {
  date: string; now: string;
  counts: { underReview: number; awaitingLeadership: number; awaitingConfirmation: number; pendingActivation: number; todaysMeetings: number; checkedIn: number; completedToday: number };
  utilisationToday: { actualPct: number | null; reservedPct: number | null; available: number; definition: string };
  needsAttention: Array<{ kind: string; title: string; line: string; bookingId?: string; partnerId?: string }>;
}
interface Cal { closed: string | null; holidayName: string | null; cabins: Array<{ code: string; name: string }>; rows: Array<{ slot: { code: string; start: string; end: string }; cells: Array<{ cabinCode: string; state: string }> }> }
const SEG: Array<[string, string, string]> = [['CONFIRMED', 'Confirmed', '#2F5D8A'], ['PENDING', 'Pending', '#F4AE00'], ['BOOKED', 'Completed / in use', '#5A6352'], ['BLOCKED', 'Blocked', '#3A3D36'], ['PAST', 'Past', '#CFCABB'], ['ON_HOLD', 'On hold', '#304C0F'], ['AVAILABLE', 'Available', '#E8EEDD']];
const greet = (iso: string) => { const h = Number(new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false })); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const pct = (v: number | null) => (v === null ? '—' : `${v}%`);

/** The approved V0.5 Admin dashboard (P11-8), plus today's Actual and Reserved utilisation (P11-20, M8 definitions). */
function Dashboard({ name }: { name: string }) {
  const [d, setD] = useState<Dash | null>(null);
  const [cal, setCal] = useState<Cal | null>(null);
  const load = useCallback(async () => {
    const x = await api<Dash>('/admin/dashboard');
    setD(x);
    setCal(await api<Cal>(`/admin/calendar?date=${x.date}`).catch(() => null));
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);
  if (!d) return <PageLoading />;
  const cells = cal?.rows.flatMap((r) => r.cells) ?? [];
  const count = (st: string) => cells.filter((c) => c.state === st).length;
  const total = cells.length;
  const booked = count('CONFIRMED') + count('PENDING') + count('BOOKED');
  const kpi = (label: string, v: number, href: string) => <Link className="kpi" href={href}><span>{label}</span><b>{v}</b></Link>;
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <div><span className="label">{longDate(d.date)} · {new Date(d.now).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })}</span><h1 className="h1">{greet(d.now)}, {name.split(' ')[0]}</h1></div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}><Link className="btn btn-outline btn-sm" href="/reception">Reception</Link><Link className="btn btn-primary btn-sm" href="/admin/calendar">Cabin calendar</Link></div>
      </div>
      <section className="panel" aria-label="Today's capacity">
        <span className="label">Today’s capacity</span>
        {cal?.closed ? <p className="body-sm">Closed today{cal.holidayName ? ` · ${cal.holidayName}` : ''}.</p> : (
          <>
            <div><b style={{ fontSize: 26 }}>{total}</b> <span className="help">cabin slots</span></div>
            <div className="meter">{SEG.filter(([k]) => k !== 'AVAILABLE').map(([k, , col]) => <i key={k} style={{ width: `${total ? (count(k) / total) * 100 : 0}%`, background: col }} />)}</div>
            <span className="body-sm"><b>{booked} / {total}</b> booked · <b style={{ color: '#3B7A14' }}>{count('AVAILABLE')} / {total}</b> available</span>
            <div className="kpis">{SEG.map(([k, l]) => <div key={k} className="kpi"><span>{l}</span><b style={{ fontSize: 20 }}>{count(k)}</b></div>)}</div>
          </>
        )}
        <div className="kpis">
          <div className="kpi"><span>Actual utilisation today</span><b>{pct(d.utilisationToday.actualPct)}</b><small>Meetings checked in or completed</small></div>
          <div className="kpi"><span>Reserved utilisation today</span><b>{pct(d.utilisationToday.reservedPct)}</b><small>Confirmed, checked in, completed or no-show</small></div>
        </div>
        <details className="how"><summary>How this is counted</summary><p>{d.utilisationToday.definition}</p></details>
      </section>
      <div className="kpis">
        {kpi('Under review', d.counts.underReview, '/admin/bookings?tab=review')}
        {kpi('Awaiting leadership', d.counts.awaitingLeadership, '/admin/bookings?tab=leadership')}
        {kpi('Awaiting confirmation', d.counts.awaitingConfirmation, '/admin/bookings?tab=confirm')}
        {kpi('Pending activation', d.counts.pendingActivation, '/admin/partners')}
        {kpi('Today’s meetings', d.counts.todaysMeetings, '/reception')}
        {kpi('Checked in', d.counts.checkedIn, '/reception')}
        {kpi('Completed today', d.counts.completedToday, '/reception')}
      </div>
      <div className="flow">
        <section className="panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><h2 className="section-title">Today’s cabins</h2><Link className="link" href="/admin/calendar">Open calendar</Link></div>
          {cal && !cal.closed ? (
            <div className="mini-grid" role="table" aria-label="Today’s cabins">
              <div className="r" role="row"><span />{cal.cabins.map((c) => <b key={c.code} role="columnheader">{c.name}</b>)}</div>
              {cal.rows.map((r) => (
                <div className="r" role="row" key={r.slot.code}><span role="rowheader">{clock12(r.slot.start)}</span>
                  {r.cells.map((c) => <span key={c.cabinCode} role="cell" className="c" title={`${c.cabinCode} · ${c.state}`} aria-label={`${c.cabinCode} ${clock12(r.slot.start)}: ${SEG.find(([k]) => k === c.state)?.[1] ?? c.state}`} style={{ background: SEG.find(([k]) => k === c.state)?.[2] ?? '#E8EEDD' }} />)}
                </div>
              ))}
            </div>
          ) : <p className="help">No cabins today.</p>}
        </section>
        <aside className="panel summary-top">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><h2 className="section-title">Needs attention</h2><span className="badge badge-pending">{d.needsAttention.length}</span></div>
          <Link className="link" href="/admin/bookings?tab=review">View all booking requests</Link>
          {d.needsAttention.length ? d.needsAttention.map((n, i) => (
            <Link key={i} className="ntf" href={n.partnerId ? `/admin/partners/${n.partnerId}` : n.kind === 'CHECK_IN' ? `/reception/bookings/${n.bookingId}` : `/admin/bookings/${n.bookingId}`} style={{ textDecoration: 'none' }}>
              <span className="tx"><b>{n.title}</b><span>{n.line}</span></span>
            </Link>
          )) : <p className="help">Nothing waiting on you.</p>}
        </aside>
      </div>
    </>
  );
}

export default function Page() {
  return <AdminShell need="reports.view">{(me) => <Dashboard name={me.fullName} />}</AdminShell>;
}
