'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AdminShell } from '../../../components/AdminShell';
import { Field, FormModal, IrmTabs, IrmViewOnly, errFields, errText } from '../../../components/IrmStaff';
import { TableScroll } from '../../../components/TableScroll';
import { api } from '../../../lib/api';
import { day, inr } from '../../../lib/irm';
import { inrShort } from '../../../lib/prm';

interface Row {
  projectId: string; name: string; location: string | null; kind: string; kindLabel: string; status: string;
  progress: number; currentPhase: string | null; currentMilestone: string | null; milestones: number; done: number; delayed: number;
  investors: number; investments: number; collected: number; committed: number; collectionsOverdue: number; returnsOverdue: number;
  waitingUpdates: number; lastUpdateAt: string | null;
}
interface Board {
  totals: { active: number; investors: number; investments: number; collectionsOverdue: number; collectionsOverdueInvestors: number; returnsOverdue: number; returnsOverdueInvestors: number; waitingUpdates: number };
  projects: Row[];
  notSetUp: Array<{ projectId: string; name: string; location: string | null }>;
}
interface Template { id: string; name: string; kind: string; kindLabel: string; active: boolean; phases: number; milestones: number; fromProject: boolean }
const STATUS_LABEL: Record<string, string> = { ACTIVE: 'Active', ON_HOLD: 'On hold', COMPLETED: 'Completed', CANCELLED: 'Cancelled' };

/** "Set up project": a published PRM project, a template, the site radius and whether updates publish without review. */
function SetUp({ board, onClose }: { board: Board; onClose: () => void }) {
  const router = useRouter();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [projectId, setProjectId] = useState(board.notSetUp[0]?.projectId ?? '');
  const [templateId, setTemplateId] = useState('');
  const [radius, setRadius] = useState('');
  const [autoPublish, setAutoPublish] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A10: the default site radius from IRM settings (2 km if it cannot be read).
  useEffect(() => { api<{ siteRadiusM?: number }>('/irm/admin/settings').then((s) => setRadius((r) => r || String(s.siteRadiusM ?? 2000))).catch(() => setRadius((r) => r || '2000')); }, []);
  useEffect(() => { api<Template[]>('/irm/admin/templates').then((t) => { const on = t.filter((x) => x.active); setTemplates(on); setTemplateId(on[0]?.id ?? ''); }).catch((e) => setError(errText(e))); }, []);
  const t = templates.find((x) => x.id === templateId);
  async function submit() {
    setBusy(true); setError(null); setFields({});
    try {
      await api(`/irm/admin/projects/${projectId}/setup`, { method: 'POST', body: { templateId, radius, autoPublish } });
      router.push(`/admin/irm/projects/${projectId}`);
    } catch (e) { const f = errFields(e); setFields(f); if (!Object.keys(f).length) setError(errText(e)); setBusy(false); }
  }
  return (
    <FormModal title="Set up a project for investors" line="Investors of this project then see its phases, milestones and approvals. You can change everything after." error={error} busy={busy} submitLabel="Set up project" noSubmit={board.notSetUp.length === 0} onCancel={onClose} onSubmit={submit}>
      {board.notSetUp.length === 0 ? <p className="body-sm">Every published project is already set up for investors. To add another, first publish it in <Link className="link" href="/admin/prm/investments">GP PRM › Investment projects</Link>.</p> : (
        <>
          <Field id="projectId" label="Project" error={fields.projectId}>
            <select id="projectId" className="input" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              {board.notSetUp.map((p) => <option key={p.projectId} value={p.projectId}>{p.name}{p.location ? ` · ${p.location}` : ''}</option>)}
            </select>
          </Field>
          <Field id="templateId" label="Start from template" error={fields.templateId}>
            <select id="templateId" className="input" value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              {templates.map((x) => <option key={x.id} value={x.id}>{x.name}{x.fromProject ? ' (saved from a project)' : ''}</option>)}
            </select>
            {t && <span className="caption">{t.phases} phases · {t.milestones} milestones{t.kind === 'CUSTOM' && t.phases === 0 ? ' · start empty and add your own' : ''}</span>}
          </Field>
          <Field id="radius" label="Site radius for photos (metres)" error={fields.radius}>
            <input id="radius" className="input" inputMode="numeric" value={radius} onChange={(e) => setRadius(e.target.value)} />
            <span className="caption">Photos and videos are accepted from anywhere. Within this distance of the project pin they are marked “inside site”.</span>
          </Field>
          <label className="check"><input type="checkbox" checked={autoPublish} onChange={(e) => setAutoPublish(e.target.checked)} /> Publish site updates without review (only for a trusted site team)</label>
        </>
      )}
    </FormModal>
  );
}

/** A01 Projects board: every project set up for investors, its progress, delays, money and updates waiting. */
function ProjectsBoard({ permissions }: { permissions: string[] }) {
  const [b, setB] = useState<Board | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('ACTIVE');
  const [setUp, setSetUp] = useState(false);
  const canSetUp = permissions.includes('irm.project.setup');
  const load = useCallback(() => { api<Board>('/irm/admin/projects').then(setB).catch((e) => setErr(errText(e))); }, []);
  useEffect(load, [load]);
  const rows = (b?.projects ?? []).filter((p) => (!status || p.status === status) && (!q || `${p.name} ${p.location ?? ''}`.toLowerCase().includes(q.toLowerCase())));
  return (
    <>
      <IrmTabs permissions={permissions} />
      <div className="prm-head">
        <div>
          <span className="eyebrow">Investor RM</span>
          <h1 className="h1">Projects board</h1>
          <p className="body-sm">Site progress, approvals and money for every project investors can see.</p>
        </div>
        {canSetUp && <button className="btn btn-primary btn-sm prm-export" onClick={() => setSetUp(true)}>Set up project</button>}
      </div>
      <IrmViewOnly permissions={permissions} />
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {b && (
        <>
          <div className="kpis">
            <div className="kpi"><span>Active projects</span><b>{b.totals.active}</b></div>
            <div className="kpi"><span>Investors</span><b>{b.totals.investors}</b><small>{b.totals.investments} investment{b.totals.investments === 1 ? '' : 's'}</small></div>
            <div className="kpi"><span>Collections overdue</span><b style={{ color: b.totals.collectionsOverdue ? 'var(--status-error)' : undefined }}>{inrShort(b.totals.collectionsOverdue)}</b><small>{b.totals.collectionsOverdueInvestors} investors</small></div>
            <div className="kpi"><span>Returns overdue</span><b style={{ color: b.totals.returnsOverdue ? 'var(--status-error)' : undefined }}>{inrShort(b.totals.returnsOverdue)}</b><small>{b.totals.returnsOverdueInvestors} investors</small></div>
            <Link className="kpi" href="/admin/irm/updates"><span>Updates to publish</span><b>{b.totals.waitingUpdates}</b><small>Open the review queue</small></Link>
          </div>
          {canSetUp && b.notSetUp.length > 0 && (
            <div className="banner banner-info irm-risk">
              <span>{b.notSetUp.length} published project{b.notSetUp.length === 1 ? ' is' : 's are'} not set up for investors yet: {b.notSetUp.slice(0, 3).map((p) => p.name).join(', ')}{b.notSetUp.length > 3 ? '…' : ''}</span>
              <button className="btn btn-outline btn-sm" onClick={() => setSetUp(true)}>Set up</button>
            </div>
          )}
          <section className="panel">
            <div className="filters">
              <input className="input" type="search" placeholder="Search by project or place" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
              <select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">Status: All</option>{Object.entries(STATUS_LABEL).map(([k, l]) => <option key={k} value={k}>Status: {l}</option>)}
              </select>
            </div>
            <TableScroll label="Projects">
              <table className="list">
                <thead><tr><th>Project</th><th>Progress</th><th>Now</th><th>Investors</th><th>Collected</th><th>Overdue</th><th>Updates</th></tr></thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.projectId}>
                      <td><Link className="link" href={`/admin/irm/projects/${p.projectId}`}><b>{p.name}</b></Link><br /><small className="caption">{p.kindLabel}{p.location ? ` · ${p.location}` : ''}{p.status !== 'ACTIVE' ? ` · ${STATUS_LABEL[p.status]}` : ''}</small></td>
                      <td style={{ minWidth: 140 }}>
                        <div className="irm-progress"><span style={{ width: `${p.progress}%` }} /></div>
                        <small className="caption">{p.progress}% · {p.done} of {p.milestones} done</small>
                      </td>
                      <td>{p.currentPhase ?? '—'}{p.currentMilestone ? <><br /><small className="caption">{p.currentMilestone}</small></> : null}
                        {p.delayed > 0 && <><br /><span className="badge badge-bad">{p.delayed} delayed</span></>}</td>
                      <td>{p.investors}<br /><small className="caption">{p.investments} investment{p.investments === 1 ? '' : 's'}</small></td>
                      <td>{inr(p.collected)}<br /><small className="caption">of {inr(p.committed)}</small></td>
                      <td>{p.collectionsOverdue > 0 && <><span className="badge badge-bad">Phases {inrShort(p.collectionsOverdue)}</span><br /></>}
                        {p.returnsOverdue > 0 && <span className="badge badge-bad">Returns {inrShort(p.returnsOverdue)}</span>}
                        {!p.collectionsOverdue && !p.returnsOverdue && <span className="caption">None</span>}</td>
                      <td>{p.waitingUpdates > 0 ? <span className="badge badge-pending">{p.waitingUpdates} waiting</span> : <span className="caption">None waiting</span>}
                        <br /><small className="caption">{p.lastUpdateAt ? `Last ${day(p.lastUpdateAt.slice(0, 10), true)}` : 'No updates yet'}</small></td>
                    </tr>
                  ))}
                  {rows.length === 0 && <tr><td colSpan={7} className="center" style={{ padding: 24 }}>{b.projects.length ? 'No project matches.' : 'No project is set up for investors yet.'}</td></tr>}
                </tbody>
              </table>
            </TableScroll>
          </section>
        </>
      )}
      {setUp && b && <SetUp board={b} onClose={() => setSetUp(false)} />}
    </>
  );
}

export default function Page() {
  return <AdminShell need="irm.view">{(me) => <ProjectsBoard permissions={me.permissions} />}</AdminShell>;
}
