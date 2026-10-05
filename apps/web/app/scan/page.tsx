'use client';
import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { AdminShell } from '../../components/AdminShell';
import { ScanOutcome, ScanResult } from '../../components/ScanResult';
import { ApiCallError } from '../../lib/api';
import { verifyPass } from '../../lib/scan';
import { rememberScan } from '../../lib/reception';

/** Approved Phase 8 design: Staff · Scan QR pass (Admin and Reception, checkin.create). Verification only. */
function Scan({ staffName }: { staffName: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const [facing, setFacing] = useState<'environment' | 'user'>('environment');
  const [running, setRunning] = useState(false);
  const [code, setCode] = useState('');
  const [result, setResult] = useState<ScanOutcome | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const busy = useRef(false);

  function stop() {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setRunning(false);
  }
  useEffect(() => stop, []);

  async function check(payload: string) {
    if (busy.current) return;
    busy.current = true;
    setMsg(null);
    try {
      const r = await verifyPass(payload);
      if (r.kind === 'VALID') rememberScan(r.booking.referenceId, payload); // check-in after this scan records QR_SCAN
      setResult(r);
      stop();
    } catch (e) {
      setMsg(e instanceof ApiCallError ? e.message : 'Something went wrong. Try again.');
    } finally {
      busy.current = false;
    }
  }

  async function start(f = facing) {
    setMsg(null);
    setResult(null);
    stop();
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: f }, audio: false });
      stream.current = s;
      if (video.current) {
        video.current.srcObject = s;
        await video.current.play();
      }
      setRunning(true);
      const tick = () => {
        const v = video.current;
        if (!stream.current || !v) return;
        if (v.readyState >= 2 && v.videoWidth) {
          const c = (canvas.current ??= document.createElement('canvas'));
          c.width = v.videoWidth;
          c.height = v.videoHeight;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(v, 0, 0, c.width, c.height);
            const img = ctx.getImageData(0, 0, c.width, c.height);
            const found = jsQR(img.data, img.width, img.height);
            if (found?.data) return void check(found.data);
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    } catch {
      setMsg('The camera is not available on this device or permission was refused. Enter the pass code instead.');
    }
  }

  return (
    <>
      <div><span className="label">Reception</span><h1 className="h1">Scan QR pass</h1></div>
      <div className="flow">
        <section className="panel">
          <h2 className="section-title">Scan QR pass</h2>
          <p className="body-sm">Use this device’s camera, or a phone camera: scanning a pass opens it here after you sign in.</p>
          <div className="viewfinder">
            <video ref={video} muted playsInline aria-label="Camera preview" style={{ display: running ? 'block' : 'none' }} />
            <div className="frame"><span /></div>
            <span className="hint">Hold the partner’s QR pass inside the frame</span>
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button className="btn btn-primary btn-sm" onClick={() => start()}>Start camera</button>
            <button className="btn btn-outline btn-sm" onClick={() => { const f = facing === 'environment' ? 'user' : 'environment'; setFacing(f); if (running) start(f); }}>Switch camera</button>
          </div>
          {msg && <div className="banner banner-error" role="alert">{msg}</div>}
          <form style={{ borderTop: '1px solid var(--border-default)', paddingTop: 14, display: 'grid', gap: 10 }} onSubmit={(e) => { e.preventDefault(); if (code.trim()) check(code.trim()); }}>
            <span className="label">Camera not available?</span>
            <div className="field"><label className="label" htmlFor="code">Enter or paste the pass code</label><input id="code" className="input" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} /></div>
            <div><button className="btn btn-outline btn-sm" type="submit">Verify pass</button></div>
          </form>
        </section>
        <div style={{ display: 'grid', gap: 18 }}>
          {result ? <ScanResult r={result} staffName={staffName} onNext={() => { setResult(null); setCode(''); }} /> : <section className="panel summary-top"><p className="help">Scan a pass or enter its code to see the result here.</p></section>}
        </div>
      </div>
    </>
  );
}

export default function Page() {
  return <AdminShell need="checkin.create">{(me) => <Scan staffName={`${me.fullName} (${me.role === 'RECEPTION' ? 'Reception' : 'Admin'})`} />}</AdminShell>;
}
