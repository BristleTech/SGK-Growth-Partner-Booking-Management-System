'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { BookingRow } from '../../components/BookingRow';
import { GpShell } from '../../components/GpShell';
import { api } from '../../lib/api';
import { PENDING } from '../../lib/booking';
import { BookingListItem } from '../../lib/bookings-api';

/** V0.5 partner dashboard: Book a cabin, upcoming meeting, pending requests. */
function Dashboard({ name }: { name: string }) {
  const [items, setItems] = useState<BookingListItem[] | null>(null);
  useEffect(() => {
    api<{ items: BookingListItem[] }>('/bookings').then((r) => setItems(r.items)).catch(() => setItems([]));
  }, []);
  const upcoming = (items ?? []).filter((b) => ['CONFIRMED', 'CHECKED_IN'].includes(b.status) && b.upcoming);
  const pending = (items ?? []).filter((b) => PENDING.includes(b.status));
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        <div>
          <h1 className="h1">Welcome, {name.split(' ')[0]}</h1>
          <p className="body-sm">Book a private SGK cabin for a meeting with your guests.</p>
        </div>
        <Link className="btn btn-primary btn-sm" href="/book">Book a cabin</Link>
      </div>
      <section className="panel">
        <h2 className="section-title">Upcoming meeting</h2>
        {upcoming[0] ? <><BookingRow b={upcoming[0]} /><div><Link className="btn btn-primary btn-sm" href={`/bookings/${upcoming[0].referenceId}/pass`}>Show QR pass</Link></div></> : <p className="help">No confirmed meetings yet. SGK confirms each request after review.</p>}
      </section>
      <section className="panel">
        <h2 className="section-title">Pending requests</h2>
        {pending.length ? <div className="bk-list">{pending.map((b) => <BookingRow key={b.referenceId} b={b} />)}</div> : <p className="help">No pending requests.</p>}
      </section>
    </>
  );
}

export default function Page() {
  return <GpShell>{(me) => <Dashboard name={me.fullName} />}</GpShell>;
}
