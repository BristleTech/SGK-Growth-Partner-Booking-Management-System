'use client';
import { useEffect, useState } from 'react';

/**
 * A photo that opens large on the same page when clicked (no new tab).
 * Esc, the Close button or a click on the dark background closes it.
 */
export function PhotoViewer({ src, alt, caption, originalUrl }: { src: string; alt: string; caption?: string; originalUrl?: string | null }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = before; };
  }, [open]);
  return (
    <>
      <button type="button" className="photo-open" onClick={() => setOpen(true)} aria-label={`Open ${alt}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={alt} />
      </button>
      {open && (
        <div className="photo-viewer" role="dialog" aria-modal="true" aria-label={alt} onClick={() => setOpen(false)}>
          <div className="photo-viewer-bar" onClick={(e) => e.stopPropagation()}>
            <span>{caption}</span>
            <span className="photo-viewer-actions">
              {originalUrl && <a href={originalUrl} target="_blank" rel="noopener noreferrer">Original file</a>}
              <button type="button" onClick={() => setOpen(false)} autoFocus>Close ✕</button>
            </span>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt={alt} onClick={(e) => e.stopPropagation()} />
        </div>
      )}
    </>
  );
}
