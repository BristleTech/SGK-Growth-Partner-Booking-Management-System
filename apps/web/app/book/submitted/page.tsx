'use client';
import { PageLoading } from '../../../components/PageLoading';
import { BackIcon } from '../../../components/BackLink';
import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { GpShell } from '../../../components/GpShell';
import { api } from '../../../lib/api';
import { DM_LABEL, LEADER_NAME, STATUS_LABEL, cabinKey, statusClass } from '../../../lib/booking';
import { BookingDetail } from '../../../lib/bookings-api';
import { clock12, longDate } from '../../../lib/time';

/** V0.5 "Booking request submitted". */
function Submitted() {
  const params = useSearchParams();
  const ref = params.get('ref') ?? '';
  const resched = params.get('reschedule') === '1';
  const [b, setB] = useState<BookingDetail | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (ref) api<BookingDetail>(`/bookings/${ref}`).then(setB).catch(() => undefined);
  }, [ref]);
  if (!b) return <PageLoading />;
  const leader = LEADER_NAME[b.decisionMaker];
  return (
    <section className="panel center-stack" style={{ maxWidth: 640, margin: '0 auto', width: '100%' }}>
      <h1 className="h1">{resched ? 'Reschedule requested' : 'Booking request submitted'}</h1>
      {resched && b.rescheduleOf && <p className="body-sm">Your current booking {b.rescheduleOf.referenceId} stays reserved until SGK confirms the new slot.</p>}
      <span className="help">Booking Reference ID</span>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <span className="ref" id="ref-id">{b.referenceId}</span>
        <button className="btn btn-ghost btn-sm" onClick={() => navigator.clipboard?.writeText(b.referenceId).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
      <span className={statusClass(b.status)}>{STATUS_LABEL[b.status]}</span>
      <ol className="progress" aria-label="Progress">
        <li className="done">Submitted</li>
        <li>{leader ? `${leader} decides` : 'SGK admin reviews'}</li>
        <li>SGK confirms</li>
      </ol>
      <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/cabins/${cabinKey(b.cabin.code)}-icon.svg`} alt="" width={40} height={40} />
        <div style={{ textAlign: 'left' }}>
          <b>{b.cabin.name}</b>
          <div className="body-sm">{longDate(b.date)} · {clock12(b.slot.start)}–{clock12(b.slot.end)}</div>
          <div className="help">With {b.guests.map((g) => g.name).join(', ')} · {DM_LABEL[b.decisionMaker]}</div>
        </div>
      </div>
      <p className="body-sm">{leader ? `Your request goes to the ${leader}, who decides. SGK admin then confirms.` : 'SGK admin reviews and confirms your request directly; it is not sent to a leader.'} Check My bookings for updates.</p>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
        <Link className="btn btn-primary btn-sm" href={`/bookings/${b.referenceId}`}>View booking</Link>
        <Link className="btn btn-outline btn-sm" href="/dashboard"><BackIcon />Back to dashboard</Link>
      </div>
    </section>
  );
}

export default function Page() {
  return <GpShell>{() => <Suspense><Submitted /></Suspense>}</GpShell>;
}
