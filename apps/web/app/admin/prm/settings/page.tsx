'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { AdminShell } from '../../../../components/AdminShell';
import { TableScroll } from '../../../../components/TableScroll';
import { ApiCallError, api } from '../../../../lib/api';
import { rupees } from '../../../../lib/prm';

interface Option { id: string; listKey: string; label: string; sortOrder: number; isActive: boolean }
interface Office { id: string; name: string; address: string; isActive: boolean }
interface Slab { id: string; dealType: 'GPL' | 'GPI'; minValueRupees: number; maxValueRupees: number | null; percent: number; isActive: boolean }
interface Settings { options: Option[]; offices: Office[]; slabs: Slab[]; tdsPercent: number | null }
type Err = { message: string; fields: Record<string, string> } | null;

const LISTS: Array<[string, string, string]> = [
  ['PROJECT_STAGE', 'Project stage', 'Shown as suggestions on the land deal (GPL) form.'],
  ['DEAL_TYPE', 'Deal type', 'For example outright sale, joint venture, share.'],
];
const errOf = (e: unknown): Err => e instanceof ApiCallError
  ? { message: e.message, fields: ((e.details as { fields?: Record<string, string> } | undefined)?.fields) ?? {} }
  : { message: 'Something went wrong.', fields: {} };
const num = (v: string): number | null => (v.trim() === '' ? null : Number(v.replace(/,/g, '')));

/**
 * GP PRM Phase 1 settings (migration 0049). Everyone with PRM access can read them; only Admin (prm.settings) changes them.
 * Nothing is deleted: entries are switched off, so past deals keep their meaning. Slab numbers are never edited.
 */
function PrmSettings({ canEdit }: { canEdit: boolean }) {
  const [s, setS] = useState<Settings | null>(null);
  const [err, setErr] = useState<Err>(null);
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  const [optLabel, setOptLabel] = useState<Record<string, string>>({ PROJECT_STAGE: '', DEAL_TYPE: '' });
  const [office, setOffice] = useState({ name: '', address: '' });
  const [slab, setSlab] = useState({ dealType: 'GPL', min: '', max: '', percent: '' });
  const [tds, setTds] = useState('');

  const load = useCallback(() => {
    api<Settings>('/admin/prm/settings').then((r) => { setS(r); setTds(r.tdsPercent === null ? '' : String(r.tdsPercent)); })
      .catch((e) => setErr(errOf(e)));
  }, []);
  useEffect(load, [load]);

  async function run(path: string, method: string, body: unknown, done: string, reset?: () => void) {
    setBusy(true); setErr(null); setToast('');
    try {
      await api(path, { method, body });
      reset?.(); setToast(done); load();
    } catch (e) {
      setErr(errOf(e));
    } finally {
      setBusy(false);
    }
  }

  const f = err?.fields ?? {};
  if (!s) return err ? <div className="banner banner-error" role="alert">{err.message}</div> : null;
  return (
    <>
      <div><span className="label">GP PRM</span><h1 className="h1">PRM settings</h1></div>
      <p className="body-sm">{canEdit ? 'Lists and rates used by land deals and investments. Switching an entry off hides it from new deals; past deals keep it.' : 'Only an Admin can change these settings.'}</p>
      {toast && <div className="banner banner-info" role="status">{toast}</div>}
      {err && !Object.keys(f).length && <div className="banner banner-error" role="alert">{err.message}</div>}

      <section className="panel" aria-labelledby="tds-title">
        <h2 className="section-title" id="tds-title">TDS on commission</h2>
        <p className="help">Deducted from every commission payout. Use the rate from SGK&apos;s CA. Payouts cannot be recorded until it is set.</p>
        {canEdit ? (
          <form className="form" noValidate style={{ maxWidth: 320 }} onSubmit={(ev: FormEvent) => { ev.preventDefault(); void run('/admin/prm/settings/tds', 'PUT', { tdsPercent: num(tds) }, 'TDS rate saved.'); }}>
            <div className="field"><label className="label" htmlFor="tds">TDS rate (%)</label>
              <input id="tds" className="input" inputMode="decimal" value={tds} onChange={(e) => setTds(e.target.value)} placeholder="Not set" />
              {f.tdsPercent && <span className="error">{f.tdsPercent}</span>}</div>
            <button className="btn btn-primary btn-sm" type="submit" disabled={busy}>Save</button>
          </form>
        ) : <p><b>{s.tdsPercent === null ? 'Not set yet' : `${s.tdsPercent}%`}</b></p>}
      </section>

      {LISTS.map(([key, title, help]) => (
        <section className="panel" key={key} aria-labelledby={`l-${key}`}>
          <h2 className="section-title" id={`l-${key}`}>{title} suggestions</h2>
          <p className="help">{help}</p>
          <ul style={{ display: 'grid', gap: 6, margin: 0, paddingLeft: 18 }}>
            {s.options.filter((o) => o.listKey === key).map((o) => (
              <li key={o.id}>
                <span style={{ color: o.isActive ? undefined : 'var(--text-muted)' }}>{o.label}</span>
                {!o.isActive && <span className="badge badge-neutral" style={{ marginLeft: 8 }}>Off</span>}
                {canEdit && <button type="button" className="link" style={{ marginLeft: 10 }} disabled={busy}
                  onClick={() => void run(`/admin/prm/settings/options/${o.id}`, 'PATCH', { isActive: !o.isActive }, `${o.label} switched ${o.isActive ? 'off' : 'on'}.`)}>
                  {o.isActive ? 'Switch off' : 'Switch on'}</button>}
              </li>
            ))}
            {!s.options.some((o) => o.listKey === key) && <li className="help">None yet.</li>}
          </ul>
          {canEdit && (
            <form className="form" noValidate style={{ display: 'flex', gap: 10, alignItems: 'end', flexWrap: 'wrap' }}
              onSubmit={(ev: FormEvent) => { ev.preventDefault(); void run('/admin/prm/settings/options', 'POST', { listKey: key, label: optLabel[key] }, 'Option added.', () => setOptLabel({ ...optLabel, [key]: '' })); }}>
              <div className="field" style={{ minWidth: 240 }}><label className="label" htmlFor={`n-${key}`}>New option</label>
                <input id={`n-${key}`} className="input" value={optLabel[key]} onChange={(e) => setOptLabel({ ...optLabel, [key]: e.target.value })} /></div>
              <button className="btn btn-outline btn-sm" type="submit" disabled={busy}>Add</button>
            </form>
          )}
        </section>
      ))}
      {f.label && <div className="banner banner-error" role="alert">{f.label}</div>}

      <section className="panel" aria-labelledby="off-title">
        <h2 className="section-title" id="off-title">SGK offices</h2>
        <p className="help">Chosen when booking a partner&apos;s office visit for Advance and Agreement.</p>
        <TableScroll label="Offices">
          <table className="list">
            <thead><tr><th>Name</th><th>Address</th><th>Status</th>{canEdit && <th />}</tr></thead>
            <tbody>
              {s.offices.map((o) => (
                <tr key={o.id}>
                  <td><b>{o.name}</b></td><td>{o.address}</td>
                  <td>{o.isActive ? <span className="badge badge-ok">In use</span> : <span className="badge badge-neutral">Off</span>}</td>
                  {canEdit && <td><button type="button" className="link" disabled={busy}
                    onClick={() => void run(`/admin/prm/settings/offices/${o.id}`, 'PATCH', { isActive: !o.isActive }, `${o.name} switched ${o.isActive ? 'off' : 'on'}.`)}>
                    {o.isActive ? 'Switch off' : 'Switch on'}</button></td>}
                </tr>
              ))}
              {!s.offices.length && <tr><td colSpan={4} className="center" style={{ padding: 16 }}>No offices yet.</td></tr>}
            </tbody>
          </table>
        </TableScroll>
        {canEdit && (
          <form className="form" noValidate onSubmit={(ev: FormEvent) => { ev.preventDefault(); void run('/admin/prm/settings/offices', 'POST', office, 'Office added.', () => setOffice({ name: '', address: '' })); }}>
            <div className="field"><label className="label" htmlFor="o-name">Office name</label>
              <input id="o-name" className="input" value={office.name} onChange={(e) => setOffice({ ...office, name: e.target.value })} />{f.name && <span className="error">{f.name}</span>}</div>
            <div className="field"><label className="label" htmlFor="o-addr">Full address</label>
              <textarea id="o-addr" className="input" rows={2} value={office.address} onChange={(e) => setOffice({ ...office, address: e.target.value })} />{f.address && <span className="error">{f.address}</span>}</div>
            <button className="btn btn-outline btn-sm" type="submit" disabled={busy}>Add office</button>
          </form>
        )}
      </section>

      <section className="panel" aria-labelledby="slab-title">
        <h2 className="section-title" id="slab-title">Commission slabs</h2>
        <p className="help">Land deals (GPL): % of the final agreed land price. Investments (GPI): % of the partner&apos;s investment amount. Bands of one type cannot overlap. To change a slab, switch it off and add a new one.</p>
        {(['GPL', 'GPI'] as const).map((t) => (
          <TableScroll key={t} label={`${t} slabs`}>
            <table className="list">
              <caption style={{ textAlign: 'left', fontWeight: 600, padding: '6px 0' }}>{t === 'GPL' ? 'Land deals (GPL)' : 'Investments (GPI)'}</caption>
              <thead><tr><th>From</th><th>Up to</th><th>Commission</th><th>Status</th>{canEdit && <th />}</tr></thead>
              <tbody>
                {s.slabs.filter((x) => x.dealType === t).map((x) => (
                  <tr key={x.id}>
                    <td>{rupees(x.minValueRupees)}</td><td>{x.maxValueRupees === null ? 'No limit' : rupees(x.maxValueRupees)}</td><td><b>{x.percent}%</b></td>
                    <td>{x.isActive ? <span className="badge badge-ok">In use</span> : <span className="badge badge-neutral">Off</span>}</td>
                    {canEdit && <td><button type="button" className="link" disabled={busy}
                      onClick={() => void run(`/admin/prm/settings/slabs/${x.id}`, 'PATCH', { isActive: !x.isActive }, `Slab switched ${x.isActive ? 'off' : 'on'}.`)}>
                      {x.isActive ? 'Switch off' : 'Switch on'}</button></td>}
                  </tr>
                ))}
                {!s.slabs.some((x) => x.dealType === t) && <tr><td colSpan={5} className="center" style={{ padding: 16 }}>No slabs yet.</td></tr>}
              </tbody>
            </table>
          </TableScroll>
        ))}
        {canEdit && (
          <form className="form" noValidate onSubmit={(ev: FormEvent) => {
            ev.preventDefault();
            void run('/admin/prm/settings/slabs', 'POST', { dealType: slab.dealType, minValueRupees: num(slab.min), maxValueRupees: num(slab.max), percent: num(slab.percent) },
              'Slab added.', () => setSlab({ ...slab, min: '', max: '', percent: '' }));
          }}>
            <div className="field"><label className="label" htmlFor="s-type">Type</label>
              <select id="s-type" className="input" value={slab.dealType} onChange={(e) => setSlab({ ...slab, dealType: e.target.value })}>
                <option value="GPL">Land deal (GPL)</option><option value="GPI">Investment (GPI)</option>
              </select></div>
            <div className="field"><label className="label" htmlFor="s-min">From (₹, whole rupees)</label>
              <input id="s-min" className="input" inputMode="numeric" value={slab.min} onChange={(e) => setSlab({ ...slab, min: e.target.value })} />{f.minValueRupees && <span className="error">{f.minValueRupees}</span>}</div>
            <div className="field"><label className="label" htmlFor="s-max">Up to (₹, empty = no limit)</label>
              <input id="s-max" className="input" inputMode="numeric" value={slab.max} onChange={(e) => setSlab({ ...slab, max: e.target.value })} />{f.maxValueRupees && <span className="error">{f.maxValueRupees}</span>}</div>
            <div className="field"><label className="label" htmlFor="s-pct">Commission (%)</label>
              <input id="s-pct" className="input" inputMode="decimal" value={slab.percent} onChange={(e) => setSlab({ ...slab, percent: e.target.value })} />{f.percent && <span className="error">{f.percent}</span>}</div>
            <button className="btn btn-outline btn-sm" type="submit" disabled={busy}>Add slab</button>
          </form>
        )}
      </section>
    </>
  );
}

export default function Page() {
  return <AdminShell need="prm.view">{(me) => <PrmSettings canEdit={me.permissions.includes('prm.settings')} />}</AdminShell>;
}
