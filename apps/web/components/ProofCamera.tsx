'use client';
import { useEffect, useRef, useState } from 'react';
import { distanceM, istTime, metres } from '../lib/irm';

export interface Capture { kind: 'PHOTO' | 'VIDEO'; blob: Blob; mimeType: string; capturedAt: string; latitude: number; longitude: number; accuracyM: number; durationS: number | null }
interface Props {
  site: { name: string; latitude: number; longitude: number; radius: number };
  milestoneName: string;
  rules: { maxAccuracyM: number; maxVideoSeconds: number };
  exceptionGranted: boolean;
  counts: { photos: number; videos: number; maxPhotos: number; maxVideos: number };
  onCapture: (c: Capture) => void;
  /** Material arrival photos (Phase 4): no video, no exception. */
  photoOnly?: boolean;
  onAskException: (distance: number) => void;
  onClose: () => void;
}
type Pos = { lat: number; lng: number; acc: number };

const VIDEO_TYPES = ['video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'];
const pickVideoType = () => (typeof MediaRecorder === 'undefined' ? '' : VIDEO_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? '');
const pad = (n: number) => String(Math.floor(n)).padStart(2, '0');
const clock = (s: number) => `${Math.floor(s / 60)}:${pad(s % 60)}`;

/**
 * M03 Camera: the phone's own camera (getUserMedia) and GPS (watchPosition, high accuracy). There is no file picker, so
 * gallery files cannot be used. The shutter is grey until GPS is ±50 m or better and the phone is inside the site
 * boundary (or Admin granted an exception for this update). The server checks everything again.
 */
export function ProofCamera({ site, milestoneName, rules, exceptionGranted, counts, photoOnly, onCapture, onAskException, onClose }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const [mode, setMode] = useState<'PHOTO' | 'VIDEO'>(photoOnly || counts.photos === 0 ? 'PHOTO' : 'VIDEO');
  const [pos, setPos] = useState<Pos | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [recording, setRecording] = useState(0);
  const [isRec, setIsRec] = useState(false);
  const [flash, setFlash] = useState('');
  const [now, setNow] = useState(new Date());

  useEffect(() => {
    let watch: number | null = null;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia || !navigator.geolocation) { setProblem('This browser cannot use the camera and location. Open the app in Chrome or Safari.'); return; }
      try {
        stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: !photoOnly });
        if (video.current) { video.current.srcObject = stream.current; await video.current.play().catch(() => undefined); }
      } catch {
        setProblem('Allow camera and microphone for this app: phone Settings › the browser › Camera, Microphone.');
        return;
      }
      watch = navigator.geolocation.watchPosition(
        (p) => setPos({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
        () => setProblem('Allow location for this app: phone Settings › the browser › Location. Photos need GPS.'),
        { enableHighAccuracy: true, maximumAge: 0, timeout: 30_000 },
      );
    })();
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => {
      clearInterval(t);
      if (watch !== null) navigator.geolocation.clearWatch(watch);
      rec.current?.state === 'recording' && rec.current.stop();
      stream.current?.getTracks().forEach((x) => x.stop());
    };
  }, []);

  const dist = pos ? distanceM(pos.lat, pos.lng, site.latitude, site.longitude) : null;
  const inside = dist !== null && dist <= site.radius;
  const accurate = !!pos && pos.acc <= rules.maxAccuracyM;
  const ready = accurate && (inside || exceptionGranted) && !problem;
  const full = mode === 'PHOTO' ? counts.photos >= counts.maxPhotos : counts.videos >= counts.maxVideos;

  function shoot() {
    const v = video.current;
    if (!v || !pos || !ready || full) return;
    const at = new Date().toISOString();
    const where = { ...pos };
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d')!.drawImage(v, 0, 0);
    c.toBlob((b) => {
      if (!b) return;
      onCapture({ kind: 'PHOTO', blob: b, mimeType: 'image/jpeg', capturedAt: at, latitude: where.lat, longitude: where.lng, accuracyM: where.acc, durationS: null });
      setFlash('Photo saved'); setTimeout(() => setFlash(''), 1200);
    }, 'image/jpeg', 0.9);
  }

  function record() {
    if (isRec) { rec.current?.stop(); return; }
    if (!stream.current || !pos || !ready || full) return;
    const type = pickVideoType();
    const r = new MediaRecorder(stream.current, type ? { mimeType: type, videoBitsPerSecond: 2_500_000 } : undefined);
    const parts: Blob[] = [];
    const at = new Date();
    const where = { ...pos };
    r.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    r.onstop = () => {
      setIsRec(false);
      const secs = Math.max(1, Math.round((Date.now() - at.getTime()) / 100) / 10);
      const mime = (r.mimeType || type || 'video/webm').split(';')[0];
      onCapture({ kind: 'VIDEO', blob: new Blob(parts, { type: mime }), mimeType: mime, capturedAt: at.toISOString(), latitude: where.lat, longitude: where.lng, accuracyM: where.acc, durationS: Math.min(secs, rules.maxVideoSeconds) });
      setFlash('Video saved'); setTimeout(() => setFlash(''), 1200);
    };
    r.start(1000);
    rec.current = r;
    setIsRec(true);
    setRecording(0);
    const started = Date.now();
    const tick = setInterval(() => {
      const s = (Date.now() - started) / 1000;
      setRecording(s);
      if (s >= rules.maxVideoSeconds || r.state !== 'recording') { clearInterval(tick); if (r.state === 'recording') r.stop(); }
    }, 250);
  }

  const outside = accurate && !inside && !exceptionGranted;
  return (
    <div className="cam" role="dialog" aria-modal="true" aria-label="Camera">
      <video ref={video} className="cam-view" playsInline muted />
      <div className="cam-top">
        <button type="button" className="cam-x" onClick={onClose} aria-label="Close camera">×</button>
        <span className={`cam-gps ${ready ? 'ok' : 'bad'}`}>
          {milestoneName} · {!pos ? 'Finding GPS…' : !accurate ? `GPS ±${Math.round(pos.acc)} m — wait` : inside ? `Inside site · ±${Math.round(pos.acc)} m` : exceptionGranted ? `Exception · ${metres(dist!)} away` : 'Outside site'}
        </span>
      </div>
      {isRec && <div className="cam-rec">● REC {clock(recording)} / {clock(rules.maxVideoSeconds)}</div>}
      {flash && <div className="cam-flash" role="status">{flash}</div>}
      {problem && <div className="cam-block"><b>Camera or location blocked</b><p>{problem}</p><button type="button" className="btn btn-outline btn-sm" onClick={onClose}>Close</button></div>}
      {outside && !problem && (
        <div className="cam-block">
          <b>You must be at the site</b>
          <p>You are {metres(dist!)} from {site.name}. The site boundary is {site.radius} m. Move inside the site to take photos and videos.</p>
          <p className="caption">GPS accuracy ±{Math.round(pos!.acc)} m</p>
          {!photoOnly && <button type="button" className="btn btn-outline btn-sm" onClick={() => onAskException(dist!)}>Ask Admin for an exception</button>}
        </div>
      )}
      <div className="cam-stamp">
        <span>{site.name} · {istTime(now.toISOString())} IST</span>
        {pos && <span>{pos.lat.toFixed(4)}° N, {pos.lng.toFixed(4)}° E · {dist !== null ? `${metres(dist)} from centre` : ''}</span>}
      </div>
      <div className="cam-bottom">
        <div className="cam-modes" role="tablist">
          {(photoOnly ? (['PHOTO'] as const) : (['PHOTO', 'VIDEO'] as const)).map((m) => <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? 'on' : ''} disabled={isRec} onClick={() => setMode(m)}>{m === 'PHOTO' ? 'Photo' : 'Video'}</button>)}
        </div>
        <button type="button" className={`cam-shutter ${mode === 'VIDEO' ? 'video' : ''} ${isRec ? 'rec' : ''}`} disabled={!ready || (full && !isRec)} onClick={mode === 'PHOTO' ? shoot : record}
          aria-label={mode === 'PHOTO' ? 'Take photo' : isRec ? 'Stop recording' : 'Record video'} />
        <small className="cam-count">{counts.photos} photo{counts.photos === 1 ? '' : 's'} · {counts.videos} video{counts.videos === 1 ? '' : 's'}<br />No gallery</small>
      </div>
      <p className="cam-note">Only live shots count. GPS and time are stamped on each one.</p>
    </div>
  );
}
