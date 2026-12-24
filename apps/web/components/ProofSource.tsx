'use client';
import { useEffect, useRef, useState } from 'react';
import { currentPosition } from '../lib/position';
import type { Capture } from './ProofCamera';

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'];
const MAX_MB = { PHOTO: 25, VIDEO: 250 } as const;

interface Props {
  /** How many more of each this update or arrival can take. */
  room: { photos: number; videos: number };
  maxVideoSeconds: number;
  photoOnly?: boolean;
  onCamera: () => void;
  onPicked: (c: Capture[]) => void | Promise<void>;
  onClose: () => void;
}

/** Seconds of a chosen video, or null when this phone cannot read it (the server then measures it). */
function videoSeconds(f: File): Promise<number | null> {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(f);
    const done = (s: number | null) => { clearTimeout(t); URL.revokeObjectURL(url); resolve(s); };
    const t = setTimeout(() => done(null), 8000);
    v.preload = 'metadata';
    v.onloadedmetadata = () => done(Number.isFinite(v.duration) && v.duration > 0 ? Math.round(v.duration * 10) / 10 : null);
    v.onerror = () => done(null);
    v.src = url;
  });
}

/** "Camera or Gallery" for a site photo or video. Gallery files get the phone's GPS and time at the moment of upload. */
export function ProofSource({ room, maxVideoSeconds, photoOnly, onCamera, onPicked, onClose }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const live = useRef(true);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  async function use(list: File[]) {
    setError(''); setFiles([]);
    if (!list.length) return;
    const photos = list.filter((f) => PHOTO_TYPES.includes(f.type));
    const videos = photoOnly ? [] : list.filter((f) => VIDEO_TYPES.includes(f.type));
    if (photos.length + videos.length !== list.length) { setError(photoOnly ? 'Choose a JPG, PNG or WebP photo.' : 'Choose JPG, PNG or WebP photos, or MP4, MOV or WebM videos.'); return; }
    if (photos.length > room.photos) { setError(`You can add ${room.photos} more photo${room.photos === 1 ? '' : 's'}.`); return; }
    if (videos.length > room.videos) { setError(`You can add ${room.videos} more video${room.videos === 1 ? '' : 's'}.`); return; }
    if (photos.some((f) => f.size > MAX_MB.PHOTO * 1048576)) { setError(`A photo can be at most ${MAX_MB.PHOTO} MB.`); return; }
    if (videos.some((f) => f.size > MAX_MB.VIDEO * 1048576)) { setError(`A video can be at most ${MAX_MB.VIDEO} MB.`); return; }
    setBusy(true);
    try {
      const lengths = await Promise.all(list.map((f) => (videos.includes(f) ? videoSeconds(f) : null)));
      if (lengths.some((s) => s !== null && s > maxVideoSeconds + 0.5)) { setError(`A video can be at most ${maxVideoSeconds} seconds.`); return; }
      setFiles(list); // kept, so "Try again" does not ask for the files again
      const at = await currentPosition();
      if (!live.current) return;
      const capturedAt = new Date().toISOString();
      await onPicked(list.map((f, i) => ({
        source: 'GALLERY', kind: videos.includes(f) ? 'VIDEO' : 'PHOTO', blob: f, mimeType: f.type, capturedAt,
        latitude: at.lat, longitude: at.lng, accuracyM: at.acc, durationS: lengths[i],
      })));
    } catch (e) {
      if (live.current) setError((e as Error).message);
    } finally {
      if (live.current) setBusy(false);
    }
  }

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="proof-source-title">
      <div className="modal irm-modal">
        <h2 id="proof-source-title" className="section-title">{photoOnly ? 'Add a photo' : 'Add photos and videos'}</h2>
        <div className="pm-source">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={onCamera}>Camera</button>
          <button type="button" className="btn btn-outline" disabled={busy} onClick={() => input.current?.click()}>Gallery</button>
        </div>
        <input ref={input} type="file" hidden multiple={!photoOnly} aria-label="Choose from gallery" accept={[...PHOTO_TYPES, ...(photoOnly ? [] : VIDEO_TYPES)].join(',')}
          onChange={(e) => { const l = Array.from(e.target.files ?? []); e.target.value = ''; void use(l); }} />
        {busy ? <p className="body-sm" role="status">Reading the location…</p>
          : <p className="caption">You can upload from any location. The GPS and time are recorded and stamped on each one.</p>}
        {error && <span className="error" role="alert">{error}</span>}
        <div className="row">
          {error && files.length > 0 && <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => void use(files)}>Try again</button>}
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
