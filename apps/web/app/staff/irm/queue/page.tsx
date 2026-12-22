'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { PmShell } from '../../../../components/PmShell';
import { istTime } from '../../../../lib/irm';
import { QueueItem, allItems, mb, onQueueChange, removeItem, retry, runQueue } from '../../../../lib/irm-queue';

const LABEL: Record<QueueItem['status'], string> = { WAITING: 'Waiting', UPLOADING: 'Uploading', UPLOADED: 'Uploaded', FAILED: 'Failed' };

/** M05 Upload queue: shots are kept on the phone until the server has them, so a weak signal never loses a shot. */
function Queue() {
  const [items, setItems] = useState<QueueItem[] | null>(null);
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const load = () => void allItems().then(setItems);
    load();
    const off = onQueueChange(load);
    const net = () => setOnline(navigator.onLine);
    net();
    window.addEventListener('online', net); window.addEventListener('offline', net);
    return () => { off(); window.removeEventListener('online', net); window.removeEventListener('offline', net); };
  }, []);
  if (!items) return null;
  const pending = items.filter((i) => i.status !== 'UPLOADED');
  const done = items.filter((i) => i.status === 'UPLOADED').slice(0, 20);
  return (
    <>
      <h1 className="inv-h2">Upload queue</h1>
      {!online && <div className="banner banner-warn" role="status">No signal. Shots stay on this phone and upload when the signal is back.</div>}
      {pending.length > 0 && <button type="button" className="btn btn-primary" onClick={() => void runQueue()}>Retry now</button>}
      {!pending.length && <p className="caption">Nothing waiting. Every shot has reached the server.</p>}
      {pending.map((i) => (
        <div key={i.id} className="inv-card pm-q">
          <div className="inv-row"><b>{i.kind === 'PHOTO' ? 'Photo' : 'Video'} · {i.milestoneName}</b><span className={`badge ${i.status === 'FAILED' ? 'badge-bad' : 'badge-pending'}`}>{LABEL[i.status]}</span></div>
          <small className="caption">{i.projectName} · taken {istTime(i.capturedAt)} · {mb(i.size)}</small>
          {i.status === 'UPLOADING' && <div className="pm-bar"><span style={{ width: `${Math.round(i.progress * 100)}%` }} /></div>}
          {i.error && <small className="error">{i.error}</small>}
          <div className="inv-row">
            {i.materialId ? <span className="caption">Material photo</span> : <Link className="link" href={`/staff/irm/updates/${i.updateId}`}>Open update</Link>}
            {i.status === 'FAILED' && <span><button type="button" className="link" onClick={() => retry(i.id)}>Retry</button> · <button type="button" className="link" onClick={() => removeItem(i.id).then(() => setItems((l) => l?.filter((x) => x.id !== i.id) ?? null))}>Delete</button></span>}
          </div>
        </div>
      ))}
      {done.length > 0 && <h2 className="inv-h3">Uploaded</h2>}
      {done.map((i) => (
        <div key={i.id} className="inv-card pm-q">
          <div className="inv-row"><b>{i.kind === 'PHOTO' ? 'Photo' : 'Video'} · {i.milestoneName}</b><span className="badge badge-ok">Uploaded</span></div>
          <small className="caption">{i.projectName} · {istTime(i.doneAt ?? i.createdAt)}</small>
        </div>
      ))}
    </>
  );
}

export default function Page() {
  return <PmShell>{() => <Queue />}</PmShell>;
}
