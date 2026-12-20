'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { GpShell } from '../../../components/GpShell';
import { PrmPartnerTabs } from '../../../components/PrmTabs';
import { BackLink } from '../../../components/BackLink';
import { FileViewer } from '../../../components/PrmFiles';
import { PaymentTerms } from '../../../components/PrmClosing';
import { Roi } from '../../../components/PrmRoi';
import { api } from '../../../lib/api';
import { inr, inrShort } from '../../../lib/prm';
import { LEGAL_LABEL, LegalItem } from '../../../lib/prm-gpl';
import { errorText, fmtDay } from '../../../lib/prm-closing';

interface ProjectCard { id: string; name: string; location: string; tenureMonths: number; projectValue: number; open: number; percentInvested: number; legalVerified: boolean | null; roi: string | null }
interface ProjectDetail {
  id: string; name: string; location: string; latitude: number | null; longitude: number | null; projectValue: number; sizeText: string | null;
  description: string | null; tenureMonths: number; paymentTerms: string; open: number;
  stages: Array<{ stageNo: number; percent: number; dueDate: string; endDate: string }>;
  returns: Array<{ id: string; yearNo: number; dueDate: string; kind: 'PERCENT' | 'AMOUNT'; value: number; note: string | null }>;
  legal: Array<{ item: LegalItem; verified: boolean }> | null;
  documents: Array<{ id: string; name: string; fromLandDeal?: boolean }>;
}

/** GPI step 0: choose a published SGK project (full ones are hidden), read its legal checklist and schedule, then invest. */
function Choose() {
  const router = useRouter();
  const [items, setItems] = useState<ProjectCard[] | null>(null);
  const [sel, setSel] = useState<ProjectDetail | null>(null);
  const [err, setErr] = useState('');
  const [viewing, setViewing] = useState<{ id: string; name: string; label: string } | null>(null);
  const open = (id: string) => api<ProjectDetail>(`/prm/projects/${id}`).then(setSel).catch(() => setErr('This project is no longer open for investment.'));
  useEffect(() => {
    api<{ items: ProjectCard[] }>('/prm/projects').then((r) => setItems(r.items)).catch(() => setErr('Could not load projects.'));
    // A shared link (/projects/invest?project=…) opens that project straight away.
    const shared = new URLSearchParams(window.location.search).get('project');
    if (shared && /^[0-9a-f-]{36}$/i.test(shared)) open(shared);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function invest() {
    if (!sel) return;
    try {
      const r = await api<{ id: string }>('/prm/gpi', { method: 'POST', body: { projectId: sel.id } });
      router.push(`/projects/gpi/${r.id}`);
    } catch (e) {
      setErr(errorText(e, 'Could not start the investment.'));
    }
  }

  return (
    <>
      <PrmPartnerTabs />
      <BackLink fallback="/projects/new">Back</BackLink>
      <div><span className="eyebrow">Invest (GPI)</span><h1 className="h1">Choose an SGK project</h1>
        <p className="body-sm">Only published projects that still have room to invest are shown.</p></div>
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {!sel && (
        <div className="prm-cards">
          {items && items.length === 0 && <section className="panel"><p className="help">No projects are open for investment right now.</p></section>}
          {items?.map((p) => (
            <section key={p.id} className="panel prm-card">
              <div className="prm-card-top"><b>{p.name}</b>{p.legalVerified && <span className="badge badge-ok">Legal checklist verified</span>}</div>
              <span className="help">{p.location} · {p.tenureMonths} months</span>
              <span className="body-sm"><b>Returns:</b> {p.roi ?? 'SGK will share the returns soon'}</span>
              <div className="prm-bar" aria-label={`${p.percentInvested}% invested`}><span style={{ width: `${p.percentInvested}%` }} /></div>
              <span className="body-sm">{inrShort(p.open)} still open of {inrShort(p.projectValue)}</span>
              <button className="btn btn-outline btn-sm" onClick={() => open(p.id)}>View project</button>
            </section>
          ))}
        </div>
      )}
      {sel && (
        <>
          <section className="panel">
            <div className="prm-card-top"><h2 className="section-title">{sel.name}</h2><span className="row-actions"><ShareProject id={sel.id} name={sel.name} /><PaymentTerms text={sel.paymentTerms} /></span></div>
            <dl className="kvs">
              <div><dt>Location</dt><dd>{sel.location}</dd></div>
              <div><dt>Tenure</dt><dd>{sel.tenureMonths} months</dd></div>
              <div><dt>Project value</dt><dd>{inr(sel.projectValue)}</dd></div>
              <div><dt>Still open</dt><dd><b>{inr(sel.open)}</b></dd></div>
              {sel.sizeText && <div><dt>Size</dt><dd>{sel.sizeText}</dd></div>}
            </dl>
            {/* The project's return on its value, from the return rows SGK set: like a share price, green ▲ profit / red ▼ loss. */}
            <Roi projectValue={sel.projectValue} returns={sel.returns} />
            {sel.description && <p className="body-sm prm-pre">{sel.description}</p>}
          </section>
          {sel.legal && (
            <section className="panel">
              <h2 className="section-title">Legal checklist (verified by SGK Legal)</h2>
              <ul className="checks">{sel.legal.map((l) => <li key={l.item} className={l.verified ? 'is-ok' : ''}><span>{l.verified ? '✓' : '○'} {LEGAL_LABEL[l.item][0]}</span><small>{LEGAL_LABEL[l.item][1]}</small></li>)}</ul>
            </section>
          )}
          <section className="panel">
            <h2 className="section-title">Payment stages</h2>
            <ul className="checks">{sel.stages.map((s) => <li key={s.stageNo}><span>Stage {s.stageNo} · {s.percent}%</span><small>Due {fmtDay(s.dueDate)} · pay by {fmtDay(s.endDate)}</small></li>)}</ul>
            <h2 className="section-title">Returns</h2>
            <ul className="checks">{sel.returns.map((r) => <li key={r.id}><span>Year {r.yearNo} · {r.kind === 'PERCENT' ? `${r.value}% of your investment` : inr(r.value)}</span><small>{fmtDay(r.dueDate)}{r.note ? ` · ${r.note}` : ''}</small></li>)}</ul>
          </section>
          {sel.documents.length > 0 && (
            <section className="panel"><h2 className="section-title">Land and project documents</h2>
              <ul className="kyc">{sel.documents.map((f) => <li key={f.id}><div className="name"><b>{f.name}</b><span className="file">{f.fromLandDeal ? 'Land document' : 'Project document'}</span></div><div className="actions"><button className="btn btn-outline btn-sm" onClick={() => setViewing({ id: f.id, name: f.name, label: f.fromLandDeal ? 'Land document' : 'Project document' })}>Open</button></div></li>)}</ul>
            </section>
          )}
          <div className="prm-wizard-nav"><button className="btn btn-ghost" onClick={() => { setSel(null); window.history.replaceState(null, '', '/projects/invest'); }}>All projects</button><button className="btn btn-primary" disabled={sel.open <= 0} onClick={invest}>{sel.open > 0 ? 'Invest in this project' : 'Fully invested'}</button></div>
        </>
      )}
      {viewing && <FileViewer file={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

/**
 * Share a project: sends a link to this page. Whoever opens it must log in as a Growth Partner to see the project
 * (nothing about the project is in the link or the message, only its name).
 */
function ShareProject({ id, name }: { id: string; name: string }) {
  const [done, setDone] = useState('');
  const url = `${window.location.origin}/projects/invest?project=${id}`;
  const text = `SGK investment project: ${name}. Log in to the SGK Growth Partner app to see it.`;
  async function share() {
    try {
      if (navigator.share) { await navigator.share({ title: name, text, url }); return; }
      await navigator.clipboard.writeText(`${text}\n${url}`);
      setDone('Link copied');
    } catch {
      /* the person closed the share sheet */
    }
  }
  return (
    <>
      <button type="button" className="btn btn-outline btn-sm" onClick={share}>Share</button>
      <a className="btn btn-ghost btn-sm" href={`https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`} target="_blank" rel="noreferrer">WhatsApp</a>
      {done && <span className="help" role="status">{done}</span>}
    </>
  );
}

export default function Page() {
  return <GpShell>{() => <Choose />}</GpShell>;
}
