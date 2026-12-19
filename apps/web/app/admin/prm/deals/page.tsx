'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../../components/AdminShell';
import { PrmStaffTabs, ViewOnlyNote } from '../../../../components/PrmTabs';
import { TableScroll } from '../../../../components/TableScroll';
import { ApiCallError, api } from '../../../../lib/api';
import { DealStatus, DealType, inrShort, statusTone } from '../../../../lib/prm';
import { fmtDate } from '../../../../lib/labels';

interface Row {
  id: string; dealCode: string; title: string; dealType: DealType; partnerName: string; partnerGpId: string | null;
  status: DealStatus; statusLabel: string; waitingDays: number | null; value: number | null;
}

/** All deals: every sent land deal and investment, in any status (drafts stay with the partner until sent). */
function AllDeals({ permissions }: { permissions: string[] }) {
  const [items, setItems] = useState<Row[] | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  useEffect(() => {
    api<{ items: Row[] }>('/prm/admin/queue').then((r) => setItems(r.items)).catch((e) => setErr(e instanceof ApiCallError ? e.message : 'Something went wrong.'));
  }, []);
  const statuses = useMemo(() => [...new Map((items ?? []).map((r) => [r.status, r.statusLabel])).entries()], [items]);
  const shown = (items ?? []).filter((r) => (!type || r.dealType === type) && (!status || r.status === status)
    && (!q.trim() || [r.dealCode, r.title, r.partnerName, r.partnerGpId ?? ''].some((v) => v.toLowerCase().includes(q.trim().toLowerCase()))));
  return (
    <>
      <PrmStaffTabs permissions={permissions} />
      <div><span className="eyebrow">GP PRM</span><h1 className="h1">All deals</h1></div>
      <ViewOnlyNote permissions={permissions} />
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      <section className="panel">
        <div className="filters">
          <input className="input" type="search" placeholder="Search by name, project ID or partner" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="input" aria-label="Type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Type: All</option><option value="GPL">Land (GPL)</option><option value="GPI">Investment (GPI)</option>
          </select>
          <select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Status: All</option>{statuses.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        <TableScroll label="All deals">
          <table className="list">
            <thead><tr><th>Project ID</th><th>Name</th><th>Type</th><th>Growth Partner</th><th>Value</th><th>Status</th></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <td><Link className="idchip" href={`/admin/prm/deals/${r.id}`}>{r.dealCode}</Link></td>
                  <td><Link className="link" href={`/admin/prm/deals/${r.id}`}>{r.title}</Link></td>
                  <td><span className={`badge ${r.dealType === 'GPL' ? 'badge-ok' : 'badge-info'}`}>{r.dealType}</span></td>
                  <td>{r.partnerName}{r.partnerGpId ? <span className="help"> · {r.partnerGpId}</span> : null}</td>
                  <td>{r.value === null ? '—' : inrShort(r.value)}</td>
                  <td><span className={`badge ${statusTone(r.status)}`}>{r.statusLabel}</span></td>
                </tr>
              ))}
              {items && shown.length === 0 && <tr><td colSpan={6} className="center" style={{ padding: 24 }}>{items.length ? 'No deals match.' : 'No deals sent yet.'}</td></tr>}
            </tbody>
          </table>
        </TableScroll>
        {items && <p className="help">{shown.length} of {items.length} deals{items.length ? ` · updated ${fmtDate(new Date().toISOString())}` : ''}</p>}
      </section>
    </>
  );
}

export default function Page() {
  return <AdminShell need="prm.view">{(me) => <AllDeals permissions={me.permissions} />}</AdminShell>;
}
