'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../components/AdminShell';
import { api } from '../../../lib/api';
import { KYC_STATUS, PARTNER_STATUS, fmtDate, statusBadge } from '../../../lib/labels';
import { TableScroll } from '../../../components/TableScroll';

interface Row {
  id: string; gpId: string | null; fullName: string; mobile: string; categoryLabel: string; categoryOther: string | null;
  status: string; kycStatus: string; registeredAt: string; kycDocumentCount: number;
}
interface ListResult { items: Row[]; total: number; statusCounts: Record<string, number> }
interface Category { id: number; label: string }

const TABS = ['PENDING_ACTIVATION', 'ACTIVE', 'REJECTED', 'DEACTIVATED'];

/** V0.5 Admin → Growth Partners: tabs by status, category filter, search by name, mobile or GP ID. */
function PartnersList() {
  const [tab, setTab] = useState('PENDING_ACTIVATION');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [cats, setCats] = useState<Category[]>([]);
  const [data, setData] = useState<ListResult | null>(null);

  useEffect(() => {
    api<Category[]>('/categories').then(setCats).catch(() => undefined);
  }, []);
  useEffect(() => {
    const p = new URLSearchParams({ status: tab, pageSize: '100' });
    if (q.trim()) p.set('q', q.trim());
    if (cat) p.set('categoryId', cat);
    const t = setTimeout(() => api<ListResult>(`/admin/growth-partners?${p}`).then(setData).catch(() => undefined), 200);
    return () => clearTimeout(t);
  }, [tab, q, cat]);

  return (
    <>
      <h1 className="h1">Growth Partners</h1>
      <div className="panel">
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
              {PARTNER_STATUS[t]} ({data?.statusCounts[t] ?? 0})
            </button>
          ))}
        </div>
        <div className="filters">
          <input className="input" placeholder="Search name, mobile or GP ID" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
          <select className="input" value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Category">
            <option value="">All categories</option>
            {cats.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </div>
        <TableScroll label="Growth Partners">
          <table className="list">
            <thead>
              <tr><th>Name</th><th>Mobile</th><th>Category</th><th>GP ID</th><th>KYC</th><th>Registered</th><th>Status</th><th /></tr>
            </thead>
            <tbody>
              {data?.items.map((p) => (
                <tr key={p.id}>
                  <td><b>{p.fullName}</b></td>
                  <td>+91 {p.mobile.replace(/^\+91/, '')}</td>
                  <td>{p.categoryOther ? `Others · ${p.categoryOther}` : p.categoryLabel}</td>
                  <td>{p.gpId ?? '—'}</td>
                  <td>{KYC_STATUS[p.kycStatus]} · {p.kycDocumentCount}</td>
                  <td>{fmtDate(p.registeredAt)}</td>
                  <td><span className={statusBadge(p.status)}>{PARTNER_STATUS[p.status]}</span></td>
                  <td><Link className="btn btn-outline btn-sm" href={`/admin/partners/${p.id}`}>{p.status === 'PENDING_ACTIVATION' ? 'Review' : 'View'}</Link></td>
                </tr>
              ))}
              {data && data.items.length === 0 && (
                <tr><td colSpan={8} className="center" style={{ padding: 32 }}>No Growth Partners match.</td></tr>
              )}
            </tbody>
          </table>
        </TableScroll>
      </div>
    </>
  );
}

export default function Page() {
  return <AdminShell need="partner.view">{() => <PartnersList />}</AdminShell>;
}
