'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Field, errFields, errText } from '../../../../../components/IrmStaff';
import { PageLoading } from '../../../../../components/PageLoading';
import { PmShell } from '../../../../../components/PmShell';
import { Capture, ProofCamera } from '../../../../../components/ProofCamera';
import { ProofSource } from '../../../../../components/ProofSource';
import { api } from '../../../../../lib/api';
import { PmSite, StaffUpdate, istTime, metres } from '../../../../../lib/irm';
import { QueueItem, allItems, enqueue, onQueueChange, retry, runQueue } from '../../../../../lib/irm-queue';
import { BackLink } from '../../../../../components/BackLink';
import { PhotoViewer } from '../../../../../components/PhotoViewer';

const PROC: Record<string, string> = { UPLOADING: 'Uploading', QUEUED: 'Stamping…', DONE: 'Ready', FAILED: 'Could not process' };

/** M04 New site update: take photos and videos, write what was done, mark the milestone Done if complete, send for review. */
function UpdateScreen() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [u, setU] = useState<StaffUpdate | null>(null);
  const [site, setSite] = useState<PmSite | null>(null);
  const [local, setLocal] = useState<QueueItem[]>([]);
  const [caption, setCaption] = useState('');
  const [marksDone, setMarksDone] = useState(false);
  /** Adding photos and videos: first Camera or Gallery, then the camera. */
  const [adding, setAdding] = useState<'CHOOSE' | 'CAMERA' | null>(null);
  const [err, setErr] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const x = await api<StaffUpdate>(`/irm/admin/updates/${id}`);
      setU(x);
      setCaption((c) => c || x.caption || '');
      setMarksDone(x.marksDone);
      setSite((s) => s ?? null);
      if (!site) setSite(await api<PmSite>(`/irm/pm/projects/${x.projectId}`));
    } catch (e) { setErr(errText(e)); }
  }, [id, site]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const c = () => void allItems().then((l) => setLocal(l.filter((i) => i.updateId === id && i.status !== 'UPLOADED')));
    c();
    let last = 0;
    return onQueueChange(() => { c(); if (Date.now() - last > 3000) { last = Date.now(); void load(); } });
  }, [id, load]);
  // While the server is stamping, look again every few seconds.
  useEffect(() => {
    if (!u?.media.some((m) => m.processing === 'QUEUED' || m.processing === 'UPLOADING')) return;
    const t = setTimeout(() => void load(), 4000);
    return () => clearTimeout(t);
  }, [u, load]);
  // M02 "Post update" / "Re-shoot" arrive with ?camera=1: ask Camera or Gallery once; closing it leaves the PM here (M04).
  const [wantCamera, setWantCamera] = useState(false);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('camera') !== '1') return;
    setWantCamera(true);
    window.history.replaceState(null, '', window.location.pathname);
  }, []);
  useEffect(() => {
    if (!wantCamera || !u || !site) return;
    setWantCamera(false);
    if (u.status !== 'DRAFT' && u.status !== 'SENT_BACK') return;
    setAdding('CHOOSE');
  }, [wantCamera, u, site]);
  const thumbs = useMemo(() => new Map(local.filter((i) => i.blob && i.kind === 'PHOTO').map((i) => [i.id, URL.createObjectURL(i.blob!)])), [local]);
  useEffect(() => () => thumbs.forEach((v) => URL.revokeObjectURL(v)), [thumbs]);

  if (!u || !site) return err ? <div className="banner banner-error">{err}</div> : <PageLoading />;
  const editable = u.status === 'DRAFT' || u.status === 'SENT_BACK';
  const live = u.media;
  const photos = live.filter((m) => m.kind === 'PHOTO').length + local.filter((i) => i.kind === 'PHOTO').length;
  const videos = live.filter((m) => m.kind === 'VIDEO').length + local.filter((i) => i.kind === 'VIDEO').length;

  async function capture(c: Capture) {
    await enqueue({
      updateId: id, projectName: u!.projectName, milestoneName: u!.milestoneName, source: c.source, kind: c.kind, mimeType: c.mimeType, blob: c.blob, capturedAt: c.capturedAt,
      latitude: c.latitude, longitude: c.longitude, accuracyM: c.accuracyM, durationS: c.durationS, device: navigator.userAgent.slice(0, 200),
    });
  }
  async function removeServer(mediaId: string) {
    try { await api(`/irm/admin/media/${mediaId}`, { method: 'DELETE' }); void load(); } catch (e) { setErr(errText(e)); }
  }
  async function send() {
    setBusy(true); setErr(''); setFields({});
    try {
      await api(`/irm/admin/updates/${id}`, { method: 'PATCH', body: { caption, marksDone } });
      const r = await api<{ status: string }>(`/irm/admin/updates/${id}/submit`, { method: 'POST' });
      router.push(`/staff/irm?sent=${r.status}`);
    } catch (e) { const f = errFields(e); setFields(f); if (!Object.keys(f).length) setErr(errText(e)); } finally { setBusy(false); }
  }
  async function saveDraft() {
    try { await api(`/irm/admin/updates/${id}`, { method: 'PATCH', body: { caption, marksDone } }); } catch { /* kept on screen */ }
  }

  return (
    <>
      <BackLink fallback={`/staff/irm/projects/${u.projectId}`}>{u.projectName}</BackLink>
      <div><small className="caption">{u.milestoneName} · {u.phaseName}</small><h1 className="inv-h2">{u.status === 'SENT_BACK' ? 'Re-shoot and send again' : editable ? 'New site update' : u.statusLabel}</h1></div>
      {u.status === 'SENT_BACK' && u.reviewNote && <div className="inv-callout bad"><b>Sent back by Admin</b><span>“{u.reviewNote}”</span></div>}
      {u.status === 'WAITING' && <div className="inv-callout"><b>Waiting for Admin</b><span>Admin reviews it before investors see it.</span></div>}
      {u.status === 'PUBLISHED' && <div className="inv-callout"><b>Published {istTime(u.publishedAt)}</b><span>Investors and Growth Partners were told.</span></div>}
      {u.status === 'REJECTED' && <div className="inv-callout bad"><b>Rejected</b><span>{u.reviewNote}</span></div>}
      {err && <div className="banner banner-error" role="alert">{err}</div>}

      <div className="inv-split has-aside">
      <div className="inv-body">
      <div className="inv-card">
        <div className="inv-row"><b>Photos and videos <em aria-hidden="true">*</em></b><small className="caption">at least 1 photo and 1 video</small></div>
        <div className="pm-media">
          {live.map((m) => (
            <div key={m.id} className={`pm-thumb ${m.processing === 'FAILED' ? 'bad' : ''}`}>
              {m.kind === 'PHOTO' && m.url ? <PhotoViewer src={m.url} alt="Site photo" caption={`${u.projectName} · ${u.milestoneName}`} /> : <span className="pm-vid">{m.kind === 'VIDEO' ? `▶ ${m.durationS ? `0:${String(Math.round(m.durationS)).padStart(2, '0')}` : ''}` : '…'}</span>}
              <small>{m.processing === 'FAILED' ? m.failureReason : PROC[m.processing]}{m.source === 'GALLERY' ? ' · Gallery' : ''}{!m.inside && m.distanceM !== null ? ` · ${metres(m.distanceM)} from site` : ''}</small>
              {editable && <button type="button" className="link" onClick={() => removeServer(m.id)}>Remove</button>}
            </div>
          ))}
          {local.map((i) => (
            <div key={i.id} className={`pm-thumb ${i.status === 'FAILED' ? 'bad' : ''}`}>
              {thumbs.get(i.id) ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={thumbs.get(i.id)} alt="Photo waiting to upload" /> : <span className="pm-vid">▶ {i.durationS ? `0:${String(Math.round(i.durationS)).padStart(2, '0')}` : ''}</span>}
              <small>{i.status === 'FAILED' ? i.error : i.status === 'UPLOADING' ? `${Math.round(i.progress * 100)}% uploaded` : 'Waiting to upload'}</small>
              {i.status === 'FAILED' && <button type="button" className="link" onClick={() => retry(i.id)}>Retry</button>}
            </div>
          ))}
          {editable && <button type="button" className="pm-add" onClick={() => { setErr(''); setAdding('CHOOSE'); }}>+ {live.length + local.length ? 'Add more' : 'Add photos and videos'}</button>}
        </div>
        <small className="caption">{photos} photo{photos === 1 ? '' : 's'} · {videos} video{videos === 1 ? '' : 's'}</small>
        {fields.media && <span className="error" role="alert">{fields.media}</span>}
        {local.some((i) => i.status === 'WAITING') && <button type="button" className="btn btn-ghost btn-sm" onClick={() => void runQueue()}>Retry upload now</button>}
      </div>
      </div>

      <div className="inv-aside">
      <div className="inv-card">
        <Field id="caption" label="What was done" error={fields.caption}>
          <textarea id="caption" className="input" rows={4} maxLength={1000} disabled={!editable} placeholder="For example: Roads 1–3 base layer done, 1.2 km." value={caption} onChange={(e) => setCaption(e.target.value)} onBlur={saveDraft} />
        </Field>
        <label className="check"><input type="checkbox" disabled={!editable} checked={marksDone} onChange={(e) => { setMarksDone(e.target.checked); }} onBlur={saveDraft} /> Mark this milestone Done</label>
        {!site.project.autoPublish && <small className="caption">Needs Admin approval.</small>}
      </div>
      {editable && (
        <>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={send}>Send for review</button>
          <small className="caption center">{site.project.autoPublish ? 'This project publishes updates without review.' : 'Admin reviews before investors see it.'}</small>
        </>
      )}
      </div>
      </div>

      {adding === 'CHOOSE' && (
        <ProofSource room={{ photos: Math.max(0, site.rules.maxPhotos - photos), videos: Math.max(0, site.rules.maxVideos - videos) }} maxVideoSeconds={site.rules.maxVideoSeconds}
          onCamera={() => setAdding('CAMERA')} onPicked={async (l) => { for (const c of l) await capture(c); setAdding(null); }} onClose={() => setAdding(null)} />
      )}
      {adding === 'CAMERA' && (
        <ProofCamera site={site.project} milestoneName={u.milestoneName} rules={site.rules}
          counts={{ photos, videos, maxPhotos: site.rules.maxPhotos, maxVideos: site.rules.maxVideos }}
          onCapture={capture} onClose={() => setAdding(null)} />
      )}
    </>
  );
}

export default function Page() {
  return <PmShell>{() => <UpdateScreen />}</PmShell>;
}
