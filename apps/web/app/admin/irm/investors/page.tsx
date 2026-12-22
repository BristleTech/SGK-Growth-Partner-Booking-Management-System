'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../../components/AdminShell';
import { IrmTabs, IrmViewOnly, errText } from '../../../../components/IrmStaff';
import { TableScroll } from '../../../../components/TableScroll';
import { api } from '../../../../lib/api';
import { inr } from '../../../../lib/irm';

interface Row {
  id: string; fullName: string; mobile: string; email: string; panMasked: string; status: string; bankStatus: string;
  welcomeSentAt: string | null; lastSeenAt: string | null; createdAt: string; holdings: number; committed: number; paid: number; returnsSettled: number;
  attention: number; projects: string[];
}
const BANK: Record<string, [string, string]> = { VERIFIED: ['Verified', 'badge-ok'], PENDING: ['To check', 'badge-pending'], REJECTED: ['Rejected', 'badge-bad'], NONE: ['Not added', 'badge-neutral'] };

/** A07 Investors: one row per investor (one per PAN), across all their investments. */
function Investors({ permissions }: { permissions: string[] }) {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [items, setItems] = useState<Row[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    const t = setTimeout(() => {
      const p = new URLSearchParams({ ...(q.trim() ? { q: q.trim() } : {}), ...(status ? { status } : {}) });
      api<{ items: Row[] }>(`/irm/admin/investors?${p}`).then((r) => { setItems(r.items); setErr(''); }).catch((e) => setErr(errText(e)));
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [q, status]);
  return (
    <>
      <IrmTabs permissions={permissions} />
      <div className="prm-head">
        <div>
          <span className="eyebrow">Investor RM</span>
          <h1 className="h1">Investors</h1>
          <p className="body-sm">Accounts open by themselves when an investment&apos;s first payment is recorded. One account per PAN, across every investment.</p>
        </div>
      </div>
      <IrmViewOnly permissions={permissions} />
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      <section className="panel">
        <div className="filters">
          <input className="input" type="search" placeholder="Search by name, mobile or email" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Status: All</option><option value="ACTIVE">Status: Active</option><option value="DEACTIVATED">Status: Deactivated</option>
          </select>
        </div>
        <TableScroll label="Investors">
          <table className="list">
            <thead><tr><th>Investor</th><th>Projects</th><th>Committed</th><th>Paid</th><th>Returns paid</th><th>Bank</th><th>Status</th><th>Last sign-in</th></tr></thead>
            <tbody>
              {(items ?? []).map((r) => (
                <tr key={r.id}>
                  <td><Link className="link" href={`/admin/irm/investors/${r.id}`}>{r.fullName}</Link><br /><small className="caption">{r.mobile} · PAN {r.panMasked}</small></td>
                  <td>{r.projects.join(', ') || '—'}{r.attention > 0 && <><br /><span className="badge badge-bad">{r.attention} overdue</span></>}</td>
                  <td>{inr(r.committed)}</td>
                  <td>{inr(r.paid)}</td>
                  <td>{inr(r.returnsSettled)}</td>
                  <td><span className={`badge ${BANK[r.bankStatus]?.[1] ?? 'badge-neutral'}`}>{BANK[r.bankStatus]?.[0] ?? r.bankStatus}</span></td>
                  <td><span className={`badge ${r.status === 'ACTIVE' ? 'badge-ok' : 'badge-neutral'}`}>{r.status === 'ACTIVE' ? 'Active' : 'Deactivated'}</span></td>
                  <td>{r.lastSeenAt ? new Date(r.lastSeenAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' }) : r.welcomeSentAt ? 'Never' : 'Welcome not sent'}</td>
                </tr>
              ))}
              {items && items.length === 0 && <tr><td colSpan={8} className="center" style={{ padding: 24 }}>No investors yet.</td></tr>}
            </tbody>
          </table>
        </TableScroll>
      </section>
    </>
  );
}

export default function Page() {
  return <AdminShell need="irm.view">{(me) => <Investors permissions={me.permissions} />}</AdminShell>;
}
