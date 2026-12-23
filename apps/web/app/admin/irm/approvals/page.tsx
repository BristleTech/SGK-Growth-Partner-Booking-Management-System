'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../../components/AdminShell';
import { openFile } from '../../../../components/InvestorParts';
import { IrmTabs, IrmViewOnly, errText } from '../../../../components/IrmStaff';
import { ApprovalDialog } from '../../../../components/IrmApprovalDialog';
import { TableScroll } from '../../../../components/TableScroll';
import { api } from '../../../../lib/api';
import { StaffApproval, approvalBadge, day } from '../../../../lib/irm';

interface Data { today: string; counts: { all: number; late: number; expiring: number; approved: number }; approvals: StaffApproval[] }
type Board = { projects: Array<{ projectId: string; name: string }> };
const FILTERS: Array<[string, string]> = [['', 'All'], ['LATE', 'Late'], ['EXPIRING', 'Expiring in 60 days'], ['UNDER_REVIEW', 'Under review'], ['APPLIED', 'Applied'], ['NOT_APPLIED', 'Not applied'], ['APPROVED', 'Approved'], ['REJECTED', 'Rejected']];

/** A04 Approvals: every approval across projects, late and expiring first. */
function Approvals({ permissions }: { permissions: string[] }) {
  const [d, setD] = useState<Data | null>(null);
  const [projects, setProjects] = useState<Board['projects']>([]);
  const [status, setStatus] = useState('');
  const [projectId, setProjectId] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [dialog, setDialog] = useState<{ a?: StaffApproval } | null>(null);
  const canEdit = permissions.includes('irm.update.post');
  const canApprove = permissions.includes('irm.update.publish');
  const canRemove = permissions.includes('irm.project.setup');
  useEffect(() => {
    const p = new URLSearchParams(window.location.search).get('projectId');
    if (p) setProjectId(p);
    api<Board>('/irm/admin/projects').then((b) => setProjects(b.projects)).catch(() => undefined);
  }, []);
  const load = useCallback(() => {
    const qs = new URLSearchParams({ ...(status ? { status } : {}), ...(projectId ? { projectId } : {}) }).toString();
    api<Data>(`/irm/admin/approvals${qs ? `?${qs}` : ''}`).then(setD).catch((e) => setErr(errText(e)));
  }, [status, projectId]);
  useEffect(load, [load]);
  async function remove(a: StaffApproval) {
    if (!confirm(`Remove “${a.name}” from ${a.projectName}?`)) return;
    try { await api(`/irm/admin/approvals/${a.id}`, { method: 'DELETE' }); setMsg('Removed.'); load(); } catch (e) { setErr(errText(e)); }
  }
  return (
    <>
      <IrmTabs permissions={permissions} />
      <div className="prm-head">
        <div>
          <span className="eyebrow">Investor RM</span>
          <h1 className="h1">Approvals</h1>
          <p className="body-sm">Government approvals per project. Milestones that wait for one cannot start until it is Approved.</p>
        </div>
        {canEdit && projects.length > 0 && <button className="btn btn-primary btn-sm prm-export" onClick={() => setDialog({})}>Add approval</button>}
      </div>
      <IrmViewOnly permissions={permissions} />
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {msg && <div className="banner banner-info" role="status">{msg}</div>}
      {d && (
        <>
          <div className="kpis">
            <div className="kpi"><span>Approvals</span><b>{d.counts.all}</b></div>
            <div className="kpi"><span>Approved</span><b>{d.counts.approved}</b></div>
            <div className="kpi"><span>Late</span><b style={{ color: d.counts.late ? 'var(--status-error)' : undefined }}>{d.counts.late}</b><small>past the expected date</small></div>
            <div className="kpi"><span>Expiring</span><b style={{ color: d.counts.expiring ? 'var(--status-warning, #8A5E00)' : undefined }}>{d.counts.expiring}</b><small>within 60 days</small></div>
          </div>
          <section className="panel">
            <div className="filters">
              <select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>{FILTERS.map(([k, l]) => <option key={k} value={k}>Status: {l}</option>)}</select>
              <select className="input" aria-label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">Project: All</option>{projects.map((p) => <option key={p.projectId} value={p.projectId}>{p.name}</option>)}
              </select>
            </div>
            <TableScroll label="Approvals">
              <table className="list">
                <thead><tr><th>Approval</th><th>Project</th><th>Authority</th><th>Status</th><th>Applied</th><th>Expected / approved</th><th>Valid to</th><th>Investors see</th><th /></tr></thead>
                <tbody>
                  {d.approvals.map((a) => (
                    <tr key={a.id}>
                      <td><b>{a.name}</b>{a.number && <><br /><small className="caption">No. {a.number}</small></>}
                        {a.milestones ? <><br /><small className="caption">{a.milestones} milestone{a.milestones === 1 ? '' : 's'} wait</small></> : null}
                        {a.hasLetter && <><br /><button type="button" className="link" onClick={() => openFile(`/irm/admin/approvals/${a.id}/letter`)}>Letter</button></>}</td>
                      <td><Link className="link" href={`/admin/irm/projects/${a.projectId}`}>{a.projectName}</Link></td>
                      <td>{a.authority ?? <span className="caption">—</span>}</td>
                      <td><span className={approvalBadge(a.status)}>{a.statusLabel}</span>
                        {a.late && <><br /><small className="error">Late: expected {day(a.expectedOn, true)}</small></>}</td>
                      <td>{a.appliedOn ? day(a.appliedOn, true) : <span className="caption">—</span>}</td>
                      <td>{a.approvedOn ? <>Approved {day(a.approvedOn, true)}</> : a.expectedOn ? <>Expected {day(a.expectedOn, true)}</> : <span className="caption">—</span>}</td>
                      <td>{a.validUntil ? day(a.validUntil, true) : <span className="caption">—</span>}
                        {a.expiring && <><br /><span className="badge badge-pending">Ends in {a.daysToExpiry} day{a.daysToExpiry === 1 ? '' : 's'}</span></>}</td>
                      <td>{a.investorVisible ? 'Yes' : <span className="caption">No (hidden)</span>}</td>
                      <td className="irm-actions">
                        {canEdit && <button className="btn btn-outline btn-sm" onClick={() => setDialog({ a })}>Update</button>}
                        {canRemove && a.status !== 'APPROVED' && <button className="btn btn-ghost btn-sm" onClick={() => remove(a)}>Remove</button>}
                      </td>
                    </tr>
                  ))}
                  {d.approvals.length === 0 && <tr><td colSpan={9} className="center" style={{ padding: 24 }}>No approvals here.</td></tr>}
                </tbody>
              </table>
            </TableScroll>
          </section>
        </>
      )}
      {dialog && <ApprovalDialog a={dialog.a} projects={projects} projectId={projectId} canApprove={canApprove} onClose={() => setDialog(null)} onDone={() => { setDialog(null); setMsg('Saved.'); load(); }} />}
    </>
  );
}

export default function Page() {
  return <AdminShell need="irm.view">{(me) => <Approvals permissions={me.permissions} />}</AdminShell>;
}
