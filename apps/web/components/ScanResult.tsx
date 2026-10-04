import { STATUS_LABEL, statusClass } from '../lib/booking';
import { clock12, longDate } from '../lib/time';

export type ScanOutcome =
  | { kind: 'VALID'; booking: { referenceId: string; partnerName: string; status: string; date: string; slot: { code: string; start: string; end: string }; cabin: { code: string; name: string }; guests: string[] }; verifiedAt: string }
  | { kind: 'QR_EXPIRED'; referenceId: string; meetingDate: string; validUntil: string }
  | { kind: 'QR_NOT_ISSUED'; referenceId: string; status: string }
  | { kind: 'QR_INVALID' };

/** Approved Phase 8 result states. QR_INVALID shows nothing about any booking. */
export function ScanResult({ r, staffName, onNext }: { r: ScanOutcome; staffName: string; onNext?: () => void }) {
  const ref = (x: string) => <div style={{ display: 'grid', gap: 2 }}><span className="help">Booking Reference ID</span><span className="ref" style={{ fontSize: 20 }}>{x}</span></div>;
  return (
    <section className="panel summary-top" aria-live="polite">
      {r.kind === 'VALID' && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}><h2 className="section-title" style={{ fontSize: 20 }}>Valid pass</h2><span className="badge badge-ok">Valid today</span></div>
          {ref(r.booking.referenceId)}
          <dl className="kvs">
            <div><dt>Growth Partner</dt><dd>{r.booking.partnerName}</dd></div>
            <div><dt>Status</dt><dd><span className={statusClass(r.booking.status)}>{STATUS_LABEL[r.booking.status]}</span></dd></div>
            <div><dt>Date</dt><dd>{longDate(r.booking.date)}</dd></div>
            <div><dt>Slot</dt><dd>{clock12(r.booking.slot.start)}–{clock12(r.booking.slot.end)} · {r.booking.slot.code}</dd></div>
            <div><dt>Cabin</dt><dd><span className="cabin-name">{r.booking.cabin.name}</span></dd></div>
            <div><dt>Guests</dt><dd>{r.booking.guests.join(' · ')}</dd></div>
          </dl>
          <div className="banner banner-info">Verification only. Nothing has been changed on this booking.</div>
          <p className="help">Verified {new Date(r.verifiedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })} by {staffName}. Every scan is recorded.</p>
        </>
      )}
      {r.kind === 'QR_EXPIRED' && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}><h2 className="section-title">Not valid today</h2><span className="badge badge-pending">QR_EXPIRED</span></div>
          <div className="banner" style={{ background: '#FDF3D3', color: '#8A5E00' }}>This pass works only on the meeting day: <b>{longDate(r.meetingDate)}</b>, until {new Date(r.validUntil).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })}.</div>
          <p className="body-sm">Reference: <span style={{ fontFamily: 'var(--font-mono)' }}>{r.referenceId}</span></p>
          <p className="help">Ask the partner to come on the meeting day, or check the booking with SGK admin.</p>
        </>
      )}
      {r.kind === 'QR_INVALID' && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}><h2 className="section-title">Pass not valid</h2><span className="badge badge-bad">QR_INVALID</span></div>
          <div className="banner banner-error">This is not a valid SGK pass, or it was cancelled or replaced.</div>
          <p className="help">No booking details are shown for an invalid pass.</p>
        </>
      )}
      {r.kind === 'QR_NOT_ISSUED' && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}><h2 className="section-title">No pass for this booking</h2><span className="badge badge-neutral">QR_NOT_ISSUED</span></div>
          <div className="banner banner-info">The booking is not confirmed, so it has no active pass.</div>
          <p className="body-sm">Reference: <span style={{ fontFamily: 'var(--font-mono)' }}>{r.referenceId}</span></p>
          <p className="body-sm">Status: <span className={statusClass(r.status)}>{STATUS_LABEL[r.status]}</span></p>
        </>
      )}
      {onNext && <div><button className="btn btn-outline btn-sm" onClick={onNext}>Scan next pass</button></div>}
    </section>
  );
}
