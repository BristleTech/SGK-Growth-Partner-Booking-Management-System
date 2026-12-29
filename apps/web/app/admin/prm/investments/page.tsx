'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AdminShell } from '../../../../components/AdminShell';
import { PrmStaffTabs, ViewOnlyNote } from '../../../../components/PrmTabs';
import { api } from '../../../../lib/api';
import { inr, inrShort } from '../../../../lib/prm';
import { errorText } from '../../../../lib/prm-closing';

interface Row {
  id: string; name: string; location: string; status: 'DRAFT' | 'PUBLISHED' | 'UNPUBLISHED'; projectValue: number; invested: number; percentInvested: number;
  full: boolean; investments: number; tenureMonths: number; returnRows: number; roi: string | null; sourceDealCode: string | null;
}
interface Source { dealId: string; dealCode: string; title: string; location: string; value: number | null; govtValue: number | null; sizeText: string | null; latitude: number | null; longitude: number | null }
const STATUS: Record<Row['status'], [string, string]> = { DRAFT: ['badge-neutral', 'Draft'], PUBLISHED: ['badge-ok', 'Published'], UNPUBLISHED: ['badge-pending', 'Unpublished'] };

/** Investment projects (PRM screen designs: Admin → PRM → Investments): list, and create from a cleared land deal or new. */
function Investments({ permissions }: { permissions: string[] }) {
  const router = useRouter();
  const [d, setD] = useState<{ items: Row[]; sources: Source[] } | null>(null);
  const [f, setF] = useState({ sourceDealId: '', name: '', location: '', projectValue: '', govtValue: '', sizeText: '', tenureMonths: '', paymentTerms: '', latitude: '', longitude: '' });
  const [err, setErr] = useState('');
  const can = permissions.includes('prm.projects.publish');
  const load = useCallback(() => api<{ items: Row[]; sources: Source[] }>('/prm/admin/projects').then(setD).catch(() => setErr('Could not load projects.')), []);
  useEffect(() => { load(); }, [load]);

  function pickSource(id: string) {
    const s = d?.sources.find((x) => x.dealId === id);
    setF(s ? {
      ...f, sourceDealId: id, name: s.title, location: s.location ?? '', projectValue: s.value ? String(s.value) : '', govtValue: s.govtValue ? String(s.govtValue) : '',
      sizeText: s.sizeText ?? '', latitude: s.latitude !== null ? String(s.latitude) : '', longitude: s.longitude !== null ? String(s.longitude) : '',
    } : { ...f, sourceDealId: '' });
  }
  async function create() {
    setErr('');
    try {
      const r = await api<{ id: string }>('/prm/admin/projects', {
        method: 'POST',
        body: { ...f, sourceDealId: f.sourceDealId || null, projectValue: Number(f.projectValue), govtValue: f.govtValue ? Number(f.govtValue) : null, tenureMonths: Number(f.tenureMonths),
          latitude: f.latitude || null, longitude: f.longitude || null },
      });
      router.push(`/admin/prm/investments/${r.id}`);
    } catch (e) {
      setErr(errorText(e));
    }
  }
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const list = (
    <section className="panel">
      {!d ? null : d.items.length === 0 ? <p className="help">No investment projects yet.</p> : (
        <div className="table-wrap">
          <table className="list">
            <thead><tr><th>Project</th><th>Value</th><th>Invested</th><th>ROI (set per project)</th><th>Tenure</th><th>Status</th><th><span className="sr-only">Action</span></th></tr></thead>
            <tbody>{d.items.map((p) => {
              const [t, w] = p.full ? ['badge-info', 'Full · hidden'] : STATUS[p.status];
              return (
                <tr key={p.id}>
                  <td><b>{p.name}</b>{p.sourceDealCode && <span className="help"> (from {p.sourceDealCode})</span>}<br /><span className="help">{p.location} · {p.investments} investment{p.investments === 1 ? '' : 's'}</span></td>
                  <td>{inrShort(p.projectValue)}</td>
                  <td>{p.percentInvested}%<br /><span className="help">{inrShort(p.invested)}</span></td>
                  <td>{p.roi ?? <span className="help">Not set</span>}</td>
                  <td>{p.tenureMonths} mo</td>
                  <td><span className={`badge ${t}`}>{w}</span></td>
                  <td><Link className="link" href={`/admin/prm/investments/${p.id}`}>{can ? 'Edit ROI' : 'Open'}</Link></td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
    </section>
  );

  return (
    <>
      <PrmStaffTabs permissions={permissions} />
      <div className="prm-head">
        <div><span className="eyebrow">GP PRM</span><h1 className="h1">Investment projects</h1>
          <p className="body-sm">Projects that GPI partners can invest in. Only published projects with a fully verified legal checklist appear in the partner&apos;s list.</p></div>
      </div>
      <ViewOnlyNote permissions={permissions} />
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {list}
      {can && d && (
        <section className="panel form prm-publish">
          <h2 className="section-title">Publish a project</h2>
          <label className="field"><span className="label">Start from <span className="req">*</span></span>
            <select className="input" value={f.sourceDealId} onChange={(e) => pickSource(e.target.value)}>
              <option value="">A new SGK project (not from a land deal)</option>
              {d.sources.map((s) => <option key={s.dealId} value={s.dealId}>Land deal {s.dealCode} · {s.title}</option>)}
            </select>
            <span className="help">Only land deals with all 4 legal items verified and the Advance paid, or a new SGK project.</span></label>
          <label className="field"><span className="label">Name <span className="req">*</span></span><input className="input" maxLength={160} value={f.name} onChange={set('name')} /></label>
          <label className="field"><span className="label">Location <span className="req">*</span></span><input className="input" maxLength={300} value={f.location} onChange={set('location')} /></label>
          <div className="prm-two">
            <label className="field"><span className="label">Project value (₹) <span className="req">*</span></span><input className="input" inputMode="numeric" value={f.projectValue} onChange={(e) => setF({ ...f, projectValue: e.target.value.replace(/[^0-9]/g, '') })} />
              <span className="help">{f.projectValue ? `${inr(Number(f.projectValue))} · ` : ''}Investment cap</span></label>
            <label className="field"><span className="label">Govt value (₹)</span><input className="input" inputMode="numeric" value={f.govtValue} onChange={(e) => setF({ ...f, govtValue: e.target.value.replace(/[^0-9]/g, '') })} />
              {f.govtValue && <span className="help">{inr(Number(f.govtValue))}</span>}</label>
            <label className="field"><span className="label">Size</span><input className="input" maxLength={80} value={f.sizeText} onChange={set('sizeText')} placeholder="e.g. 6 acres" /></label>
            <label className="field"><span className="label">Tenure (months to completion) <span className="req">*</span></span><input className="input" inputMode="numeric" value={f.tenureMonths} onChange={(e) => setF({ ...f, tenureMonths: e.target.value.replace(/[^0-9]/g, '') })} /></label>
          </div>
          <label className="field"><span className="label">Payment clause and terms &amp; conditions</span><textarea className="input" rows={4} maxLength={8000} value={f.paymentTerms} onChange={set('paymentTerms')} />
            <span className="help">Shown behind the &quot;Payment terms&quot; link on the partner&apos;s form.</span></label>
          <p className="help">Next: set the returns (ROI) rows, the payment phases (4 to start with) and their dates, then publish. Unpublishing hides it from new investments only.</p>
          <button className="btn btn-primary" onClick={create}>Save and set returns</button>
        </section>
      )}
    </>
  );
}

export default function Page() {
  return <AdminShell need="prm.view">{(me) => <Investments permissions={me.permissions} />}</AdminShell>;
}
