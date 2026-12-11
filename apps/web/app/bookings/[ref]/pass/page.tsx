'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import QRCode from 'qrcode';
import { GpShell } from '../../../../components/GpShell';
import { api, ApiCallError } from '../../../../lib/api';
import { STATUS_LABEL, statusClass } from '../../../../lib/booking';
import { clock12, longDate } from '../../../../lib/time';
import { BackLink } from '../../../../components/BackLink';

interface Pass { referenceId: string; status: string; date: string; cabin: { code: string; name: string }; slot: { code: string; start: string; end: string }; link: string; validUntil: string }

/**
 * Approved Phase 8 design: Partner · QR pass. Visible any time the booking is Confirmed (decision 1).
 * On-screen only: no download, save or print (Q5). The link itself is never shown as text.
 */
function PassView() {
  const { ref } = useParams<{ ref: string }>();
  const [pass, setPass] = useState<Pass | null>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [none, setNone] = useState<{ status: string } | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    api<Pass>(`/bookings/${ref}/qr-pass`).then(async (p) => {
      setPass(p);
      setSvg(await QRCode.toString(p.link, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, color: { dark: '#1A2410', light: '#FFFFFF' } }));
    }).catch((e) => {
      if (e instanceof ApiCallError && e.code === 'QR_NOT_ISSUED') setNone({ status: String((e.details as Record<string, string>)?.status ?? '') });
      else setMissing(true);
    });
  }, [ref]);

  if (missing) return <div className="panel"><h1 className="h1">Booking not found</h1><Link className="link" href="/bookings">My bookings</Link></div>;
  return (
    <div style={{ maxWidth: 440, width: '100%', margin: '0 auto', display: 'grid', gap: 14 }}>
      <BackLink fallback={`/bookings/${ref}`}>Back</BackLink>
      {pass && svg && (
        <>
          <h1 className="h1" style={{ fontSize: 24 }}>Show at SGK reception</h1>
          <section className="panel summary-top pass-card">
            <span className="label">Your QR pass</span>
            {/* QR is drawn on screen only. The SVG comes from the qrcode library, not from user input. */}
            <div className="qr-box" aria-label={`QR pass for ${pass.referenceId}`} role="img" dangerouslySetInnerHTML={{ __html: svg }} />
            <span className="help">Booking Reference ID</span>
            <span className="ref">{pass.referenceId}</span>
            <span className={statusClass(pass.status)}>{STATUS_LABEL[pass.status]}</span>
            <div className="kv2">
              <div><span className="help">Cabin</span><div className="cabin-name">{pass.cabin.name}</div></div>
              <div><span className="help">Slot</span><div><b><span className="nowrap">{clock12(pass.slot.start)}</span>–<span className="nowrap">{clock12(pass.slot.end)}</span></b></div></div>
              <div style={{ gridColumn: 'span 2' }}><span className="help">Date</span><div><b>{longDate(pass.date)}</b></div></div>
            </div>
          </section>
          <div className="banner banner-info"><b>Valid on the day of your meeting only:</b> {longDate(pass.date)}, until {clock12(pass.slot.end)} (the end of your slot).</div>
          <p className="help">Reception scans this code to open your booking. It holds no personal or booking details.</p>
        </>
      )}
      {none && (
        <>
          <h1 className="h1" style={{ fontSize: 24 }}>QR pass</h1>
          <section className="panel pass-card">
            <div className="qr-empty" aria-hidden="true">
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7" /><rect x="14" y="3" width="7" height="7" /><rect x="3" y="14" width="7" height="7" /><path d="M14 14h3v3M21 21h-3v-3" /></svg>
            </div>
            <span className="ref" style={{ fontSize: 18 }}>{ref}</span>
            {none.status && <span className={statusClass(none.status)}>{STATUS_LABEL[none.status] ?? none.status}</span>}
            <h2 className="section-title">No QR pass right now</h2>
            <p className="body-sm">This booking isn’t confirmed at the moment, so it has no QR pass. Its earlier pass no longer works. A new pass appears here when SGK confirms the booking again.</p>
          </section>
          <p className="help">A QR pass exists only for a confirmed booking.</p>
        </>
      )}
    </div>
  );
}

export default function Page() {
  return <GpShell>{() => <PassView />}</GpShell>;
}
