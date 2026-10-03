'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { BookingRow } from '../../components/BookingRow';
import { GpShell } from '../../components/GpShell';
import { api } from '../../lib/api';
import { PENDING } from '../../lib/booking';
import { BookingListItem } from '../../lib/bookings-api';

const TABS: Array<[string, string]> = [['up', 'Upcoming'], ['pend', 'Pending'], ['past', 'Past'], ['closed', 'Cancelled & rejected']];

/** V0.5 "My bookings". */
function MyBookings() {
  const [items, setItems] = useState<BookingListItem[]>([]);
  const [tab, setTab] = useState('pend');
  useEffect(() => {
    api<{ items: BookingListItem[] }>('/bookings').then((r) => setItems(r.items)).catch(() => undefined);
  }, []);
  const groups: Record<string, BookingListItem[]> = {
    up: items.filter((b) => ['CONFIRMED', 'CHECKED_IN'].includes(b.status) && b.upcoming),
    pend: items.filter((b) => PENDING.includes(b.status)),
    past: items.filter((b) => ['COMPLETED', 'NO_SHOW'].includes(b.status) || (b.status === 'CONFIRMED' && !b.upcoming)),
    closed: items.filter((b) => ['REJECTED', 'CANCELLED', 'EXPIRED', 'DECLINED', 'RESCHEDULED'].includes(b.status)),
  };
  const list = [...groups[tab]].sort((a, b) => (tab === 'past' || tab === 'closed' ? -1 : 1) * (a.date + a.slot.start).localeCompare(b.date + b.slot.start));
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        <h1 className="h1">My bookings</h1>
        <Link className="btn btn-primary btn-sm" href="/book">Book a cabin</Link>
      </div>
      <div className="panel">
        <div className="tabs" role="tablist">
          {TABS.map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l} ({groups[k].length})</button>
          ))}
        </div>
        {list.length ? <div className="bk-list">{list.map((b) => <BookingRow key={b.referenceId} b={b} />)}</div> : <p className="help">Nothing here yet.</p>}
      </div>
    </>
  );
}

export default function Page() {
  return <GpShell>{() => <MyBookings />}</GpShell>;
}
