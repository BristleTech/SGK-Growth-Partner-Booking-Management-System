'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { GpShell } from '../../components/GpShell';
import { api } from '../../lib/api';
import { PENDING } from '../../lib/booking';
import { BookingListItem } from '../../lib/bookings-api';
import { inr } from '../../lib/prm';

/**
 * Partner dashboard (whiteboard design, 18 Dec 2026): bookings as a pie chart, land vs investment projects as bars,
 * and commission as two tiles (Settled, Due). Upcoming meeting and pending requests are on My bookings.
 */

interface Slice { key: string; label: string; value: number; color: string }
interface PrmMe { commission: { due: number; dueProjects: number; paidNet: number; paidProjects: number } }
interface PrmDeal { dealType: 'GPL' | 'GPI'; status: string }

const COLORS = { upcoming: '#C96A12', completed: '#2F7D4F', cancelled: '#B3261E', land: '#2F7D4F', invest: '#2F5D9E' };
const pct = (v: number, total: number) => (total ? Math.round((v / total) * 100) : 0);

/** A donut chart: each slice is separated by a thin surface gap; the total sits in the middle. Hover a slice for its numbers. */
function Donut({ slices, label }: { slices: Slice[]; label: string }) {
  const total = slices.reduce((a, s) => a + s.value, 0);
  const shown = slices.filter((s) => s.value > 0);
  const r = 70;
  const c = 2 * Math.PI * r;
  const gap = shown.length > 1 ? 2 : 0;
  let offset = 0;
  return (
    <svg viewBox="0 0 180 180" className="dash-donut" role="img" aria-label={`${label}: ${slices.map((s) => `${s.label} ${s.value}`).join(', ')}`}>
      <circle cx="90" cy="90" r={r} fill="none" stroke="var(--bg-secondary)" strokeWidth="26" />
      {total > 0 && shown.map((s) => {
        const len = (s.value / total) * c;
        const draw = Math.max(len - gap, 0);
        const el = (
          <circle key={s.key} cx="90" cy="90" r={r} fill="none" stroke={s.color} strokeWidth="26"
            strokeDasharray={`${draw} ${c - draw}`} strokeDashoffset={-offset} transform="rotate(-90 90 90)">
            <title>{`${s.label}: ${s.value} (${pct(s.value, total)}%)`}</title>
          </circle>
        );
        offset += len;
        return el;
      })}
      <text x="90" y="88" textAnchor="middle" className="dash-donut-total">{total}</text>
      <text x="90" y="108" textAnchor="middle" className="dash-donut-sub">{label.toLowerCase()}</text>
    </svg>
  );
}

/** Legend that is also the data table: colour, name, count and share. */
function Legend({ slices }: { slices: Slice[] }) {
  const total = slices.reduce((a, s) => a + s.value, 0);
  return (
    <table className="dash-legend">
      <tbody>
        {slices.map((s) => (
          <tr key={s.key}>
            <td><span className="dash-swatch" style={{ background: s.color }} aria-hidden="true" /> {s.label}</td>
            <td className="num"><b>{s.value}</b></td>
            <td className="num help">{pct(s.value, total)}%</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Two vertical bars (land projects, investment projects) with the count and share on each. */
function Bars({ bars }: { bars: Slice[] }) {
  const total = bars.reduce((a, b) => a + b.value, 0);
  const max = Math.max(1, ...bars.map((b) => b.value));
  return (
    <div className="dash-bars" role="img" aria-label={`Projects: ${bars.map((b) => `${b.label} ${b.value}`).join(', ')}`}>
      {bars.map((b) => (
        <div key={b.key} className="dash-bar" title={`${b.label}: ${b.value} (${pct(b.value, total)}%)`}>
          <span className="dash-bar-val"><b>{b.value}</b> · {pct(b.value, total)}%</span>
          <div className="dash-bar-track"><div className="dash-bar-fill" style={{ height: `${(b.value / max) * 100}%`, background: b.color }} /></div>
          <span className="dash-bar-label">{b.label}</span>
        </div>
      ))}
    </div>
  );
}

function Dashboard({ name }: { name: string }) {
  const [items, setItems] = useState<BookingListItem[] | null>(null);
  const [prm, setPrm] = useState<PrmMe | null>(null);
  const [deals, setDeals] = useState<PrmDeal[] | null>(null);
  useEffect(() => {
    api<{ items: BookingListItem[] }>('/bookings').then((r) => setItems(r.items)).catch(() => setItems([]));
    // Projects may not be open for every partner: without them the project and payment parts are simply not shown.
    api<PrmMe>('/prm/me').then(setPrm).catch(() => setPrm(null));
    api<{ items: PrmDeal[] }>('/prm/deals').then((r) => setDeals(r.items)).catch(() => setDeals(null));
  }, []);

  const all = items ?? [];
  // Upcoming = confirmed and still ahead, or waiting for SGK; Completed = the meeting time has passed;
  // Cancelled = cancelled, rejected, declined, expired or no-show. A rescheduled booking counts once, as its new booking.
  const bookings: Slice[] = [
    { key: 'up', label: 'Upcoming', color: COLORS.upcoming, value: all.filter((b) => (['CONFIRMED', 'CHECKED_IN'].includes(b.status) && b.upcoming) || PENDING.includes(b.status)).length },
    { key: 'done', label: 'Completed', color: COLORS.completed, value: all.filter((b) => b.status === 'COMPLETED' || (['CONFIRMED', 'CHECKED_IN'].includes(b.status) && !b.upcoming)).length },
    { key: 'cancel', label: 'Cancelled', color: COLORS.cancelled, value: all.filter((b) => ['CANCELLED', 'REJECTED', 'DECLINED', 'EXPIRED', 'NO_SHOW'].includes(b.status)).length },
  ];
  const sent = (deals ?? []).filter((d) => d.status !== 'DRAFT');
  const projects: Slice[] = [
    { key: 'gpl', label: 'Land projects', color: COLORS.land, value: sent.filter((d) => d.dealType === 'GPL').length },
    { key: 'gpi', label: 'Investment projects', color: COLORS.invest, value: sent.filter((d) => d.dealType === 'GPI').length },
  ];

  return (
    <>
      <div className="prm-topbar">
        <div>
          <h1 className="h1">Dashboard</h1>
          <p className="body-sm">Welcome, {name.split(' ')[0]}</p>
        </div>
        <Link className="btn btn-primary btn-sm" href="/book">Book a cabin</Link>
      </div>

      <div className="dash-grid">
        <section className="panel">
          <div className="prm-card-top"><h2 className="section-title">Bookings</h2><Link className="link" href="/bookings">My bookings</Link></div>
          {items === null ? <p className="help">Loading…</p> : (
            <div className="dash-chart">
              <Donut slices={bookings} label="Bookings" />
              <Legend slices={bookings} />
            </div>
          )}
          {items && items.length === 0 && <p className="help">No bookings yet. Book a cabin to get started.</p>}
        </section>

        {deals && (
          <section className="panel">
            <div className="prm-card-top"><h2 className="section-title">Projects</h2><Link className="link" href="/projects/mine">Project dashboard</Link></div>
            <Bars bars={projects} />
            {sent.length === 0 && <p className="help">No projects sent yet. Add a land deal or an investment from Projects.</p>}
          </section>
        )}
      </div>

      {prm && (
        <section className="panel">
          <div className="prm-card-top"><h2 className="section-title">Payments</h2><Link className="link" href="/projects/payments">See payments</Link></div>
          <div className="dash-pay">
            <div className="dash-pay-tile ok">
              <span className="help">Settled</span>
              <b>{inr(prm.commission.paidNet)}</b>
              <span className="help">{prm.commission.paidProjects} project{prm.commission.paidProjects === 1 ? '' : 's'} · paid after TDS</span>
            </div>
            <div className="dash-pay-tile due">
              <span className="help">Due</span>
              <b>{inr(prm.commission.due)}</b>
              <span className="help">{prm.commission.dueProjects} project{prm.commission.dueProjects === 1 ? '' : 's'} · settlement date: {prm.commission.due > 0 ? 'yet to be confirmed' : '—'}</span>
            </div>
          </div>
        </section>
      )}
    </>
  );
}

export default function Page() {
  return <GpShell>{(me) => <Dashboard name={me.fullName} />}</GpShell>;
}
