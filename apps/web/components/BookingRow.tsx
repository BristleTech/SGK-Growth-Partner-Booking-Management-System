import Link from 'next/link';
import { STATUS_LABEL, statusClass } from '../lib/booking';
import { BookingListItem } from '../lib/bookings-api';
import { clock12 } from '../lib/time';

export function BookingRow({ b }: { b: BookingListItem }) {
  const d = new Date(`${b.date}T00:00:00Z`);
  return (
    <Link className="bk" href={`/bookings/${b.referenceId}`}>
      <span className="datebox">{d.getUTCDate()}<small>{d.toLocaleDateString('en-IN', { timeZone: 'UTC', month: 'short' })}</small></span>
      <span className="main">
        <b>{b.cabin.name} · {clock12(b.slot.start)}–{clock12(b.slot.end)}</b>
        <span className="help">{b.firstGuestName ? `With ${b.firstGuestName}${b.guestCount > 1 ? ` + ${b.guestCount - 1}` : ''}` : ''}{b.purposeLabel ? ` · ${b.purposeLabel}` : ''}</span>
        <span className="help" style={{ fontFamily: 'var(--font-mono)' }}>{b.referenceId}{b.createdBySgk ? ' · Booked by SGK' : ''}</span>
      </span>
      <span className={statusClass(b.status)}>{STATUS_LABEL[b.status] ?? b.status}</span>
    </Link>
  );
}
