'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { PmShell } from '../../../components/PmShell';
import { PageLoading } from '../../../components/PageLoading';
import { api } from '../../../lib/api';
import { allItems, onQueueChange, rememberMaxAgeHours } from '../../../lib/irm-queue';

interface Sites {
  name: string; today: string;
  rules?: { maxAgeHours: number };
  sites: Array<{ projectId: string; name: string; location: string | null; kind: string; progress: number; inProgress: number; delayed: number; sentBack: number; current: string | null }>;
  updates: Array<{ id: string; projectId: string; projectName: string; milestoneName: string; status: string; statusLabel: string; caption: string | null; reviewNote: string | null; at: string }>;
}
const KIND: Record<string, string> = { PLOTTED: 'Plotted', APARTMENT: 'Apartment', VILLAS: 'Villas', CUSTOM: 'Custom' };
const hello = () => { const h = Number(new Date().toLocaleString('en-IN', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' })); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };

/** M01 My sites: assigned projects, items waiting to upload, and updates Admin sent back. */
function MySites() {
  const [d, setD] = useState<Sites | null>(null);
  const [err, setErr] = useState('');
  const [waiting, setWaiting] = useState(0);
  const [sent, setSent] = useState<string | null>(null);
  useEffect(() => { api<Sites>('/irm/pm/sites').then((x) => { setD(x); if (x.rules) rememberMaxAgeHours(x.rules.maxAgeHours); }).catch(() => setErr('Could not load your sites. Try again.')); }, []);
  // After "Send for review" (M04) the PM lands here with ?sent=<status>: show it once, then drop it from the address.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('sent');
    if (!q) return;
    setSent(q);
    window.history.replaceState(null, '', window.location.pathname);
  }, []);
  useEffect(() => { const c = () => void allItems().then((l) => setWaiting(l.filter((i) => i.status === 'WAITING' || i.status === 'UPLOADING').length)); c(); return onQueueChange(c); }, []);
  if (err) return <div className="banner banner-error">{err}</div>;
  if (!d) return <PageLoading />;
  const back = d.updates.filter((u) => u.status === 'SENT_BACK');
  const drafts = d.updates.filter((u) => u.status === 'DRAFT');
  return (
    <>
      <div><small className="caption">Your sites</small><h1 className="inv-h2">{hello()}, {d.name.split(' ').slice(-1)[0]}</h1></div>
      {sent && (
        <div className="inv-callout" role="status">
          <b>{sent === 'PUBLISHED' ? 'Published.' : 'Sent for review.'}</b>
          <span>{sent === 'PUBLISHED' ? 'Investors and Growth Partners were told.' : 'Admin checks it before investors see it.'}</span>
          <button type="button" className="link" style={{ justifySelf: 'start' }} onClick={() => setSent(null)}>Dismiss</button>
        </div>
      )}
      <div className={`inv-split${back.length || drafts.length || waiting ? ' has-aside' : ''}`}>
      <div className="inv-body">
      <div className="inv-grid">
      {d.sites.map((s) => (
        <Link key={s.projectId} href={`/staff/irm/projects/${s.projectId}`} className="inv-card">
          <div className="inv-row keep"><small className="inv-type">{KIND[s.kind] ?? s.kind}{s.location ? ` · ${s.location}` : ''}</small><b>{s.progress}%</b></div>
          <b>{s.name}</b>
          <span className="inv-bar-track sm"><span style={{ width: `${s.progress}%` }} /></span>
          <div className="inv-row">
            <small>{s.inProgress} in progress{s.delayed ? ` · ${s.delayed} delayed` : ''}{s.current ? ` · ${s.current}` : ''}</small>
            {s.sentBack > 0 ? <span className="badge badge-bad">{s.sentBack} sent back</span> : !s.delayed ? <span className="badge badge-ok">On track</span> : null}
          </div>
        </Link>
      ))}
      {d.sites.length === 0 && <div className="inv-card"><p className="inv-text">No site is assigned to you yet. Admin assigns you to a project.</p></div>}
      </div>
      </div>
      <div className="inv-aside">
      {waiting > 0 && (
        <Link href="/staff/irm/queue" className="inv-callout">
          <b>{waiting} item{waiting === 1 ? '' : 's'} waiting to upload</b>
          <span>Captured with no signal. They upload when you are back online.</span>
        </Link>
      )}
      {back.length > 0 && <h2 className="inv-h3">Sent back by Admin</h2>}
      {back.map((u) => (
        <div key={u.id} className="inv-card">
          <b>{u.milestoneName}</b>
          <span className="inv-text">“{u.reviewNote}”</span>
          <div className="inv-row"><small className="caption">{u.projectName}</small><Link className="btn btn-primary btn-sm" href={`/staff/irm/updates/${u.id}?camera=1`}>Re-shoot</Link></div>
        </div>
      ))}
      {drafts.length > 0 && <h2 className="inv-h3">Not sent yet</h2>}
      {drafts.map((u) => (
        <Link key={u.id} href={`/staff/irm/updates/${u.id}`} className="inv-card">
          <div className="inv-row"><b>{u.milestoneName}</b><span className="badge badge-neutral">Draft</span></div>
          <small className="caption">{u.projectName}{u.caption ? ` · ${u.caption.slice(0, 60)}` : ''}</small>
        </Link>
      ))}
      </div>
      </div>
    </>
  );
}

export default function Page() {
  return <PmShell>{() => <MySites />}</PmShell>;
}
