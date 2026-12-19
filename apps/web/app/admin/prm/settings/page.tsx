'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { AdminShell } from '../../../../components/AdminShell';
import { PrmStaffTabs } from '../../../../components/PrmTabs';
import { ApiCallError, api } from '../../../../lib/api';
import { DealType, Slab, inr } from '../../../../lib/prm';

interface Suggestion { id: string; listKey: 'PROJECT_STAGE' | 'DEAL_TYPE'; label: string; isActive: boolean }
interface Office { id: string; name: string; address: string; contactPhone: string | null; mapUrl: string | null; isActive: boolean }
interface Settings { suggestions: Suggestion[]; offices: Office[]; slabs: Slab[]; tdsPercent: number; landDocMaxBytes: number; landDocMaxFiles: number; goAheadReminderDays: number[]; goAheadWithdrawDay: number }
type Err = { message: string; fields: Record<string, string> } | null;

function errorOf(e: unknown): NonNullable<Err> {
  if (e instanceof ApiCallError) return { message: e.message, fields: ((e.details as { fields?: Record<string, string> } | undefined)?.fields) ?? {} };
  return { message: 'Something went wrong.', fields: {} };
}

const LISTS: Array<['PROJECT_STAGE' | 'DEAL_TYPE', string, string]> = [
  ['PROJECT_STAGE', 'Project stage', 'For example: Raw land, Converted, Approved layout'],
  ['DEAL_TYPE', 'Deal type', 'For example: Outright sale, Joint development'],
];

function SuggestionList({ listKey, title, hint, items, reload, toast }: { listKey: 'PROJECT_STAGE' | 'DEAL_TYPE'; title: string; hint: string; items: Suggestion[]; reload: () => void; toast: (t: string) => void }) {
  const [label, setLabel] = useState('');
  const [err, setErr] = useState<Err>(null);
  const [busy, setBusy] = useState(false);
  async function add(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true); setErr(null);
    try {
      await api('/prm/settings/suggestions', { method: 'POST', body: { listKey, label } });
      setLabel(''); toast(`"${label.trim()}" added to ${title}.`); reload();
    } catch (e) { setErr(errorOf(e)); } finally { setBusy(false); }
  }
  async function toggle(s: Suggestion) {
    try {
      await api(`/prm/settings/suggestions/${s.id}`, { method: 'PATCH', body: { isActive: !s.isActive } });
      toast(`"${s.label}" ${s.isActive ? 'hidden from' : 'shown in'} the form.`); reload();
    } catch (e) { setErr(errorOf(e)); }
  }
  return (
    <div className="prm-list">
      <h3 className="label">{title}</h3>
      {items.length === 0 && <p className="help">No suggestions yet. Partners can still type their own.</p>}
      <ul className="prm-sugg">
        {items.map((s) => (
          <li key={s.id} className={s.isActive ? '' : 'off'}>
            <span>{s.label}</span>
            <button type="button" className="link" onClick={() => void toggle(s)}>{s.isActive ? 'Hide' : 'Show'}</button>
          </li>
        ))}
      </ul>
      <form className="prm-inline" onSubmit={add} noValidate>
        <input className="input" placeholder={hint} aria-label={`New ${title.toLowerCase()}`} value={label} onChange={(e) => setLabel(e.target.value)} />
        <button className="btn btn-outline" type="submit" disabled={busy || !label.trim()}>Add</button>
      </form>
      {err && <span className="error">{err.fields.label ?? err.message}</span>}
    </div>
  );
}

const blankOffice = { name: '', address: '', contactPhone: '', mapUrl: '' };

function Offices({ items, reload, toast }: { items: Office[]; reload: () => void; toast: (t: string) => void }) {
  const [form, setForm] = useState(blankOffice);
  const [editId, setEditId] = useState<string | null>(null);
  const [err, setErr] = useState<Err>(null);
  const [busy, setBusy] = useState(false);
  async function save(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true); setErr(null);
    try {
      if (editId) await api(`/prm/settings/offices/${editId}`, { method: 'PATCH', body: form });
      else await api('/prm/settings/offices', { method: 'POST', body: form });
      toast(`${form.name.trim()} saved.`); setForm(blankOffice); setEditId(null); reload();
    } catch (e) { setErr(errorOf(e)); } finally { setBusy(false); }
  }
  async function toggle(o: Office) {
    try {
      await api(`/prm/settings/offices/${o.id}`, { method: 'PATCH', body: { isActive: !o.isActive } });
      toast(`${o.name} is now ${o.isActive ? 'hidden' : 'in use'}.`); reload();
    } catch (e) { setErr(errorOf(e)); }
  }
  const f = err?.fields ?? {};
  return (
    <section className="panel">
      <h2 className="section-title">SGK office addresses</h2>
      <p className="body-sm">Staff pick one of these when they book a partner&apos;s office visit; the partner sees the address as a banner on their project. For a Sub-Registrar office, staff only type its name when booking, so it is not listed here.</p>
      {items.length === 0 && <p className="help">No offices yet.</p>}
      <ul className="prm-sugg">
        {items.map((o) => (
          <li key={o.id} className={o.isActive ? '' : 'off'}>
            <span><b>{o.name}</b><br /><span className="help">{o.address}{o.contactPhone ? ` · ${o.contactPhone}` : ''}</span></span>
            <span className="row-actions">
              <button type="button" className="link" onClick={() => { setErr(null); setEditId(o.id); setForm({ name: o.name, address: o.address, contactPhone: o.contactPhone ?? '', mapUrl: o.mapUrl ?? '' }); }}>Edit</button>
              <button type="button" className="link" onClick={() => void toggle(o)}>{o.isActive ? 'Hide' : 'Use again'}</button>
            </span>
          </li>
        ))}
      </ul>
      <form className="form" onSubmit={save} noValidate>
        <h3 className="label">{editId ? 'Edit office' : 'Add an office'}</h3>
        {err && !Object.keys(f).length && <div className="banner banner-error" role="alert">{err.message}</div>}
        <div className="field"><label className="label" htmlFor="o-name">Office name</label>
          <input id="o-name" className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="SGK Head Office" />{f.name && <span className="error">{f.name}</span>}</div>
        <div className="field"><label className="label" htmlFor="o-addr">Full address</label>
          <textarea id="o-addr" className="input" rows={2} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />{f.address && <span className="error">{f.address}</span>}</div>
        <div className="grid2">
          <div className="field"><label className="label" htmlFor="o-phone">Office phone (optional)</label>
            <input id="o-phone" className="input" value={form.contactPhone} onChange={(e) => setForm({ ...form, contactPhone: e.target.value })} />{f.contactPhone && <span className="error">{f.contactPhone}</span>}</div>
          <div className="field"><label className="label" htmlFor="o-map">Map link (optional)</label>
            <input id="o-map" className="input" value={form.mapUrl} onChange={(e) => setForm({ ...form, mapUrl: e.target.value })} placeholder="https://maps.google.com/..." />{f.mapUrl && <span className="error">{f.mapUrl}</span>}</div>
        </div>
        <div className="row-actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>{editId ? 'Save office' : 'Add office'}</button>
          {editId && <button className="btn btn-outline" type="button" onClick={() => { setEditId(null); setForm(blankOffice); setErr(null); }}>Cancel</button>}
        </div>
      </form>
    </section>
  );
}

interface SlabRow { dealType: DealType; minAmount: string; maxAmount: string; ratePercent: string }
const toRows = (s: Slab[]): SlabRow[] => s.map((x) => ({ dealType: x.dealType, minAmount: String(x.minAmount), maxAmount: x.maxAmount === null ? '' : String(x.maxAmount), ratePercent: String(x.ratePercent) }));
const digits = (v: string) => v.replace(/[^0-9.]/g, '');

function Commission({ slabs, tds, reload, toast }: { slabs: Slab[]; tds: number; reload: () => void; toast: (t: string) => void }) {
  const [rows, setRows] = useState<SlabRow[]>(toRows(slabs));
  const [tdsText, setTds] = useState(String(tds));
  const [err, setErr] = useState<Err>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setRows(toRows(slabs)); setTds(String(tds)); }, [slabs, tds]);

  const set = (i: number, k: keyof SlabRow, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  async function save() {
    setBusy(true); setErr(null);
    try {
      await api('/prm/settings/commission', { method: 'PUT', body: {
        tdsPercent: Number(tdsText),
        slabs: rows.map((r) => ({ dealType: r.dealType, minAmount: Number(r.minAmount || 0), maxAmount: r.maxAmount === '' ? null : Number(r.maxAmount), ratePercent: Number(r.ratePercent) })),
      } });
      toast('Commission slabs and TDS saved. Deals already closed keep the commission they got.'); reload();
    } catch (e) { setErr(errorOf(e)); } finally { setBusy(false); }
  }
  const f = err?.fields ?? {};
  return (
    <section className="panel">
      <h2 className="section-title">Commission slabs and TDS</h2>
      <p className="body-sm">GPL commission is on the final agreed land price; GPI commission is on the partner&apos;s investment amount. Each type starts at ₹0, slabs follow on without gaps, and the last one has no upper limit. Partners see these rates on their Projects page.</p>
      {(['GPL', 'GPI'] as const).map((t) => (
        <div key={t} className="prm-slabs">
          <h3 className="label">{t === 'GPL' ? 'Land deals (GPL)' : 'Investments (GPI)'}</h3>
          {rows.map((r, i) => r.dealType !== t ? null : (
            <div className="prm-slab" key={i}>
              <label>From ₹<input className="input" inputMode="numeric" value={r.minAmount} onChange={(e) => set(i, 'minAmount', digits(e.target.value))} aria-label={`${t} slab from`} /></label>
              <label>Up to ₹<input className="input" inputMode="numeric" value={r.maxAmount} placeholder="no limit" onChange={(e) => set(i, 'maxAmount', digits(e.target.value))} aria-label={`${t} slab up to`} /></label>
              <label>Rate %<input className="input" inputMode="decimal" value={r.ratePercent} onChange={(e) => set(i, 'ratePercent', digits(e.target.value))} aria-label={`${t} slab rate`} /></label>
              <span className="help">{r.maxAmount ? `${inr(Number(r.minAmount || 0))} – ${inr(Number(r.maxAmount))}` : `Above ${inr(Number(r.minAmount || 0))}`}</span>
              <button type="button" className="link" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove this slab">Remove</button>
              {f[`slabs.${i}`] && <span className="error">{f[`slabs.${i}`]}</span>}
            </div>
          ))}
          <button type="button" className="link" onClick={() => setRows([...rows, { dealType: t, minAmount: '', maxAmount: '', ratePercent: '' }])}>+ Add a {t} slab</button>
          {f[`slabs${t}`] && <span className="error">{f[`slabs${t}`]}</span>}
        </div>
      ))}
      <div className="field" style={{ maxWidth: 240 }}><label className="label" htmlFor="tds">TDS on commission (%)</label>
        <input id="tds" className="input" inputMode="decimal" value={tdsText} onChange={(e) => setTds(digits(e.target.value))} />
        <span className="help">Rate from SGK&apos;s CA. Accounts records gross, TDS and net on every payout.</span>{f.tdsPercent && <span className="error">{f.tdsPercent}</span>}</div>
      {err && !Object.keys(f).length && <div className="banner banner-error" role="alert">{err.message}</div>}
      <button className="btn btn-primary" onClick={() => void save()} disabled={busy}>Save commission settings</button>
    </section>
  );
}

function PrmSettings({ permissions }: { permissions: string[] }) {
  const [s, setS] = useState<Settings | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [toast, setToast] = useState('');
  const load = useCallback(() => {
    api<Settings>('/prm/settings').then((r) => { setS(r); setLoadErr(''); }).catch((e) => setLoadErr(errorOf(e).message));
  }, []);
  useEffect(load, [load]);
  return (
    <>
      <PrmStaffTabs permissions={permissions} />
      <div><span className="eyebrow">GP PRM</span><h1 className="h1">PRM settings</h1>
        <p className="body-sm">Lists for the land-deal form, office addresses, commission slabs and TDS. Only Admin can change these; every change is in the audit log.</p></div>
      {toast && <div className="banner banner-info" role="status">{toast}</div>}
      {loadErr && <div className="banner banner-error" role="alert">{loadErr}</div>}
      {s && (
        <>
          <section className="panel">
            <h2 className="section-title">Suggestion lists for the land-deal form</h2>
            <p className="body-sm">Partners pick from these when they add a land deal, or type their own.</p>
            <div className="prm-two">
              {LISTS.map(([k, t, h]) => <SuggestionList key={k} listKey={k} title={t} hint={h} items={s.suggestions.filter((x) => x.listKey === k)} reload={load} toast={setToast} />)}
            </div>
          </section>
          <Offices items={s.offices} reload={load} toast={setToast} />
          <Commission slabs={s.slabs} tds={s.tdsPercent} reload={load} toast={setToast} />
          <section className="panel">
            <h2 className="section-title">Fixed rules</h2>
            <dl className="kvs">
              <dt>Land documents</dt><dd>Up to {s.landDocMaxFiles} files, {Math.round(s.landDocMaxBytes / 1048576)} MB each (PDF, JPG, PNG, DOC, DOCX)</dd>
              <dt>Go-ahead reminders</dt><dd>After {s.goAheadReminderDays.join(' and ')} days; withdraw option at {s.goAheadWithdrawDay} days</dd>
              <dt>Partner sign-in</dt><dd>7 days, then the partner signs in again</dd>
            </dl>
          </section>
        </>
      )}
    </>
  );
}

export default function Page() {
  return <AdminShell need="prm.settings">{(me) => <PrmSettings permissions={me.permissions} />}</AdminShell>;
}
