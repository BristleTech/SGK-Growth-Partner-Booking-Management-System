'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { MaterialForm, QualityForm, StaffMaterialsList } from '../../../../../../components/IrmMaterials';
import { errText } from '../../../../../../components/IrmStaff';
import { PageLoading } from '../../../../../../components/PageLoading';
import { PmShell } from '../../../../../../components/PmShell';
import { Capture, ProofCamera } from '../../../../../../components/ProofCamera';
import { api } from '../../../../../../lib/api';
import { PmSite, StaffMaterials } from '../../../../../../lib/irm';
import { QueueItem, allItems, enqueue, onQueueChange } from '../../../../../../lib/irm-queue';

/** M06 Materials: log an arrival (details, invoice, live site photo) and test results for one site. */
function Materials() {
  const { id } = useParams<{ id: string }>();
  const [site, setSite] = useState<PmSite | null>(null);
  const [data, setData] = useState<StaffMaterials | null>(null);
  const [form, setForm] = useState<'MATERIAL' | 'QUALITY' | null>(null);
  const [camera, setCamera] = useState<{ materialId: string; name: string } | null>(null);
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
  if (!site || !data) return err ? <div className="banner banner-error">{err}</div> : <PageLoading />;
  const milestones = site.pipeline.phases.flatMap((p) => p.milestones.map((m) => ({ id: m.id, name: m.name })));
  const photos = camera ? (data.arrivals.find((a) => a.id === camera.materialId)?.photos.length ?? 0) + waiting.filter((w) => w.materialId === camera.materialId).length : 0;

  async function capture(c: Capture) {
    await enqueue({
      updateId: '', materialId: camera!.materialId, projectName: site!.project.name, milestoneName: camera!.name, kind: 'PHOTO', mimeType: c.mimeType, blob: c.blob,
      capturedAt: c.capturedAt, latitude: c.latitude, longitude: c.longitude, accuracyM: c.accuracyM, durationS: null, device: navigator.userAgent.slice(0, 200),
    });
  }
  async function toggle(q: StaffMaterials['quality'][number]) {
    try { await api(`/irm/admin/quality-records/${q.id}`, { method: 'PATCH', body: { investorVisible: !q.investorVisible } }); load(); } catch (e) { setErr(errText(e)); }
  }

  return (
    <>
      <Link className="link" href={`/staff/irm/projects/${id}`}>‹ {site.project.name}</Link>
      <h1 className="inv-h2">Materials</h1>
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {msg && <div className="banner banner-info" role="status">{msg}</div>}
      {waiting.length > 0 && <div className="banner banner-info">{waiting.length} material photo{waiting.length === 1 ? '' : 's'} waiting to upload. <Link className="link" href="/staff/irm/queue">Upload queue</Link></div>}
      <div className="pm-two-btn">
        <button type="button" className="btn btn-primary" onClick={() => { setForm('MATERIAL'); setMsg(''); }}>+ Log material</button>
        <button type="button" className="btn btn-outline" onClick={() => { setForm('QUALITY'); setMsg(''); }}>+ Test result</button>
      </div>
      <div className="inv-card">
        <StaffMaterialsList data={data} compact canRemove={false} canEdit onRemove={() => undefined} onToggle={toggle} />
      </div>
      {data.arrivals.filter((a) => !a.photos.length && !waiting.some((w) => w.materialId === a.id)).map((a) => (
        <div key={a.id} className="inv-callout"><b>{a.material}: site photo missing</b><span>Investors see an arrival only with its site photo. <button type="button" className="link" onClick={() => setCamera({ materialId: a.id, name: a.material })}>Take it now</button></span></div>
      ))}
      {form === 'MATERIAL' && <MaterialForm projectId={id} milestones={milestones} onCancel={() => setForm(null)}
        onSaved={(mid) => { setForm(null); load(); setCamera({ materialId: mid, name: 'Material' }); setMsg('Saved. Now take a photo of the material at the site.'); }} />}
      {form === 'QUALITY' && <QualityForm projectId={id} milestones={milestones} onCancel={() => setForm(null)} onSaved={() => { setForm(null); setMsg('Test result saved.'); load(); }} />}
      {camera && site.project.latitude !== null && (
        <ProofCamera photoOnly
          site={{ name: site.project.name, latitude: site.project.latitude, longitude: site.project.longitude!, radius: site.project.radius }}
          milestoneName={camera.name} rules={site.rules} exceptionGranted={false}
          counts={{ photos, videos: 0, maxPhotos: 3, maxVideos: 0 }}
          onCapture={capture} onAskException={() => undefined} onClose={() => { setCamera(null); load(); }} />
      )}
    </>
  );
}

export default function Page() {
  return <PmShell>{() => <Materials />}</PmShell>;
}
