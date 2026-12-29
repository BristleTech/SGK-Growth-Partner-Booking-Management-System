'use client';
import { useCallback, useEffect, useState } from 'react';
import { AdminShell } from '../../../../../components/AdminShell';
import { IrmTabs, errFields, errText } from '../../../../../components/IrmStaff';
import { api } from '../../../../../lib/api';
import { BackLink } from '../../../../../components/BackLink';

interface Summary { id: string; name: string; kind: string; kindLabel: string; active: boolean; phases: number; milestones: number; fromProject: boolean }
interface TM { name: string; weight: number | string; proofRequired: boolean; approvals: string[] }
interface Full { id?: string; name: string; kind: string; active: boolean; phases: Array<{ name: string; milestones: TM[] }> }
const KINDS: Array<[string, string]> = [['PLOTTED', 'Plotted'], ['APARTMENT', 'Apartment'], ['VILLAS', 'Villas'], ['CUSTOM', 'Custom']];

/** One template: phases, milestones, weights, proof and the approvals each waits for. Saving replaces it; projects keep their copy. */
function Editor({ t, can, onSaved, onClose }: { t: Full; can: boolean; onSaved: (msg: string) => void; onClose: () => void }) {
  const [x, setX] = useState<Full>(t);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const setPhase = (i: number, p: Full['phases'][number]) => setX({ ...x, phases: x.phases.map((q, k) => (k === i ? p : q)) });
  const move = <T,>(list: T[], i: number, d: -1 | 1) => { const n = [...list]; const j = i + d; if (j < 0 || j >= n.length) return n; [n[i], n[j]] = [n[j], n[i]]; return n; };
  async function save() {
    setBusy(true); setErr(''); setFields({});
    try {
      const body = { ...x, phases: x.phases.map((p) => ({ ...p, milestones: p.milestones.map((m) => ({ ...m, weight: Number(m.weight) })) })) };
      if (x.id) await api(`/irm/admin/templates/${x.id}`, { method: 'PUT', body }); else await api('/irm/admin/templates', { method: 'POST', body });
      onSaved('Template saved. Projects set up before keep their own pipeline.');
    } catch (e) { const f = errFields(e); setFields(f); setErr(Object.keys(f).length ? Object.values(f)[0] : errText(e)); } finally { setBusy(false); }
  }
  return (
    <section className="panel">
      <div className="irm-risk"><h2 className="section-title">{x.id ? `Edit: ${t.name}` : 'New template'}</h2><button className="btn btn-ghost btn-sm" onClick={onClose}>Close</button></div>
      <div className="irm-grid2">
        <div className="field"><label className="label" htmlFor="tn">Name</label><input id="tn" className="input" disabled={!can} maxLength={120} value={x.name} onChange={(e) => setX({ ...x, name: e.target.value })} />{fields.name && <span className="error">{fields.name}</span>}</div>
        <div className="field"><label className="label" htmlFor="tk">Type</label><select id="tk" className="input" disabled={!can} value={x.kind} onChange={(e) => setX({ ...x, kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
      </div>
      {x.id && <label className="check"><input type="checkbox" disabled={!can} checked={x.active} onChange={(e) => setX({ ...x, active: e.target.checked })} /> Offer this template when setting up a project</label>}
      {x.phases.map((p, i) => (
        <div key={i} className="irm-phase">
          <div className="irm-phase-head">
            <span className="inv-num">{i + 1}</span>
            <input className="input" aria-label={`Phase ${i + 1} name`} disabled={!can} value={p.name} onChange={(e) => setPhase(i, { ...p, name: e.target.value })} />
            {can && <span className="irm-actions">
              <button className="btn btn-ghost btn-sm" aria-label="Move phase up" onClick={() => setX({ ...x, phases: move(x.phases, i, -1) })}>↑</button>
              <button className="btn btn-ghost btn-sm" aria-label="Move phase down" onClick={() => setX({ ...x, phases: move(x.phases, i, 1) })}>↓</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setX({ ...x, phases: x.phases.filter((_, k) => k !== i) })}>Remove</button>
            </span>}
          </div>
          <table className="list irm-ms">
            <thead><tr><th>Milestone</th><th>Weight</th><th>Proof</th><th>Waits for approvals (comma separated)</th><th /></tr></thead>
            <tbody>
              {p.milestones.map((m, j) => {
                const setM = (n: TM) => setPhase(i, { ...p, milestones: p.milestones.map((q, k) => (k === j ? n : q)) });
                return (
                  <tr key={j}>
                    <td><input className="input" aria-label="Milestone name" disabled={!can} value={m.name} onChange={(e) => setM({ ...m, name: e.target.value })} />{fields[`phases.${i}.${j}`] && <span className="error">{fields[`phases.${i}.${j}`]}</span>}</td>
                    <td style={{ width: 90 }}><input className="input" aria-label="Weight" inputMode="decimal" disabled={!can} value={String(m.weight)} onChange={(e) => setM({ ...m, weight: e.target.value })} /></td>
                    <td><label className="check"><input type="checkbox" disabled={!can} checked={m.proofRequired} onChange={(e) => setM({ ...m, proofRequired: e.target.checked })} /> Photo + video</label></td>
                    <td><input className="input" aria-label="Approvals" disabled={!can} value={m.approvals.join(', ')} onChange={(e) => setM({ ...m, approvals: e.target.value.split(',').map((s) => s.trimStart()) })} /></td>
                    <td className="irm-actions">{can && <>
                      <button className="btn btn-ghost btn-sm" aria-label="Move up" onClick={() => setPhase(i, { ...p, milestones: move(p.milestones, j, -1) })}>↑</button>
                      <button className="btn btn-ghost btn-sm" aria-label="Move down" onClick={() => setPhase(i, { ...p, milestones: move(p.milestones, j, 1) })}>↓</button>
                      <button className="btn btn-ghost btn-sm" onClick={() => setPhase(i, { ...p, milestones: p.milestones.filter((_, k) => k !== j) })}>Remove</button>
                    </>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {can && <button className="btn btn-ghost btn-sm" onClick={() => setPhase(i, { ...p, milestones: [...p.milestones, { name: '', weight: 1, proofRequired: true, approvals: [] }] })}>Milestone</button>}
        </div>
      ))}
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {can && <div className="irm-actions" style={{ justifyContent: 'flex-start' }}>
        <button className="btn btn-outline btn-sm" onClick={() => setX({ ...x, phases: [...x.phases, { name: '', milestones: [] }] })}>Phase</button>
        <button className="btn btn-primary btn-sm" disabled={busy} onClick={save}>Save template</button>
      </div>}
    </section>
  );
}

/** IRM settings › Templates: the starting pipelines offered on "Set up project" (4 built in, plus any saved from projects). */
function Templates({ permissions }: { permissions: string[] }) {
  const can = permissions.includes('irm.settings');
  const [list, setList] = useState<Summary[]>([]);
  const [open, setOpen] = useState<Full | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const load = useCallback(() => { api<Summary[]>('/irm/admin/templates').then(setList).catch((e) => setErr(errText(e))); }, []);
  useEffect(load, [load]);
  async function edit(id: string) { setMsg(''); try { setOpen(await api<Full>(`/irm/admin/templates/${id}`)); } catch (e) { setErr(errText(e)); } }
  // Opened from IRM settings with ?edit=<template id>: go straight to that template.
  useEffect(() => { const id = new URLSearchParams(window.location.search).get('edit'); if (id && /^[0-9a-f-]{36}$/i.test(id)) void edit(id); }, []);
  return (
    <>
      <IrmTabs permissions={permissions} />
      <BackLink fallback="/admin/irm/settings">IRM settings</BackLink>
      <div className="prm-head">
        <div><span className="eyebrow">IRM settings</span><h1 className="h1">Project templates</h1>
          <p className="body-sm">{can ? 'Phases and milestones a new project starts from. Changing a template does not change projects already set up.' : 'Only Admin can change templates.'}</p></div>
        {can && <button className="btn btn-primary btn-sm prm-export" onClick={() => setOpen({ name: '', kind: 'CUSTOM', active: true, phases: [{ name: '', milestones: [] }] })}>New template</button>}
      </div>
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {msg && <div className="banner banner-info" role="status">{msg}</div>}
      {open ? <Editor key={open.id ?? 'new'} t={open} can={can} onClose={() => setOpen(null)} onSaved={(m) => { setOpen(null); setMsg(m); load(); }} /> : (
        <section className="panel">
          <table className="list">
            <thead><tr><th>Template</th><th>Type</th><th>Phases</th><th>Milestones</th><th /></tr></thead>
            <tbody>
              {list.map((t) => (
                <tr key={t.id}>
                  <td><b>{t.name}</b>{t.fromProject && <><br /><small className="caption">saved from a project</small></>}{!t.active && <><br /><span className="badge badge-neutral">Not offered</span></>}</td>
                  <td>{t.kindLabel}</td><td>{t.phases}</td><td>{t.milestones}</td>
                  <td className="irm-actions"><button className="btn btn-outline btn-sm" onClick={() => edit(t.id)}>{can ? 'Edit' : 'View'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}

export default function Page() {
  return <AdminShell need="irm.view">{(me) => <Templates permissions={me.permissions} />}</AdminShell>;
}
