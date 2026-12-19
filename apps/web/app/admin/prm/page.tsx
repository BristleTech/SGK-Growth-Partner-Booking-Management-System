'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../components/AdminShell';
import { PrmStaffTabs, ViewOnlyNote } from '../../../components/PrmTabs';
import { TableScroll } from '../../../components/TableScroll';
import { ApiCallError, api } from '../../../lib/api';
import { DealStatus, DealType, inrShort, statusTone } from '../../../lib/prm';
import { exportDocument, exportedAt } from '../../../lib/report-export';

interface Row {
  id: string; dealCode: string; title: string; dealType: DealType; partnerName: string; partnerGpId: string | null;
  status: DealStatus; statusLabel: string; waitingDays: number | null; value: number | null;
}
interface Queue {
  tiles: { newThisWeek: number; waitingOverWeek: number; pipelineValue: number | null; commissionDue: number | null };
  chips: Record<string, number>;
  items: Row[];
}

const CHIPS: Array<[string, string]> = [
  ['WAITING_ON_ME', 'Waiting on me'], ['SUBMITTED', 'Submitted'], ['IN_REVIEW', 'In review'], ['FINAL_APPROVAL', 'Final approval'],
  ['PHYSICAL_STAGES', 'Physical stages'], ['TO_CLOSE', 'To close'], ['CLOSED', 'Closed'], ['REJECTED', 'Rejected'],
];

/** PRM Review queue: land deals and investments waiting on SGK, oldest first (PRM screen designs, staff). */
function ReviewQueue({ permissions, name }: { permissions: string[]; name: string }) {
  const [chip, setChip] = useState('WAITING_ON_ME');
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  /** Time in the current step: this week (7 days or less) or waiting over a week. */
  const [age, setAge] = useState<'' | 'WEEK' | 'OVER'>('');
  const [partner, setPartner] = useState('');
  const [d, setD] = useState<Queue | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    const t = setTimeout(() => {
      const p = new URLSearchParams({ chip, ...(type ? { type } : {}), ...(q.trim() ? { q: q.trim() } : {}) });
      api<Queue>(`/prm/admin/queue?${p}`).then((r) => { setD(r); setErr(''); }).catch((e) => setErr(e instanceof ApiCallError ? e.message : 'Something went wrong.'));
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [chip, type, q]);

  const partners = [...new Set((d?.items ?? []).map((r) => r.partnerName))].sort((x, y) => x.localeCompare(y));
  const rows = (d?.items ?? []).filter((r) => (!age || (r.waitingDays !== null && (age === 'WEEK' ? r.waitingDays <= 7 : r.waitingDays > 7)))
    && (!partner || r.partnerName === partner));

  /** The rows on screen (same chip, type, time and search), as an Excel sheet. */
  async function exportExcel() {
    if (!d) return;
    const chipName = CHIPS.find(([k]) => k === chip)?.[1] ?? chip;
    await exportDocument({
      title: 'GP PRM review queue',
      meta: [['Showing', chipName], ['Type', type === 'GPL' ? 'Land (GPL)' : type === 'GPI' ? 'Investment (GPI)' : 'All'], ['Time', age === 'WEEK' ? 'This week' : age === 'OVER' ? 'Waiting over a week' : 'All'], ['Partner', partner || 'All'], ...(q.trim() ? [['Search', q.trim()] as [string, string]] : []),
        ['Exported by', name], ['Exported at', `${exportedAt()} IST`]],
      sections: [{ title: 'Deals', tables: [{ head: ['Project ID', 'Name', 'Type', 'Growth Partner', 'GP ID', 'Value (₹)', 'Status', 'Waiting (days)'],
        rows: rows.map((r) => [r.dealCode, r.title, r.dealType, r.partnerName, r.partnerGpId, r.value, r.statusLabel, r.waitingDays]) }] }],
    }, 'EXCEL', `sgk-prm-queue-${chip.toLowerCase()}`);
  }

  return (
    <>
      <PrmStaffTabs permissions={permissions} />
      <div className="prm-head">
        <div>
          <span className="eyebrow">GP PRM</span>
          <h1 className="h1">Review queue</h1>
          <p className="body-sm">Land deals and investments waiting on SGK, oldest first. You see the steps your PRM permissions allow.</p>
        </div>
        <button className="btn btn-outline btn-sm prm-export" disabled={rows.length === 0} onClick={exportExcel}>Export to Excel</button>
      </div>
      <ViewOnlyNote permissions={permissions} />
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {d && (
        <>
          <div className="kpis prm-tiles">
            <div className="kpi"><span>This week</span><b>{d.tiles.newThisWeek}</b></div>
            <div className="kpi"><span>Waiting over a week</span><b style={{ color: d.tiles.waitingOverWeek ? 'var(--brand-accent-ink)' : undefined }}>{d.tiles.waitingOverWeek}</b></div>
            <div className="kpi"><span>Pipeline value</span><b>{d.tiles.pipelineValue === null ? '—' : inrShort(d.tiles.pipelineValue)}</b></div>
            <div className="kpi"><span>Commission due</span><b>{d.tiles.commissionDue === null ? '—' : inrShort(d.tiles.commissionDue)}</b></div>
          </div>
          <div className="chips prm-status-chips" role="group" aria-label="Show">
            {CHIPS.map(([k, l]) => <button key={k} className={`chip ${chip === k ? 'on' : ''}`} aria-pressed={chip === k} onClick={() => setChip(k)}>{l} ({d.chips[k] ?? 0})</button>)}
          </div>
          <section className="panel">
            <div className="filters prm-queue-filters">
              <input className="input" type="search" placeholder="Search by name, project ID or partner" aria-label="Search by name, project ID or partner" value={q} onChange={(e) => setQ(e.target.value)} />
              <select className="input" aria-label="Type" value={type} onChange={(e) => setType(e.target.value)}>
                <option value="">Type: All</option><option value="GPL">Type: GPL</option><option value="GPI">Type: GPI</option>
              </select>
              <select className="input" aria-label="Partner" value={partner} onChange={(e) => setPartner(e.target.value)}>
                <option value="">Partner: All</option>
                {partners.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              <select className="input" aria-label="Waiting" value={age} onChange={(e) => setAge(e.target.value as '' | 'WEEK' | 'OVER')}>
                <option value="">Waiting: Any</option><option value="WEEK">Waiting: This week</option><option value="OVER">Waiting: Over a week</option>
              </select>
            </div>
            <TableScroll label="Deals">
              <table className="list">
                <thead><tr><th>Project ID</th><th>Name</th><th>Type</th><th>Growth Partner</th><th>Value</th><th>Status</th><th>Waiting</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td><Link className="idchip" href={`/admin/prm/deals/${r.id}`}>{r.dealCode}</Link></td>
                      <td><Link className="link" href={`/admin/prm/deals/${r.id}`}>{r.title}</Link></td>
                      <td><span className={`badge ${r.dealType === 'GPL' ? 'badge-ok' : 'badge-info'}`}>{r.dealType}</span></td>
                      <td>{r.partnerName}</td>
                      <td>{r.value === null ? '—' : inrShort(r.value)}</td>
                      <td><span className={`badge ${statusTone(r.status)}`}>{r.statusLabel}</span></td>
                      <td>{r.waitingDays === null ? '–' : `${r.waitingDays} day${r.waitingDays === 1 ? '' : 's'}`}</td>
                    </tr>
                  ))}
                  {rows.length === 0 && <tr><td colSpan={7} className="center" style={{ padding: 24 }}>Nothing here.</td></tr>}
                </tbody>
              </table>
            </TableScroll>
          </section>
        </>
      )}
    </>
  );
}

export default function Page() {
  return <AdminShell need="prm.view">{(me) => <ReviewQueue permissions={me.permissions} name={me.fullName} />}</AdminShell>;
}
