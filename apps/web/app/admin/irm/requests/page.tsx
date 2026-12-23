'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../../components/AdminShell';
import { IrmTabs, IrmViewOnly, errText } from '../../../../components/IrmStaff';
import { TableScroll } from '../../../../components/TableScroll';
import { api } from '../../../../lib/api';
import { StaffRequestRow, istTime, requestBadge } from '../../../../lib/irm';

const STATUS: Array<[string, string]> = [['OPEN_ALL', 'Open'], ['OPEN', 'New'], ['IN_REVIEW', 'In review'], ['ANSWERED', 'Answered'], ['APPROVED', 'Approved'], ['DECLINED', 'Declined'], ['CLOSED', 'Closed'], ['ALL', 'All']];
const KINDS: Array<[string, string]> = [['', 'All'], ['QUESTION', 'Questions'], ['EXIT', 'Exit'], ['TRANSFER', 'Transfer'], ['NOMINEE_CLAIM', 'Nominee claims']];

/** A09 Requests: investor questions, exit and transfer requests, and nominee claims, open ones first. */
function Requests({ permissions }: { permissions: string[] }) {
  const [d, setD] = useState<{ items: StaffRequestRow[]; open: Record<string, number> } | null>(null);
  const [status, setStatus] = useState('OPEN_ALL');
  const [kind, setKind] = useState('');
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    const qs = new URLSearchParams({ status, ...(kind ? { kind } : {}) }).toString();
    api<{ items: StaffRequestRow[]; open: Record<string, number> }>(`/irm/admin/requests?${qs}`).then(setD).catch((e) => setErr(errText(e)));
  }, [status, kind]);
  useEffect(load, [load]);
  const n = (k: string) => d?.open[k] ?? 0;
  return (
    <>
      <IrmTabs permissions={permissions} />
      <div className="prm-head">
        <div>
          <span className="eyebrow">Investor RM</span>
          <h1 className="h1">Requests</h1>
          <p className="body-sm">Questions from investors, early-exit and transfer requests, and nominee claims. Reply in the thread; record the outcome to close.</p>
        </div>
      </div>
      <IrmViewOnly permissions={permissions} />
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {d && (
        <>
          <div className="kpis">
            <div className="kpi"><span>Open questions</span><b>{n('QUESTION')}</b></div>
            <div className="kpi"><span>Exit requests</span><b>{n('EXIT')}</b></div>
            <div className="kpi"><span>Transfer requests</span><b>{n('TRANSFER')}</b></div>
            <div className="kpi"><span>Nominee claims</span><b>{n('NOMINEE_CLAIM')}</b></div>
          </div>
          <section className="panel">
            <div className="filters">
              <select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>{STATUS.map(([k, l]) => <option key={k} value={k}>Status: {l}</option>)}</select>
              <select className="input" aria-label="Type" value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([k, l]) => <option key={k} value={k}>Type: {l}</option>)}</select>
            </div>
            <TableScroll label="Requests">
              <table className="list">
                <thead><tr><th>Opened</th><th>Investor</th><th>Project</th><th>Type</th><th>Summary</th><th>Status</th><th>Last reply</th></tr></thead>
                <tbody>
                  {d.items.map((r) => (
                    <tr key={r.id}>
                      <td><small>{istTime(r.createdAt)}<br />by {r.openedBy}</small></td>
                      <td><Link className="link" href={`/admin/irm/investors/${r.investorId}`}>{r.investorName}</Link></td>
                      <td>{r.projectName ? <>{r.projectName}{r.dealCode ? <><br /><small className="caption">{r.dealCode}</small></> : null}</> : <span className="caption">—</span>}</td>
                      <td>{r.kindLabel}</td>
                      <td><Link className="link" href={`/admin/irm/requests/${r.id}`}><b>{r.subject}</b></Link></td>
                      <td><span className={requestBadge(r.status)}>{r.statusLabel}</span></td>
                      <td><small>{r.messages === 0 ? <span className="badge badge-pending">No reply yet</span> : r.lastFrom === 'INVESTOR' ? <span className="badge badge-pending">Investor waiting</span> : 'SGK'}</small></td>
                    </tr>
                  ))}
                  {d.items.length === 0 && <tr><td colSpan={7} className="center" style={{ padding: 24 }}>No requests here.</td></tr>}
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
  return <AdminShell need="irm.view">{(me) => <Requests permissions={me.permissions} />}</AdminShell>;
}
