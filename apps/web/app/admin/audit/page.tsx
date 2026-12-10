'use client';
import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../components/AdminShell';
import { api, ApiCallError } from '../../../lib/api';
import { ACTION_LABEL, actionText } from '../../../lib/audit-labels';
import { istToday } from '../../../lib/time';
import { TableScroll } from '../../../components/TableScroll';
import { ExportDialog } from '../../../components/ExportDialog';
import { ExportFormat, exportDocument, exportedAt } from '../../../lib/report-export';

/* eslint-disable @typescript-eslint/no-explicit-any */
interface Row { id: string; occurredAt: string; category: string; action: string; actor: { type: string; name?: string | null; role?: string; gpId?: string | null }; entity: { type: string; id: string | null; referenceId: string | null }; ip: string | null }
interface Detail extends Row { userAgent: string | null; requestId: string | null; before: any; after: any; metadata: any }
const ts = (iso: string, withDate = false) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...(withDate ? { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' } : {}), hour: 'numeric', minute: '2-digit', second: '2-digit' });
const who = (a: Row['actor']) => (a.type === 'STAFF' ? `${a.name ?? 'Staff'} · ${a.role ?? ''}` : a.type === 'GROWTH_PARTNER' ? `${a.name ?? 'Growth Partner'}${a.gpId ? ` · ${a.gpId}` : ''}` : a.type === 'SYSTEM_JOB' ? 'System' : a.type === 'PUBLIC' ? 'Public' : a.type);
const flat = (o: any, prefix = ''): Array<[string, string]> => {
  if (o === null || o === undefined) return [];
  if (typeof o !== 'object') return [[prefix || 'value', String(o)]];
  return Object.entries(o).flatMap(([k, v]) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? flat(v, prefix ? `${prefix}.${k}` : k) : [[prefix ? `${prefix}.${k}` : k, Array.isArray(v) ? JSON.stringify(v) : String(v)] as [string, string]]));
};
const EntityLink = ({ e }: { e: Row['entity'] }) => (e.type === 'booking' && e.id ? <Link className="link" href={`/admin/bookings/${e.id}`}>Booking {e.referenceId ?? ''}</Link>
  : e.type === 'growth_partner' && e.id ? <Link className="link" href={`/admin/partners/${e.id}`}>Growth Partner</Link> : <span>{e.type}</span>);

const CATEGORY: Record<string, string> = { BUSINESS: 'Business', SECURITY: 'Security' };

/** Approved Phase 11 design: Audit log — read-only. Searches and opened records are themselves recorded (P11-9).
 *  Export (PDF / Excel / Word) added from the Dec 2026 bug sheet: every record matching the last search, recorded too. */
function Audit({ me }: { me: string }) {
  const [f, setF] = useState({ from: istToday(), to: istToday(), category: '', action: '', entityType: '', entity: '', actor: '' });
  const [page, setPage] = useState(1);
  const [actions, setActions] = useState<string[]>([]);
  const [res, setRes] = useState<{ items: Row[]; total: number; pageSize: number } | null>(null);
  const [sel, setSel] = useState<Detail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /** The filters of the list on screen (the last search), which is what Export downloads. */
  const [applied, setApplied] = useState(f);
  const [exporting, setExporting] = useState(false);
  /** `submitted` = an explicit Search or page change (recorded as AUDIT_LOG_SEARCHED); the initial page load is not. */
  async function run(p: number, submitted: boolean) {
    setErr(null);
    const qs = new URLSearchParams({ page: String(p), ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), ...(submitted ? { submitted: 'true' } : {}) });
    try { setRes(await api(`/admin/audit?${qs}`)); setPage(p); setApplied(f); } catch (e) { setErr(e instanceof ApiCallError ? e.message : 'Something went wrong.'); }
  }
  useEffect(() => {
    api<string[]>('/admin/audit/actions').then(setActions).catch(() => undefined);
    run(1, false); // default list on page load — not a submitted search
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = (e: FormEvent) => { e.preventDefault(); run(1, true); }; // searches only on submit — never per keystroke
  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v });
  const changed = JSON.stringify(f) !== JSON.stringify(applied);
  /** The server returns every matching record (max 5,000) and records the export; then the file is built here. */
  async function runExport(format: ExportFormat) {
    const body = { format, ...Object.fromEntries(Object.entries(applied).filter(([, v]) => v)) };
    const out = await api<{ items: Row[]; total: number }>('/admin/audit/export', { method: 'POST', body });
    const filters: Array<[string, string]> = [
      ['Date range', applied.from || applied.to ? `${applied.from || 'start'} to ${applied.to || 'today'} (IST)` : 'All dates'],
      ['Category', CATEGORY[applied.category] ?? 'All'], ['Action', applied.action ? actionText(applied.action) : 'All actions'],
      ['Entity', applied.entityType || 'Any'], ['Booking Reference or entity id', applied.entity || '—'], ['Actor', applied.actor || '—'],
    ];
    await exportDocument({
      title: 'SGK Growth Partner Platform — Audit log',
      meta: [...filters, ['Records', String(out.total)], ['Exported by', me], ['Exported at', `${exportedAt()} IST`],
        ['Confidential', 'SGK internal. Contains names and IP addresses. Do not share outside SGK.']],
      sections: [{ title: 'Audit records', tables: [{
        head: ['Time (IST)', 'Category', 'Action code', 'Action', 'Who', 'Entity', 'Booking Reference / entity id', 'IP'],
        rows: out.items.map((r) => [ts(r.occurredAt, true), CATEGORY[r.category] ?? r.category, r.action, ACTION_LABEL[r.action] ?? '', who(r.actor), r.entity.type,
          r.entity.referenceId ?? r.entity.id ?? '', r.ip ?? '']),
      }] }],
    }, format, `SGK-Audit-log_${applied.from || 'all'}_to_${applied.to || 'today'}`);
  }
  const to = res ? Math.min(res.total, page * res.pageSize) : 0;
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}><div><span className="label">Admin</span><h1 className="h1">Audit log</h1></div><div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span className="badge badge-neutral">Read-only</span><button type="button" className="btn btn-primary btn-sm" disabled={!res || !res.total} onClick={() => setExporting(true)}>Export</button></div></div>
      {exporting && res && (
        <ExportDialog title="Export audit log" onClose={() => setExporting(false)} onExport={runExport}
          note="The file includes staff and partner names and IP addresses. It is for SGK internal use only. Each export is recorded in the Audit log.">
          Downloads <b>all {res.total.toLocaleString('en-IN')} records</b> of the list on screen (not only this page), newest first: time, category, action, who, entity and IP. Up to 5,000 records per file.
          {changed && <span className="error" style={{ display: 'block', marginTop: 6 }}>You changed the filters but did not press Search. The file uses the list on screen.</span>}
        </ExportDialog>
      )}
      <section className="panel">
        <form onSubmit={submit} style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
          <div className="field"><label className="label" htmlFor="af">From</label><input id="af" className="input" type="date" value={f.from} onChange={(e) => set('from', e.target.value)} /></div>
          <div className="field"><label className="label" htmlFor="at">To</label><input id="at" className="input" type="date" value={f.to} onChange={(e) => set('to', e.target.value)} /></div>
          <div className="field"><label className="label" htmlFor="ac">Category</label><select id="ac" className="input" value={f.category} onChange={(e) => set('category', e.target.value)}><option value="">All</option><option value="BUSINESS">Business</option><option value="SECURITY">Security</option></select></div>
          <div className="field" style={{ minWidth: 240 }}><label className="label" htmlFor="aa">Action</label><select id="aa" className="input" value={f.action} onChange={(e) => set('action', e.target.value)}><option value="">All actions</option>{actions.map((a) => <option key={a} value={a}>{actionText(a)}</option>)}</select></div>
          <div className="field"><label className="label" htmlFor="ae">Entity</label><select id="ae" className="input" value={f.entityType} onChange={(e) => set('entityType', e.target.value)}><option value="">Any</option>{['booking', 'growth_partner', 'staff_user', 'system_settings', 'audit_log', 'notification', 'reception_search'].map((x) => <option key={x} value={x}>{x}</option>)}</select></div>
          <div className="field" style={{ flex: 1, minWidth: 200 }}><label className="label" htmlFor="ar">Booking Reference or entity id</label><input id="ar" className="input" value={f.entity} onChange={(e) => set('entity', e.target.value)} /></div>
          <div className="field"><label className="label" htmlFor="aw">Actor</label><input id="aw" className="input" placeholder="Name, GP ID or “system”" value={f.actor} onChange={(e) => set('actor', e.target.value)} /></div>
          <div><button className="btn btn-primary" type="submit">Search</button></div>
        </form>
        <p className="help">Each search you submit (including page changes) and each record you open is itself recorded in the security log.</p>
        {err && <div className="banner banner-error" role="alert">{err}</div>}
      </section>
      <div className="guest-split">
        <section className="panel">
          <TableScroll label="Audit log">
            <table className="list" style={{ minWidth: 860 }}>
              <thead><tr><th>Time (IST)</th><th>Category</th><th>Action</th><th>Who</th><th>Entity</th><th>IP</th><th /></tr></thead>
              <tbody>
                {res?.items.map((r) => (
                  <tr key={r.id} className={sel?.id === r.id ? 'sel' : ''}>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: 13, whiteSpace: 'nowrap' }}>{ts(r.occurredAt, true)}</td>
                    <td><span className={`badge ${r.category === 'SECURITY' ? 'badge-info' : 'badge-neutral'}`}>{r.category === 'SECURITY' ? 'Security' : 'Business'}</span></td>
                    <td><b style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{r.action}</b>{ACTION_LABEL[r.action] && <div className="help">{ACTION_LABEL[r.action]}</div>}</td>
                    <td>{who(r.actor)}</td>
                    <td><EntityLink e={r.entity} /></td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{r.ip ?? '—'}</td>
                    <td><button type="button" className="link" onClick={async () => setSel(await api<Detail>(`/admin/audit/${r.id}`))}>Open</button></td>
                  </tr>
                ))}
                {res && !res.items.length && <tr><td colSpan={7} className="center" style={{ padding: 24 }}>No audit records match.</td></tr>}
              </tbody>
            </table>
          </TableScroll>
          {res && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span className="help">Showing {res.total ? (page - 1) * res.pageSize + 1 : 0}–{to} of {res.total.toLocaleString('en-IN')} · 50 per page · newest first</span>
              <div style={{ display: 'flex', gap: 8 }}><button className="btn btn-outline btn-sm" disabled={page <= 1} onClick={() => run(page - 1, true)}>Previous</button><button className="btn btn-outline btn-sm" disabled={to >= res.total} onClick={() => run(page + 1, true)}>Next</button></div>
            </div>
          )}
        </section>
        <section className="panel summary-top" aria-label="Audit record">
          {!sel ? <p className="help">Open a record to see its details.</p> : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}><h2 className="section-title">Audit record</h2><span className="badge badge-neutral">Read-only</span></div>
              <dl className="kvs">
                <div><dt>Action</dt><dd><span style={{ fontFamily: 'var(--font-mono)' }}>{sel.action}</span>{ACTION_LABEL[sel.action] ? ` — ${ACTION_LABEL[sel.action]}` : ''}</dd></div>
                <div><dt>Category</dt><dd>{sel.category === 'SECURITY' ? 'Security' : 'Business'}</dd></div>
                <div><dt>When</dt><dd>{ts(sel.occurredAt, true)} IST</dd></div>
                <div><dt>Who</dt><dd>{who(sel.actor)}</dd></div>
                <div><dt>Entity</dt><dd><EntityLink e={sel.entity} /></dd></div>
                <div><dt>Request id</dt><dd style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{sel.requestId ?? '—'}</dd></div>
                <div><dt>IP address</dt><dd style={{ fontFamily: 'var(--font-mono)' }}>{sel.ip ?? '—'}</dd></div>
                <div><dt>User agent</dt><dd style={{ fontSize: 13 }}>{sel.userAgent ?? '—'}</dd></div>
              </dl>
              {(sel.before || sel.after) && (() => {
                const b = Object.fromEntries(flat(sel.before)); const a = Object.fromEntries(flat(sel.after));
                const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])];
                return (<><h3 className="section-title" style={{ fontSize: 15 }}>Before → after</h3><table className="kvt"><thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>{keys.map((k) => <tr key={k}><td>{k}</td><td>{b[k] ?? '—'}</td><td>{a[k] ?? '—'}</td></tr>)}</tbody></table></>);
              })()}
              {flat(sel.metadata).length > 0 && (<><h3 className="section-title" style={{ fontSize: 15 }}>Details</h3><table className="kvt"><thead><tr><th>Detail</th><th>Value</th></tr></thead><tbody>{flat(sel.metadata).map(([k, v]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}</tbody></table></>)}
              <p className="help">Audit records can’t be changed or deleted. Sensitive values (tokens, OTPs, search terms) were masked when recorded.</p>
            </>
          )}
        </section>
      </div>
    </>
  );
}

export default function Page() {
  return <AdminShell need="audit.view">{(me) => <Audit me={me.fullName} />}</AdminShell>;
}
