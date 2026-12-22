'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { InvestorShell } from '../../../../components/InvestorShell';
import { PageLoading } from '../../../../components/PageLoading';
import { api, ApiCallError } from '../../../../lib/api';
import { Statements, adviceFor, openFile } from '../../../../components/InvestorParts';
import { ApprovalsTab, MaterialsTab, ProgressTab } from '../../../../components/InvestorProgress';
import { ProjectView, day, inr, returnBadge, returnTitle, stageBadge } from '../../../../lib/irm';

type Tab = 'progress' | 'approvals' | 'materials' | 'payments' | 'returns' | 'documents' | 'contacts';
/** Design order: Progress, Approvals, Materials (Phase 4), Payments, Returns, Documents, Contacts. */
const TABS: Array<[Tab, string]> = [['progress', 'Progress'], ['approvals', 'Approvals'], ['materials', 'Materials'], ['payments', 'Payments'], ['returns', 'Returns'], ['documents', 'Documents'], ['contacts', 'Contacts']];
const DOC_LABEL: Record<string, string> = { AGREEMENT: 'Investment agreement', REGISTRATION_DOCUMENT: 'Registration document', PROJECT_DOCUMENT: 'Project document' };

function Payments({ p }: { p: ProjectView }) {
  const t = p.totals;
  const pct = t.committed > 0 ? Math.min(100, Math.round((t.paid / t.committed) * 100)) : 0;
  const due = p.stages.find((s) => s.status === 'DUE' || s.status === 'PART_PAID' || s.status === 'OVERDUE');
  return (
    <>
      <div className="inv-card">
        <div className="inv-row"><span className="caption">You have paid</span><span className="caption">Your part: {p.sharePercent}%</span></div>
        <div><span className="inv-big dark">{inr(t.paid)}</span> <span className="caption">of {inr(t.committed)}</span></div>
        <span className="inv-bar-track light"><span style={{ width: `${pct}%` }} /></span>
      </div>
      {due && (
        <div className={`inv-callout ${due.status === 'OVERDUE' ? 'bad' : ''}`}>
          <b>Phase {due.stageNo} {due.status === 'OVERDUE' ? `is overdue by ${due.daysOverdue} days` : 'is due'}: {inr(due.balance)} by {day(due.endDate)}</b>
          <span>Pay SGK by bank transfer or at the office. Accounts records it and you get a receipt here.</span>
        </div>
      )}
      <div className="inv-card inv-list">
        {p.stages.map((s) => (
          <div key={s.stageNo} className="inv-stage">
            <span className="inv-num">{s.stageNo}</span>
            <div className="inv-stage-body">
              <div className="inv-row"><b>Phase {s.stageNo} · {s.percent}%</b><span className={stageBadge(s.status)}>{s.statusLabel}</span></div>
              <div className="inv-row"><span>{inr(s.part)}</span>
                <small>{s.status === 'PAID' ? `Paid ${day(s.payments[s.payments.length - 1]?.paidOn, true)}` : `Due ${day(s.dueDate, true)} · last date ${day(s.endDate, true)}`}</small>
              </div>
              {s.extended && s.status !== 'PAID' && <small className="caption">Last date moved from {day(s.originalEndDate, true)}</small>}
              {s.status === 'PART_PAID' && <small className="caption">{inr(s.received)} received · {inr(s.balance)} to go</small>}
              {s.payments.map((m) => (
                <small key={m.id} className="caption">
                  {inr(m.amount)} on {day(m.paidOn, true)}{m.reference ? ` · ref …${m.reference.slice(-4)}` : ''}
                  {m.receiptFileId && <> · <button type="button" className="link" onClick={() => openFile(`/investor/payments/${m.id}/receipt`)}>Receipt</button></>}
                </small>
              ))}
            </div>
          </div>
        ))}
        {p.stages.length === 0 && <p className="inv-text">SGK has not set the payment phases yet.</p>}
      </div>
      <p className="caption">Overdue shows from the day after the last date. SGK does not charge a late fee.</p>
    </>
  );
}

function Returns({ p }: { p: ProjectView }) {
  const overdue = p.returns.find((r) => r.status === 'OVERDUE');
  const received = p.returns.reduce((a, r) => a + r.payouts.reduce((b, x) => b + x.net, 0), 0);
  return (
    <>
      <div className="inv-tiles light">
        <div><span>Received</span><b>{inr(received)}</b><small>net after TDS</small></div>
        <div><span>Still to come</span><b>{inr(p.totals.stillToCome)}</b></div>
      </div>
      {overdue && (
        <div className="inv-callout bad">
          <b>{returnTitle(overdue)} is overdue by {overdue.daysOverdue} days</b>
          <span>SGK Accounts has been alerted and will contact you. You don&apos;t need to do anything.</span>
        </div>
      )}
      <div className="inv-card inv-list">
        {p.returns.map((r) => (
          <div key={r.id} className="inv-li col">
            <div className="inv-row"><b>{returnTitle(r)}</b><span className={returnBadge(r.status)}>{r.statusLabel}</span></div>
            <div className="inv-row"><span>{inr(r.part)}</span><small>{r.status === 'SETTLED' ? `Settled ${day(r.payouts[r.payouts.length - 1]?.paidOn, true)}` : `Due ${day(r.dueDate)}`}</small></div>
            {r.status === 'ON_HOLD' && <small className="caption">On hold: {r.bankHold ? <>SGK pays to a verified bank account. <Link className="link" href="/investor/profile">Check your bank details</Link></> : r.holdReason}</small>}
            {r.payouts.map((x) => (
              <small key={x.id} className="caption">
                {day(x.paidOn, true)} · {x.legacy ? <>paid {inr(x.net)}</> : <>gross {inr(x.gross)} · TDS {inr(x.tds)} · net {inr(x.net)}</>}{x.utr ? ` · UTR …${x.utr.slice(-4)}` : ''}
                {!x.legacy && <> · <button type="button" className="link" onClick={() => adviceFor(x.id)}>Payout advice</button></>}
              </small>
            ))}
          </div>
        ))}
        {p.returns.length === 0 && <p className="inv-text">The return schedule shows here once SGK sets it.</p>}
      </div>
      <p className="caption">Returns are paid to your verified bank account. TDS is deducted as per the Income-tax Act.</p>
    </>
  );
}

function Documents({ p }: { p: ProjectView }) {
  return (
    <>
    <Statements />
    <div className="inv-card inv-list">
      {p.documents.map((d) => (
        <button key={d.id} type="button" className="inv-li" onClick={() => openFile(`/investor/files/${d.id}/url`)}>
          <span><b>{DOC_LABEL[d.kind] ?? 'Document'}</b><small>{d.name} · {day(d.at.slice(0, 10), true)}</small></span>
          <span aria-hidden="true">›</span>
        </button>
      ))}
      {p.documents.length === 0 && <p className="inv-text">Your agreement and project documents show here once SGK adds them.</p>}
    </div>
    </>
  );
}

function Contacts({ p, desk }: { p: ProjectView; desk: { phone: string | null; hours: string | null } }) {
  return (
    <div className="inv-card inv-list">
      <h2 className="inv-h3">Your contacts</h2>
      <div className="inv-li"><span><b>{p.gp.name}</b><small>Growth Partner · brought this investment</small></span></div>
      <div className="inv-li">
        <span><b>SGK Investor Desk</b><small>{desk.hours ?? 'Office hours'}</small></span>
        {desk.phone && <a className="btn btn-outline btn-sm" href={`tel:${desk.phone}`}>Call</a>}
      </div>
      <Link className="inv-li" href="/investor/requests"><span><b>My questions</b><small>Ask SGK and see the answers</small></span><span aria-hidden="true">›</span></Link>
      <Link className="inv-li" href={`/investor/requests/new?kind=EXIT&dealId=${p.dealId}`}><span><b>Request early exit</b><small>SGK reviews it and replies with the terms</small></span><span aria-hidden="true">›</span></Link>
      <Link className="inv-li" href={`/investor/requests/new?kind=TRANSFER&dealId=${p.dealId}`}><span><b>Transfer my share</b><small>To a family member or someone else</small></span><span aria-hidden="true">›</span></Link>
    </div>
  );
}

function Project() {
  const { dealId } = useParams<{ dealId: string }>();
  const [p, setP] = useState<ProjectView | null>(null);
  const [desk, setDesk] = useState<{ phone: string | null; hours: string | null }>({ phone: null, hours: null });
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('progress');
  const pills = useRef<HTMLDivElement>(null);
  useEffect(() => { pills.current?.querySelector<HTMLElement>('button.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [tab, p]);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('tab') as Tab | null;
    if (q && TABS.some(([k]) => k === q)) setTab(q);
    api<ProjectView>(`/investor/projects/${dealId}`).then(setP).catch((e) => setError(e instanceof ApiCallError && e.status === 404 ? 'This project is not in your account.' : 'Could not load this project. Try again.'));
    api<{ desk: { phone: string | null; hours: string | null } }>('/investor/home').then((h) => setDesk(h.desk)).catch(() => undefined);
  }, [dealId]);
  if (error) return <div className="banner banner-error">{error}</div>;
  if (!p) return <PageLoading />;
  return (
    <>
      <div className="inv-head">
        <span className="inv-thumb" aria-hidden="true" />
        <div>
          <small className="inv-type">{p.project.location ?? 'SGK project'}</small>
          <h1 className="inv-h2">{p.projectName}</h1>
          <small className="caption">{p.dealCode ?? ''} · Your share {p.sharePercent}%</small>
        </div>
      </div>
      <div className="inv-pills" role="tablist" ref={pills}>
        {TABS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === 'progress' && <ProgressTab dealId={dealId} />}
      {tab === 'materials' && <MaterialsTab dealId={dealId} />}
      {tab === 'approvals' && <ApprovalsTab dealId={dealId} />}
      {tab === 'payments' && <Payments p={p} />}
      {tab === 'returns' && <Returns p={p} />}
      {tab === 'documents' && <Documents p={p} />}
      {tab === 'contacts' && <Contacts p={p} desk={desk} />}
    </>
  );
}

export default function Page() {
  return <InvestorShell>{() => <Project />}</InvestorShell>;
}
