'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { AdminShell } from '../../../../../components/AdminShell';
import { PrmStaffTabs } from '../../../../../components/PrmTabs';
import { BackLink } from '../../../../../components/BackLink';
import { FileViewer } from '../../../../../components/PrmFiles';
import { ScheduleEditor } from '../../../../../components/PrmClosing';
import { api, apiForm } from '../../../../../lib/api';
import { inr, statusTone } from '../../../../../lib/prm';
import { LEGAL_LABEL, LegalItem } from '../../../../../lib/prm-gpl';
import { ScheduleReturn, ScheduleStage, errorText, fmtDay } from '../../../../../lib/prm-closing';
import type { DealStatus } from '../../../../../lib/prm';

interface Project {
  id: string; name: string; location: string; latitude: number | null; longitude: number | null; projectValue: number; govtValue: number | null; sizeText: string | null;
  description: string | null; tenureMonths: number; paymentTerms: string; status: 'DRAFT' | 'PUBLISHED' | 'UNPUBLISHED'; sourceDealId: string | null; sourceDealCode: string | null;
  publishedAt: string | null; invested: number; open: number; stages: Array<Required<ScheduleStage>>; returns: ScheduleReturn[];
  legal: Array<{ item: LegalItem; verified: boolean; checkedAt: string | null }> | null; documents: Array<{ id: string; name: string; uploadedAt: string; fromLandDeal?: boolean }>;
  investments: Array<{ dealId: string; dealCode: string; status: DealStatus; amount: number | null; partnerName: string }>;
  can: { edit: boolean; schedule: boolean };
  /** Investor money received on this project, the commission on it, and what the landowner is owed / was paid. */
  money: { received: number; gpiCommission: number; gplCommission: number; landownerDue: number; landownerPaid: number };
}

/** One investment project: details, tenure, payment terms, the payment phases and returns (typed by SGK), documents, money received, publish. */
function ProjectPage({ permissions }: { permissions: string[] }) {
  const { id } = useParams<{ id: string }>();
  const [p, setP] = useState<Project | null>(null);
  const [msg, setMsg] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  const [edit, setEdit] = useState<Record<string, string> | null>(null);
  const [schedule, setSchedule] = useState(false);
  const [viewing, setViewing] = useState<{ id: string; name: string; label: string } | null>(null);
  const load = useCallback(() => api<Project>(`/prm/admin/projects/${id}`).then(setP).catch(() => setMsg({ tone: 'error', text: 'Project not found.' })), [id]);
  useEffect(() => { load(); }, [load]);
  if (!p) return msg ? <div className="banner banner-error">{msg.text}</div> : null;

  async function run(fn: () => Promise<unknown>, done: string) {
    setMsg(null);
    try {
      await fn();
      setMsg({ tone: 'info', text: done });
      await load();
      return true;
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
      return false;
    }
  }
  const startEdit = () => setEdit({ name: p.name, location: p.location, projectValue: String(p.projectValue), govtValue: p.govtValue ? String(p.govtValue) : '', sizeText: p.sizeText ?? '', tenureMonths: String(p.tenureMonths), paymentTerms: p.paymentTerms, description: p.description ?? '' });
  const saveEdit = () => edit && run(() => api(`/prm/admin/projects/${id}`, { method: 'PATCH', body: { ...edit, projectValue: Number(edit.projectValue), govtValue: edit.govtValue ? Number(edit.govtValue) : null, tenureMonths: Number(edit.tenureMonths) } }), 'Project saved.').then((ok) => ok && setEdit(null));
  const upload = (file: File) => { const fd = new FormData(); fd.append('file', file); return run(() => apiForm(`/prm/admin/projects/${id}/files`, fd), 'Document added.'); };
  const set = (k: string) => (e: { target: { value: string } }) => setEdit({ ...edit!, [k]: e.target.value });

  return (
    <>
      <PrmStaffTabs permissions={permissions} />
      <BackLink fallback="/admin/prm/investments">Back</BackLink>
      <div className="prm-head">
        <div><span className="eyebrow">Investment project{p.sourceDealCode ? ` · from ${p.sourceDealCode}` : ''}</span><h1 className="h1">{p.name}</h1>
          <span className={`badge ${p.status === 'PUBLISHED' ? 'badge-ok' : p.status === 'DRAFT' ? 'badge-neutral' : 'badge-pending'}`}>{p.status === 'PUBLISHED' ? `Published ${p.publishedAt ? fmtDay(p.publishedAt.slice(0, 10)) : ''}` : p.status === 'DRAFT' ? 'Draft' : 'Unpublished'}</span></div>
        {p.can.edit && (
          <div className="row-actions">
            {p.status !== 'PUBLISHED' ? <button className="btn btn-primary btn-sm" onClick={() => run(() => api(`/prm/admin/projects/${id}/status`, { method: 'POST', body: { status: 'PUBLISHED' } }), 'Published: partners can now invest.')}>Publish</button>
              : <button className="btn btn-outline btn-sm" onClick={() => run(() => api(`/prm/admin/projects/${id}/status`, { method: 'POST', body: { status: 'UNPUBLISHED' } }), 'Unpublished: no new investments.')}>Unpublish</button>}
          </div>
        )}
      </div>
      {msg && <div className={`banner banner-${msg.tone}`} role={msg.tone === 'error' ? 'alert' : 'status'}>{msg.text}</div>}

      <div className="cols">
        <div className="prm-list">
          {!edit ? (
            <section className="panel">
              <div className="prm-card-top"><h2 className="section-title">Project</h2>{p.can.edit && <button className="btn btn-outline btn-sm" onClick={startEdit}>Edit</button>}</div>
              <dl className="kvs">
                <div><dt>Location</dt><dd>{p.location}</dd></div>
                <div><dt>Tenure</dt><dd>{p.tenureMonths} months</dd></div>
                <div><dt>Project value</dt><dd>{inr(p.projectValue)}</dd></div>
                <div><dt>Invested · open</dt><dd>{inr(p.invested)} · <b>{inr(p.open)}</b></dd></div>
                <div><dt>Government value</dt><dd>{p.govtValue ? inr(p.govtValue) : '—'}</dd></div>
                <div><dt>Size</dt><dd>{p.sizeText ?? '—'}</dd></div>
              </dl>
              <Roi projectValue={p.projectValue} returns={p.returns} />
              {p.description && <p className="body-sm prm-pre">{p.description}</p>}
              <h3 className="section-title" style={{ fontSize: 15 }}>Payment terms</h3>
              <p className="body-sm prm-pre">{p.paymentTerms}</p>
            </section>
          ) : (
            <section className="panel form">
              <h2 className="section-title">Edit project</h2>
              <div className="prm-two">
                <label className="field"><span className="label">Name</span><input className="input" maxLength={160} value={edit.name} onChange={set('name')} /></label>
                <label className="field"><span className="label">Location</span><input className="input" maxLength={300} value={edit.location} onChange={set('location')} /></label>
                <label className="field"><span className="label">Project value (₹)</span><input className="input" inputMode="numeric" value={edit.projectValue} onChange={set('projectValue')} /></label>
                <label className="field"><span className="label">Tenure (months)</span><input className="input" inputMode="numeric" value={edit.tenureMonths} onChange={set('tenureMonths')} /></label>
                <label className="field"><span className="label">Government value (₹)</span><input className="input" inputMode="numeric" value={edit.govtValue} onChange={set('govtValue')} /></label>
                <label className="field"><span className="label">Size</span><input className="input" maxLength={80} value={edit.sizeText} onChange={set('sizeText')} /></label>
              </div>
              <label className="field"><span className="label">Description</span><textarea className="input" rows={3} maxLength={4000} value={edit.description} onChange={set('description')} /></label>
              <label className="field"><span className="label">Payment clause and T&amp;C</span><textarea className="input" rows={5} maxLength={8000} value={edit.paymentTerms} onChange={set('paymentTerms')} /></label>
              <div className="row-actions"><button className="btn btn-primary" onClick={saveEdit}>Save</button><button className="btn btn-ghost" onClick={() => setEdit(null)}>Cancel</button></div>
            </section>
          )}

          {!schedule ? (
            <section className="panel">
              <div className="prm-card-top"><h2 className="section-title">Payment phases and returns</h2>{p.can.schedule && <button className="btn btn-outline btn-sm" onClick={() => setSchedule(true)}>{p.stages.length ? 'Edit' : 'Set schedule'}</button>}</div>
              {p.stages.length === 0 ? <p className="help">Not set yet. A project needs its payment phases (4 to start with; add more if needed) and at least one return row before it can be published.</p> : (
                <>
                  <h3 className="prm-sub-title is-first">Capital</h3>
                  <ul className="checks">{p.stages.map((s) => <li key={s.stageNo}><span>Phase {s.stageNo} · {s.percent}%</span><small>Due {fmtDay(s.dueDate)} · end date {fmtDay(s.endDate)}</small></li>)}</ul>
                  <h3 className="prm-sub-title">Return of investment</h3>
                  <ul className="checks">{p.returns.map((r, i) => <li key={i}><span>Year {r.yearNo} · {fmtDay(r.dueDate)}</span><small>{r.kind === 'PERCENT' ? `${r.value}% of the investment` : inr(r.value ?? 0)}{r.note ? ` · ${r.note}` : ''}</small></li>)}</ul>
                </>
              )}
            </section>
          ) : (
            <ScheduleEditor title="Payment phases and returns" initial={{ stages: p.stages, returns: p.returns }} onCancel={() => setSchedule(false)}
              onSave={async (body) => { if (await run(() => api(`/prm/admin/projects/${id}/schedule`, { method: 'PUT', body }), 'Schedule saved. New investments use it.')) setSchedule(false); }} />
          )}

          <section className="panel">
            <h2 className="section-title">Money received</h2>
            <dl className="kvs">
              <div><dt>Received from investors</dt><dd><b>{inr(p.money.received)}</b> of {inr(p.projectValue)}</dd></div>
              <div><dt>GPI commission (gross)</dt><dd>{inr(p.money.gpiCommission)}</dd></div>
              {p.sourceDealId && <div><dt>GPL commission (gross)</dt><dd>{inr(p.money.gplCommission)}</dd></div>}
              {p.sourceDealId && <div><dt>Landowner</dt><dd>{inr(p.money.landownerPaid)} paid · {inr(p.money.landownerDue)} to pay</dd></div>}
            </dl>
            <p className="help">Commission is earned on each phase payment received. {p.sourceDealId
              ? <>The landowner gets the land part of each payment less both commissions; record it on the land deal <Link className="link" href={`/admin/prm/deals/${p.sourceDealId}`}>{p.sourceDealCode}</Link>. The GPL commission starts once that deal is closed.</>
              : 'This is an SGK project (not from a land deal): there is no landowner or GPL commission.'}</p>
          </section>

          <section className="panel">
            <h2 className="section-title">Investments ({p.investments.length})</h2>
            {p.investments.length === 0 ? <p className="help">None yet.</p> : (
              <ul className="kyc">{p.investments.map((x) => <li key={x.dealId}><div className="name"><Link className="link" href={`/admin/prm/deals/${x.dealId}`}><b>{x.dealCode}</b></Link><span className="file">{x.partnerName} · {x.amount ? inr(x.amount) : '—'}</span></div><div className="actions"><span className={`badge ${statusTone(x.status)}`}>{x.status.replace(/_/g, ' ').toLowerCase()}</span></div></li>)}</ul>
            )}
          </section>
        </div>
        <div className="prm-list">
          {p.legal && (
            <section className="panel"><h2 className="section-title">Legal checklist (from {p.sourceDealCode})</h2>
              <ul className="checks">{p.legal.map((l) => <li key={l.item} className={l.verified ? 'is-ok' : 'is-bad'}><span>{l.verified ? '✓' : '✗'} {LEGAL_LABEL[l.item][0]}</span></li>)}</ul>
              <span className="help">Partners see this checklist. They never see the land owner&apos;s details or KYC.</span></section>
          )}
          <section className="panel">
            <h2 className="section-title">Project documents</h2>
            <ul className="kyc">{p.documents.map((f) => (
              <li key={f.id}><div className="name"><b>{f.name}</b>{f.fromLandDeal && <span className="file">Land document from {p.sourceDealCode} · shown to partners automatically</span>}</div><div className="actions">
                <button className="btn btn-outline btn-sm" onClick={() => setViewing({ id: f.id, name: f.name, label: f.fromLandDeal ? 'Land document' : 'Project document' })}>Open</button>
                {p.can.edit && !f.fromLandDeal && <button className="btn btn-ghost btn-sm" onClick={() => run(() => api(`/prm/admin/projects/${id}/files/${f.id}`, { method: 'DELETE' }), 'Removed.')}>Remove</button>}
              </div></li>
            ))}</ul>
            {p.can.edit && <label className="btn btn-outline btn-sm">Add document<input hidden type="file" accept="application/pdf,image/jpeg,image/png,.doc,.docx" onChange={(e) => { const file = e.target.files?.[0]; if (file) upload(file); e.target.value = ''; }} /></label>}
            <span className="help">Partners can open these once the project is published.</span>
          </section>
        </div>
      </div>
      {viewing && <FileViewer file={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

/**
 * Return of investment on the whole project value, from the return rows SGK set: "% of the investment" rows count on
 * the project value, ₹ rows as they are. Green ▲ for a profit, red ▼ for a loss (like a share price).
 */
function Roi({ projectValue, returns }: { projectValue: number; returns: Array<{ kind: 'PERCENT' | 'AMOUNT'; value: number | null }> }) {
  if (!returns.length || !(projectValue > 0)) return null;
  const payout = returns.reduce((t, r) => t + (r.kind === 'PERCENT' ? (projectValue * (r.value ?? 0)) / 100 : r.value ?? 0), 0);
  const profit = Math.round(payout - projectValue);
  const times = payout / projectValue;
  const pct = (profit / projectValue) * 100;
  const tone = profit > 0 ? 'is-up' : profit < 0 ? 'is-down' : '';
  const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, ''));
  return (
    <div className={`prm-roi ${tone}`} aria-label="Return of investment">
      <div><span className="prm-roi-label">ROI</span><b className="prm-roi-x">{fmt(Math.round(times * 100) / 100)}x</b></div>
      <div><span className="prm-roi-label">{profit < 0 ? 'Loss' : 'Profit'}</span><b>{profit > 0 ? '▲ ' : profit < 0 ? '▼ ' : ''}{inr(Math.abs(profit))}</b><span className="prm-roi-pct">{profit >= 0 ? '+' : '−'}{fmt(Math.round(Math.abs(pct) * 10) / 10)}%</span></div>
      <div><span className="prm-roi-label">Total paid back</span><b>{inr(Math.round(payout))}</b><span className="help">on {inr(projectValue)}</span></div>
    </div>
  );
}

export default function Page() {
  return <AdminShell need="prm.view">{(me) => <ProjectPage permissions={me.permissions} />}</AdminShell>;
}
