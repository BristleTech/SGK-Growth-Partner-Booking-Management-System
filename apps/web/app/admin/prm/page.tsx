'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../components/AdminShell';
import { TableScroll } from '../../../components/TableScroll';
import { ApiCallError, api } from '../../../lib/api';
import { fmtDate } from '../../../lib/labels';
import { DEAL_TYPE_LABEL, PRM_STATUS, PrmDeal, prmBadge } from '../../../lib/prm';

/** GP PRM Phase 1: every submitted deal (oldest status change first). The review queue and deal page come in Phase 2. */
function Deals({ canSettings }: { canSettings: boolean }) {
  const [items, setItems] = useState<PrmDeal[] | null>(null);
  const [type, setType] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ items: PrmDeal[] }>(`/admin/prm/deals${type ? `?type=${type}` : ''}`).then((r) => { setItems(r.items); setError(''); })
      .catch((e) => setError(e instanceof ApiCallError ? e.message : 'Could not load deals.'));
  }, [type]);
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        <div><span className="label">GP PRM</span><h1 className="h1">Projects</h1></div>
        {canSettings && <Link className="btn btn-outline btn-sm" href="/admin/prm/settings">PRM settings</Link>}
      </div>
      <p className="body-sm">Land deals (GPL) and investments (GPI) that Growth Partners have submitted. Partners can start submitting land deals in the next release.</p>
      {error && <div className="banner banner-error" role="alert">{error}</div>}
      <section className="panel">
        <div className="field" style={{ maxWidth: 260 }}>
          <label className="label" htmlFor="type">Type</label>
          <select id="type" className="input" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All</option><option value="GPL">Land deals (GPL)</option><option value="GPI">Investments (GPI)</option>
          </select>
        </div>
        <TableScroll label="Deals">
          <table className="list">
            <thead><tr><th>Project ID</th><th>Name</th><th>Type</th><th>Growth Partner</th><th>Status</th><th>Since</th></tr></thead>
            <tbody>
              {(items ?? []).map((d) => (
                <tr key={d.id}>
                  <td style={{ fontFamily: 'var(--font-mono)' }}>{d.code}</td>
                  <td><b>{d.name ?? '—'}</b></td>
                  <td>{DEAL_TYPE_LABEL[d.dealType]}</td>
                  <td>{d.partnerName}</td>
                  <td><span className={prmBadge(d.status)}>{PRM_STATUS[d.status] ?? d.status}</span></td>
                  <td>{fmtDate(d.statusChangedAt)}</td>
                </tr>
              ))}
              {items && !items.length && <tr><td colSpan={6} className="center" style={{ padding: 24 }}>No deals yet.</td></tr>}
            </tbody>
          </table>
        </TableScroll>
      </section>
    </>
  );
}

export default function Page() {
  return <AdminShell need="prm.view">{(me) => <Deals canSettings={me.permissions.includes('prm.view')} />}</AdminShell>;
}
