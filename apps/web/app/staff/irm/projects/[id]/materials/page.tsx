'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { MaterialForm, QualityForm, StaffMaterialsList } from '../../../../../../components/IrmMaterials';
import { errText } from '../../../../../../components/IrmStaff';
import { PageLoading } from '../../../../../../components/PageLoading';
import { PmMe, PmShell } from '../../../../../../components/PmShell';
import { Capture, ProofCamera } from '../../../../../../components/ProofCamera';
import { ProofSource } from '../../../../../../components/ProofSource';
import { api } from '../../../../../../lib/api';
import { PmSite, StaffMaterials, istTime } from '../../../../../../lib/irm';
import { QueueItem, allItems, enqueue, onQueueChange } from '../../../../../../lib/irm-queue';
import { BackLink } from '../../../../../../components/BackLink';

/** Where the photo goes (Camera or Gallery is asked first; `live` = the camera is open): into the open M06 form (held until "Save arrival"), or to an arrival saved without one. */
type CameraFor = ({ kind: 'FORM'; name: string } | { kind: 'ARRIVAL'; materialId: string; name: string }) & { live?: boolean };

/** M06 Materials: log an arrival (details, invoice, site photo in the same form) and test results for one site. */
function Materials({ me }: { me: PmMe }) {
  const { id } = useParams<{ id: string }>();
  const [site, setSite] = useState<PmSite | null>(null);
  const [data, setData] = useState<StaffMaterials | null>(null);
  const [form, setForm] = useState<'MATERIAL' | 'QUALITY' | null>(null);
  const [camera, setCamera] = useState<CameraFor | null>(null);
  const [shot, setShot] = useState<Capture | null>(null);
  const [waiting, setWaiting] = useState<QueueItem[]>([]);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const load = useCallback(() => {
    api<StaffMaterials>(`/irm/admin/projects/${id}/materials`).then(setData).catch((e) => setErr(errText(e)));
  }, [id]);
  useEffect(() => { api<PmSite>(`/irm/pm/projects/${id}`).then(setSite).catch((e) => setErr(errText(e))); load(); }, [id, load]);
  useEffect(() => {
    const c = () => void allItems().then((l) => setWaiting(l.filter((i) => i.materialId && i.status !== 'UPLOADED')));
    c();
    return onQueueChange(() => { c(); load(); });
  }, [load]);
  const shotUrl = useMemo(() => (shot ? URL.createObjectURL(shot.blob) : null), [shot]);
  useEffect(() => () => { if (shotUrl) URL.revokeObjectURL(shotUrl); }, [shotUrl]);
  if (!site || !data) return err ? <div className="banner banner-error">{err}</div> : <PageLoading />;
  const milestones = site.pipeline.phases.flatMap((p) => p.milestones.map((m) => ({ id: m.id, name: m.name })));
  const photos = camera?.kind === 'ARRIVAL' ? (data.arrivals.find((a) => a.id === camera.materialId)?.photos.length ?? 0) + waiting.filter((w) => w.materialId === camera.materialId).length : 0;
  const stamp = shot ? [
    `${site.project.name} · ${istTime(shot.capturedAt)} IST`,
    `${shot.latitude.toFixed(4)}° N, ${shot.longitude.toFixed(4)}° E · ±${Math.round(shot.accuracyM)} m · ${me.fullName} (PM)`,
    ...(shot.source === 'GALLERY' ? ['From gallery · time and GPS of upload'] : []),
  ] : [];

  const toQueue = (materialId: string, name: string, c: Capture) => enqueue({
    updateId: '', materialId, projectName: site.project.name, milestoneName: name, source: c.source, kind: 'PHOTO', mimeType: c.mimeType, blob: c.blob,
    capturedAt: c.capturedAt, latitude: c.latitude, longitude: c.longitude, accuracyM: c.accuracyM, durationS: null, device: navigator.userAgent.slice(0, 200),
  });
  async function capture(c: Capture) {
    if (!camera) return;
    if (camera.kind === 'FORM') { setShot(c); setCamera(null); return; }
    await toQueue(camera.materialId, camera.name, c);
  }
  function takeFor(materialId: string, name: string) {
    setErr(''); setCamera({ kind: 'ARRIVAL', materialId, name });
  }
  async function saved(materialId: string, material: string) {
    // The arrival is saved; its photo goes up through the upload queue (it stays queued on the phone if the signal drops).
    if (shot) await toQueue(materialId, material, shot);
    setShot(null); setForm(null); load();
    setMsg('Arrival saved. The site photo is uploading.');
  }
  async function toggle(q: StaffMaterials['quality'][number]) {
    try { await api(`/irm/admin/quality-records/${q.id}`, { method: 'PATCH', body: { investorVisible: !q.investorVisible } }); load(); } catch (e) { setErr(errText(e)); }
  }

  return (
    <>
      <BackLink fallback={`/staff/irm/projects/${id}`}>{site.project.name}</BackLink>
      <h1 className="inv-h2">Materials</h1>
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {msg && <div className="banner banner-info" role="status">{msg}</div>}
      {waiting.length > 0 && <div className="banner banner-info">{waiting.length} material photo{waiting.length === 1 ? '' : 's'} waiting to upload. <Link className="link" href="/staff/irm/queue">Upload queue</Link></div>}
      <div className="pm-two-btn">
        <button type="button" className="btn btn-primary" onClick={() => { setForm('MATERIAL'); setShot(null); setMsg(''); }}>Log material</button>
        <button type="button" className="btn btn-outline" onClick={() => { setForm('QUALITY'); setMsg(''); }}>Test result</button>
      </div>
      <div className="inv-card">
        <StaffMaterialsList data={data} compact canRemove={false} canEdit onRemove={() => undefined} onToggle={toggle} />
      </div>
      {data.arrivals.filter((a) => !a.photos.length && !waiting.some((w) => w.materialId === a.id)).map((a) => (
        <div key={a.id} className="inv-callout"><b>{a.material}: site photo missing</b><span>Investors see an arrival only with its site photo. <button type="button" className="link" onClick={() => takeFor(a.id, a.material)}>Add it now</button></span></div>
      ))}
      {form === 'MATERIAL' && (
        <MaterialForm projectId={id} milestones={milestones} onCancel={() => { setForm(null); setShot(null); }} onSaved={saved}
          photo={{ url: shotUrl, stamp, onTake: (material) => setCamera({ kind: 'FORM', name: material || 'Material' }) }} />
      )}
      {form === 'QUALITY' && <QualityForm projectId={id} milestones={milestones} onCancel={() => setForm(null)} onSaved={() => { setForm(null); setMsg('Test result saved.'); load(); }} />}
      {camera && !camera.live && (
        <ProofSource photoOnly room={{ photos: camera.kind === 'FORM' ? 1 : Math.max(0, 3 - photos), videos: 0 }} maxVideoSeconds={site.rules.maxVideoSeconds}
          onCamera={() => setCamera({ ...camera, live: true })} onPicked={async (l) => { for (const c of l) await capture(c); setCamera(null); load(); }} onClose={() => setCamera(null)} />
      )}
      {camera?.live && (
        <ProofCamera photoOnly
          site={site.project} milestoneName={camera.name} rules={site.rules}
          counts={camera.kind === 'FORM' ? { photos: 0, videos: 0, maxPhotos: 1, maxVideos: 0 } : { photos, videos: 0, maxPhotos: 3, maxVideos: 0 }}
          onCapture={capture} onClose={() => { setCamera(null); load(); }} />
      )}
    </>
  );
}

export default function Page() {
  return <PmShell>{(me) => <Materials me={me} />}</PmShell>;
}
