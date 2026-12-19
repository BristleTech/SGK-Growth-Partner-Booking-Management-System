'use client';
import { useRef, useState } from 'react';
import { CameraCapture } from './CameraCapture';

/**
 * "Take a photo" that really opens the camera: on a phone or tablet it opens the camera app (file input with `capture`);
 * on a computer, where browsers ignore `capture` and show the file picker, it opens the live webcam dialog instead.
 */
export function CameraButton({ label, className = 'btn btn-outline btn-sm', facing = 'environment', disabled, title, hint, fileName = 'photo.jpg', onFiles }: {
  label: string; className?: string; facing?: 'user' | 'environment'; disabled?: boolean; title?: string; hint?: string; fileName?: string;
  onFiles: (files: FileList) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  function start() {
    if (disabled) return;
    if (window.matchMedia('(pointer: coarse)').matches) input.current?.click();
    else setOpen(true);
  }
  function taken(f: File) {
    setOpen(false);
    const dt = new DataTransfer();
    dt.items.add(f);
    onFiles(dt.files);
  }
  return (
    <>
      <button type="button" className={className} onClick={start} disabled={disabled}>{label}</button>
      <input ref={input} type="file" hidden accept="image/*" capture={facing}
        onChange={(e) => { if (e.target.files?.length) onFiles(e.target.files); e.target.value = ''; }} />
      {open && (
        <CameraCapture facing={facing} fileName={fileName} onClose={() => setOpen(false)} onCapture={taken}
          title={title ?? label} hint={hint ?? (facing === 'user' ? 'Face the camera in good light.' : 'Hold the document or view steady and in good light.')} />
      )}
    </>
  );
}
