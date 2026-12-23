'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Field, FormModal, errFields, errText } from '../../../../../components/IrmStaff';
import { PageLoading } from '../../../../../components/PageLoading';
import { PmShell } from '../../../../../components/PmShell';
import { Capture, ProofCamera } from '../../../../../components/ProofCamera';
import { api } from '../../../../../lib/api';
import { PmSite, StaffUpdate, istTime, metres } from '../../../../../lib/irm';
import { NO_PIN, QueueItem, allItems, enqueue, mb, onQueueChange, retry, runQueue } from '../../../../../lib/irm-queue';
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
  const [camera, setCamera] = useState(false);
  const [ask, setAsk] = useState<number | null>(null);
  const [reason, setReason] = useState('');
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
  // M02 "Post update" / "Re-shoot" arrive with ?camera=1: open the camera once (M03); closing it leaves the PM here (M04).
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
    if (site.project.latitude === null || site.project.longitude === null) setErr(NO_PIN); else setCamera(true);
  }, [wantCamera, u, site]);
  const thumbs = useMemo(() => new Map(local.filter((i) => i.blob && i.kind === 'PHOTO').map((i) => [i.id, URL.createObjectURL(i.blob!)])), [local]);
  useEffect(() => () => thumbs.forEach((v) => URL.revokeObjectURL(v)), [thumbs]);

  if (!u || !site) return err ? <div className="banner banner-error">{err}</div> : <PageLoading />;
  const editable = u.status === 'DRAFT' || u.status === 'SENT_BACK';
  const live = u.media;
  const photos = live.filter((m) => m.kind === 'PHOTO').length + local.filter((i) => i.kind === 'PHOTO').length;
  const videos = live.filter((m) => m.kind === 'VIDEO').length + local.filter((i) => i.kind === 'VIDEO').length;
  const granted = !!u.exception.granted;

  async function capture(c: Capture) {
    await enqueue({
      updateId: id, projectName: u!.projectName, milestoneName: u!.milestoneName, kind: c.kind, mimeType: c.mimeType, blob: c.blob, capturedAt: c.capturedAt,
      latitude: c.latitude, longitude: c.longitude, accuracyM: c.accuracyM, durationS: c.durationS, device: navigator.userAgent.slice(0, 200),
    });
  }
  function openCamera() {
    if (site!.project.latitude === null || site!.project.longitude === null) { setErr(NO_PIN); return; }
    setErr(''); setCamera(true);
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
  async function askException() {
    setBusy(true); setFields({});
    try {
      await api(`/irm/admin/updates/${id}/exception-request`, { method: 'POST', body: { reason, distanceM: ask } });
      setAsk(null); setCamera(false); void load();
    } catch (e) { setFields(errFields(e)); } finally { setBusy(false); }
  }

  return (
    <>
      <BackLink fallback={`/staff/irm/projects/${u.projectId}`}>{u.projectName}</BackLink>
      <div><small className="caption">{u.milestoneName} · {u.phaseName}</small><h1 className="inv-h2">{u.status === 'SENT_BACK' ? 'Re-shoot and send again' : editable ? 'New site update' : u.statusLabel}</h1></div>
      {u.status === 'SENT_BACK' && u.reviewNote && <div className="inv-callout bad"><b>Sent back by Admin</b><span>“{u.reviewNote}”</span></div>}
      {u.status === 'WAITING' && <div className="inv-callout"><b>Waiting for Admin</b><span>Admin reviews it before investors see it.</span></div>}
      {u.status === 'PUBLISHED' && <div className="inv-callout"><b>Published {istTime(u.publishedAt)}</b><span>Investors and Growth Partners were told.</span></div>}
      {u.status === 'REJECTED' && <div className="inv-callout bad"><b>Rejected</b><span>{u.reviewNote}</span></div>}
      {u.exception.reason && !granted && <div className="banner banner-info">Exception asked: “{u.exception.reason}”. Admin will reply.</div>}
      {granted && <div className="banner banner-warn">Admin allowed capture outside the boundary for this update: {u.exception.granted}</div>}
      {err && <div className="banner banner-error" role="alert">{err}</div>}

      <div className="inv-card">
        <div className="inv-row"><b>Photos and videos <em aria-hidden="true">*</em></b><small className="caption">at least 1 photo and 1 video</small></div>
        <div className="pm-media">
          {live.map((m) => (
            <div key={m.id} className={`pm-thumb ${m.processing === 'FAILED' ? 'bad' : ''}`}>
              {m.kind === 'PHOTO' && m.url ? <PhotoViewer src={m.url} alt="Site photo" caption={`${u.projectName} · ${u.milestoneName}`} /> : <span className="pm-vid">{m.kind === 'VIDEO' ? `▶ ${m.durationS ? `0:${String(Math.round(m.durationS)).padStart(2, '0')}` : ''}` : '…'}</span>}
              <small>{m.processing === 'FAILED' ? m.failureReason : PROC[m.processing]}{!m.inside ? ` · ${metres(m.distanceM)} away` : ''}</small>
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
          {editable && <button type="button" className="pm-add" onClick={openCamera}>+ {live.length + local.length ? 'Add more' : 'Open camera'}</button>}
        </div>
        <small className="caption">{photos} photo{photos === 1 ? '' : 's'} · {videos} video{videos === 1 ? '' : 's'}{u.checks.inside ? (live.length ? ' · all inside site' : '') : ' · some outside site (exception)'}</small>
        {fields.media && <span className="error" role="alert">{fields.media}</span>}
        {local.some((i) => i.status === 'WAITING') && <button type="button" className="btn btn-ghost btn-sm" onClick={() => void runQueue()}>Retry upload now</button>}
      </div>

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
          <small className="caption" style={{ textAlign: 'center' }}>{site.project.autoPublish ? 'This project publishes updates without review.' : 'Admin reviews before investors see it.'}</small>
        </>
      )}

      {camera && site.project.latitude !== null && (
        <ProofCamera
          site={{ name: site.project.name, latitude: site.project.latitude, longitude: site.project.longitude!, radius: site.project.radius }}
          milestoneName={u.milestoneName} rules={site.rules} exceptionGranted={granted}
          counts={{ photos, videos, maxPhotos: site.rules.maxPhotos, maxVideos: site.rules.maxVideos }}
          onCapture={capture} onAskException={(d) => { setAsk(d); setReason(''); }} onClose={() => setCamera(false)} />
      )}
      {ask !== null && (
        <FormModal title="Ask Admin for an exception" line={`You are ${metres(ask)} from the site. Admin can allow this one update from outside the boundary.`} error={null} busy={busy} submitLabel="Send to Admin" onCancel={() => setAsk(null)} onSubmit={askException}>
          <Field id="why" label="Why is the work outside the boundary?" error={fields.reason}><textarea id="why" className="input" maxLength={300} placeholder="For example: panels are cast at the precast yard" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </FormModal>
      )}
    </>
  );
}

export default function Page() {
  return <PmShell>{() => <UpdateScreen />}</PmShell>;
}
