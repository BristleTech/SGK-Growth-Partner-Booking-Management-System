'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../components/AdminShell';
import { api } from '../../../lib/api';
import { DM_LABEL, STATUS_LABEL, statusClass } from '../../../lib/booking';
import { clock12, longDate } from '../../../lib/time';
import { TableScroll } from '../../../components/TableScroll';

interface Row { id: string; referenceId: string; status: string; date: string; cabin: string; slot: { code: string; start: string; end: string }; partnerName: string; decisionMaker: string; guestCount: number; createdByAdmin?: boolean; isReschedule?: boolean }
// PRD §28 tabs, plus Declined and Rescheduled (P7-10 = A).
const TABS: Array<[string, string]> = [['all', 'All'], ['review', 'Under review'], ['leadership', 'Awaiting leadership'], ['confirm', 'Awaiting confirmation'], ['confirmed', 'Confirmed'],
  ['completed', 'Completed'], ['cancelled', 'Cancelled'], ['rejected', 'Rejected'], ['expired', 'Expired'], ['noshow', 'No-show'], ['declined', 'Declined'], ['rescheduled', 'Rescheduled']];

/** V0.5 Admin → Booking requests (P6-1: list only; no Phase 7 actions). */
function Requests() {
  const [tab, setTab] = useState('review');
  const [q, setQ] = useState('');
  const [data, setData] = useState<{ items: Row[]; tabCounts: Record<string, number> } | null>(null);
  useEffect(() => {
    const p = new URLSearchParams({ tab });
    if (q.trim()) p.set('q', q.trim());
    const t = setTimeout(() => api<{ items: Row[]; tabCounts: Record<string, number> }>(`/admin/bookings?${p}`).then(setData).catch(() => undefined), 200);
    return () => clearTimeout(t);
  }, [tab, q]);
  const action = (s: string) => (s === 'UNDER_REVIEW' ? 'Review' : s === 'AWAITING_CONFIRMATION' ? 'Confirm' : 'View');
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <h1 className="h1">Booking requests</h1>
        <Link className="btn btn-primary btn-sm" href="/admin/bookings/new">New manual booking</Link>
      </div>
      <div className="panel">
        <div className="tabs" role="tablist">
          {TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l} ({data?.tabCounts[k] ?? 0})</button>)}
        </div>
        <div className="filters"><input className="input" placeholder="Reference ID, mobile, partner or guest" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search bookings" /></div>
        <TableScroll label="Booking requests">
          <table className="list">
            <thead><tr><th>Reference</th><th>Partner</th><th>Date</th><th>Slot</th><th>Cabin</th><th>Decision maker</th><th>Status</th><th /></tr></thead>
            <tbody>
              {data?.items.map((b) => (
                <tr key={b.id}>
                  <td className="nowrap" style={{ fontFamily: 'var(--font-mono)' }}>{b.referenceId}</td>
                  <td>{b.partnerName}<div className="help">{b.guestCount} guest{b.guestCount > 1 ? 's' : ''}{b.createdByAdmin ? ' · Booked by SGK' : ''}{b.isReschedule ? ' · Reschedule' : ''}</div></td>
                  <td>{longDate(b.date)}</td>
                  <td className="nowrap">{clock12(b.slot.start)}–{clock12(b.slot.end)}</td>
                  <td>{b.cabin}</td>
                  <td>{DM_LABEL[b.decisionMaker]}</td>
                  <td><span className={statusClass(b.status)}>{STATUS_LABEL[b.status]}</span></td>
                  <td><Link className="btn btn-outline btn-sm" href={`/admin/bookings/${b.id}`}>{action(b.status)}</Link></td>
                </tr>
              ))}
              {data && !data.items.length && <tr><td colSpan={8} className="center" style={{ padding: 32 }}>No requests here.</td></tr>}
            </tbody>
          </table>
        </TableScroll>
      </div>
    </>
  );
}

export default function Page() {
  return <AdminShell need="booking.view.all">{() => <Requests />}</AdminShell>;
}
