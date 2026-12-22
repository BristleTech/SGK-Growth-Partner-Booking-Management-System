'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { GpShell } from '../../../components/GpShell';
import { PrmPartnerTabs } from '../../../components/PrmTabs';
import { ApiCallError, api } from '../../../lib/api';
import { DealStatus, DealType, PARTNER_STATUS_LABEL, PartnerGroup, inrShort, statusTone } from '../../../lib/prm';
import { fmtDate } from '../../../lib/labels';

/** Tabs on the project dashboard (bug sheet 18 Dec 2026): Active · Completed · Rejected. Withdrawn projects sit under Rejected. */
type Tab = 'ACTIVE' | 'COMPLETED' | 'REJECTED';
const TAB_OF = (g: PartnerGroup): Tab => (g === 'CLOSED' ? 'COMPLETED' : g === 'NOT_APPROVED' || g === 'WITHDRAWN' ? 'REJECTED' : 'ACTIVE');
const TABS: Array<[Tab, string]> = [['ACTIVE', 'Active'], ['COMPLETED', 'Completed'], ['REJECTED', 'Rejected']];

interface Deal { id: string; dealCode: string | null; title: string; dealType: DealType; status: DealStatus; group: PartnerGroup; value: number | null; updatedAt: string }

function MyProjects() {
  const [items, setItems] = useState<Deal[] | null>(null);
  const [err, setErr] = useState('');
  const [type, setType] = useState<'ALL' | DealType>('ALL');
  const [q, setQ] = useState('');
  const [group, setGroup] = useState<string>('');
  const [tab, setTab] = useState<Tab>('ACTIVE');

  useEffect(() => {
    const g = new URLSearchParams(window.location.search).get('group') ?? '';
    setGroup(g);
    if (g) setTab(TAB_OF(g as PartnerGroup));
    api<{ items: Deal[] }>('/prm/deals').then((r) => setItems(r.items)).catch((e) => setErr(e instanceof ApiCallError ? e.message : 'Something went wrong.'));
  }, []);

  const shown = useMemo(() => (items ?? []).filter((d) =>
    (type === 'ALL' || d.dealType === type) && TAB_OF(d.group) === tab && (!group || d.group === group)
    && (!q.trim() || `${d.dealCode ?? ''} ${d.title}`.toLowerCase().includes(q.trim().toLowerCase()))), [items, type, group, q, tab]);
  const inTab = (items ?? []).filter((d) => TAB_OF(d.group) === tab);
  const count = (t: DealType) => inTab.filter((d) => d.dealType === t).length;

  return (
    <>
      <PrmPartnerTabs />
      <h1 className="sr-only">Project dashboard</h1>
      <div className="prm-head-actions">
        <Link className="btn btn-primary btn-sm" href="/projects/new">Add project</Link>
      </div>
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      <div className="tabs" role="tablist" aria-label="Project status">
        {TABS.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => { setTab(k); setGroup(''); }}>
            {l} ({(items ?? []).filter((d) => TAB_OF(d.group) === k).length})
          </button>
        ))}
      </div>
      <input className="input" type="search" placeholder="Search by name or project ID" aria-label="Search by name or project ID" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="chips" role="group" aria-label="Type">
        <button className={`chip ${type === 'ALL' ? 'on' : ''}`} onClick={() => setType('ALL')}>All {inTab.length}</button>
        <button className={`chip ${type === 'GPL' ? 'on' : ''}`} onClick={() => setType('GPL')}>Land (GPL) {count('GPL')}</button>
        <button className={`chip ${type === 'GPI' ? 'on' : ''}`} onClick={() => setType('GPI')}>Investments (GPI) {count('GPI')}</button>
        {group && <button className="chip on" onClick={() => setGroup('')} aria-label="Clear the status filter">Status filter ✕</button>}
      </div>
      {items && shown.length === 0 && (
        <section className="panel center-stack">
          <p className="body-sm">{items.length === 0 ? 'You have not added a project yet.' : inTab.length === 0 ? `No ${TABS.find(([k]) => k === tab)?.[1].toLowerCase()} projects.` : 'No projects match.'}</p>
          {items.length === 0 && <Link className="btn btn-primary" href="/projects/new">Add your first project</Link>}
        </section>
      )}
      <div className="prm-cards">
        {shown.map((d) => (
          <Link key={d.id} className="panel prm-card prm-card-link" href={d.status === 'DRAFT' ? `/projects/gpl/${d.id}` : `/projects/deal/${d.id}`}>
            <div className="prm-card-top"><span className="idchip">{d.dealCode ?? `${d.dealType} draft`}</span><span className={`badge ${statusTone(d.status)}`}>{PARTNER_STATUS_LABEL[d.status]}</span></div>
            <b>{d.title}</b>
            <span className="help">
              {d.value ? `${inrShort(d.value)} · ` : ''}{d.status === 'DRAFT' ? `Draft · saved ${fmtDate(d.updatedAt)} · Continue` : `Updated ${fmtDate(d.updatedAt)}`}
            </span>
          </Link>
        ))}
      </div>
    </>
  );
}

export default function Page() {
  return <GpShell>{() => <MyProjects />}</GpShell>;
}
