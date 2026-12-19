'use client';
import { useEffect, useRef, useState } from 'react';
import { canvasToJpeg } from '../lib/files';

/**
 * Live camera dialog for computers (phones use their own camera app through `capture`). Shows the webcam,
 * takes one still as a JPEG and hands it to `onCapture`. Stops the camera when it closes.
 */
export function CameraCapture({ onCapture, onClose, facing = 'user', title = 'Take your passport size photo', hint = 'Face the camera in good light, with a plain background.', fileName = 'passport-photo.jpg' }: {
  onCapture: (f: File) => void; onClose: () => void; facing?: 'user' | 'environment'; title?: string; hint?: string; fileName?: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    let live = true;
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('This browser cannot open the camera. Please use Upload instead.');
      return;
    }
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false })
      .then((s) => {
        if (!live) return s.getTracks().forEach((t) => t.stop());
        stream.current = s;
        if (video.current) video.current.srcObject = s;
      })
      .catch(() => setError('Could not open the camera. Allow camera access in your browser, or use Upload instead.'));
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    window.addEventListener('keydown', esc);
    return () => {
      live = false;
      window.removeEventListener('keydown', esc);
      stream.current?.getTracks().forEach((t) => t.stop());
    };
  }, [facing]);

  async function snap() {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext('2d')!.drawImage(v, 0, 0);
    const f = await canvasToJpeg(canvas, fileName);
    if (f) onCapture(f);
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Take a photo" onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div onClick={(e) => e.stopPropagation()}
        style={{ background: '#fff', borderRadius: 10, padding: 16, width: 'min(480px, 100%)', textAlign: 'center' }}>
        <h2 style={{ margin: '0 0 10px', fontSize: '1.1rem' }}>{title}</h2>
        {error ? (
          <p role="alert" style={{ color: '#b3261e', fontSize: '.9rem' }}>{error}</p>
        ) : (
          <>
            <video ref={video} autoPlay playsInline muted onLoadedMetadata={() => setReady(true)}
              style={{ width: '100%', borderRadius: 6, background: '#000', transform: facing === 'user' ? 'scaleX(-1)' : undefined }} />
            <p style={{ margin: '6px 0 0', fontSize: '.8rem', color: '#6b706c' }}>{hint}</p>
          </>
        )}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginTop: 12 }}>
          <button type="button" onClick={onClose}
            style={{ padding: '8px 16px', border: '1.5px solid #34501c', borderRadius: 3, background: '#fff', color: '#34501c', fontWeight: 600, cursor: 'pointer' }}>
            Cancel
          </button>
          {!error && (
            <button type="button" onClick={snap} disabled={!ready}
              style={{ padding: '8px 16px', border: 0, borderRadius: 3, background: '#34501c', color: '#fff', fontWeight: 600, cursor: ready ? 'pointer' : 'wait', opacity: ready ? 1 : 0.6 }}>
              Capture
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
