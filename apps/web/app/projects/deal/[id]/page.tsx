'use client';
import { PageLoading } from '../../../../components/PageLoading';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { GpShell } from '../../../../components/GpShell';
import { PrmPartnerTabs } from '../../../../components/PrmTabs';
import { FileLine, FileViewer } from '../../../../components/PrmFiles';
import { BackLink } from '../../../../components/BackLink';
import { InvestmentPartnerPanel, PartnerClosingPanels } from '../../../../components/PrmClosing';
import { LandownerPrice } from '../../../../components/PrmConsent';
import { GP_IRM_STATUSES, GpDealTab, GpDealTabs, GpInvestorPaymentsTab, GpProjectProgress } from '../../../../components/GpIrm';
import { ApiCallError, api } from '../../../../lib/api';
import { PARTNER_STATUS_LABEL, inr, statusTone } from '../../../../lib/prm';
import { DealFile, EVENT_LABEL, FILE_LABEL, KYC_LABEL, KycItem, LEGAL_LABEL, PartnerDealFull, mapsLink, unitLabel } from '../../../../lib/prm-gpl';
import { fmtDate } from '../../../../lib/labels';

const KYC_TONE: Record<string, [string, string]> = {
  VERIFIED: ['badge-ok', 'Verified'], REJECTED: ['badge-bad', 'Rejected'], PENDING: ['badge-neutral', 'Not checked yet'], MISSING: ['badge-neutral', 'Missing'],
};
/** The partner's progress line (PRM screen designs, project detail). */
const STAGES: Array<[string, string[]]> = [
  ['Sent', ['SUBMITTED', 'RESUBMITTED', 'CHANGES_REQUESTED']],
  ['Internal review', ['INTERNAL_REVIEW']],
  ['Legal review', ['LEGAL_REVIEW']],
  ['Final approval', ['AWAITING_FINAL_APPROVAL']],
  ['Go-ahead', ['GO_AHEAD_SENT', 'PARTNER_CONFIRMED']],
  ['Advance · Registration · Agreement', ['ADVANCE_DONE', 'REGISTRATION_DONE', 'AGREEMENT_DONE']],
  ['Closed', ['CLOSED', 'COMMISSION_PAID']],
];

function Detail() {
  const { id } = useParams<{ id: string }>();
  const [d, setD] = useState<PartnerDealFull | null>(null);
  const [missing, setMissing] = useState(false);
  const [err, setErr] = useState('');
  const [viewing, setViewing] = useState<{ id: string; name: string; label: string } | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [reason, setReason] = useState('');
  const [tab, setTab] = useState<GpDealTab>('details');
  const load = useCallback(() => api<PartnerDealFull>(`/prm/deals/${id}`).then(setD).catch(() => setMissing(true)), [id]);
  useEffect(() => { load(); }, [load]);

  if (missing) return <section className="panel center-stack"><p className="body-sm">This project was not found.</p><Link className="btn btn-primary" href="/projects/mine">Project dashboard</Link></section>;
  if (!d) return <PageLoading />;

  async function withdraw() {
    try {
      await api(`/prm/deals/${id}/withdraw`, { method: 'POST', body: { reason } });
      setWithdrawing(false);
      load();
    } catch (e) {
      setErr(e instanceof ApiCallError ? e.message : 'Could not withdraw.');
    }
  }
  async function toggleWa(on: boolean) {
    try {
      await api(`/prm/deals/${id}/whatsapp`, { method: 'POST', body: { on } });
      load();
    } catch {
      setErr('Could not change the WhatsApp setting.');
    }
  }

  const gpi = d.dealType === 'GPI';
  const stages = gpi ? STAGES.filter(([l]) => l !== 'Legal review').map(([l, s]): [string, string[]] => (l.startsWith('Advance') ? ['Payments · Agreement', s] : [l, s])) : STAGES;
  const stageIdx = stages.findIndex(([, s]) => s.includes(d.status));
  const editHref = `/projects/${gpi ? 'gpi' : 'gpl'}/${d.id}`;
  const ended = ['REJECTED', 'WITHDRAWN'].includes(d.status);
  const open = (f: DealFile) => setViewing({ id: f.id, name: f.name, label: FILE_LABEL[f.kind] ?? f.kind });
  // G01: after the Advance a GPI shows page-level tabs: Details · Project progress · Investor payments.
  const irmTabs = gpi && GP_IRM_STATUSES.includes(d.status);
  const showDetails = !irmTabs || tab === 'details';

  return (
    <>
      <PrmPartnerTabs />
      <BackLink fallback="/projects/mine">Back</BackLink>
      <div className="prm-head">
        <div>
          <span className="eyebrow">{d.dealType === 'GPL' ? 'Land deal' : 'Investment'}</span>
          <h1 className="h1">{d.title}</h1>
          <div className="row-actions"><span className="idchip">{d.dealCode ?? 'Draft'}</span><span className={`badge ${statusTone(d.status)}`}>{PARTNER_STATUS_LABEL[d.status]}</span></div>
        </div>
        {d.editable && <Link className="btn btn-primary btn-sm" href={editHref}>{d.status === 'DRAFT' ? 'Continue draft' : 'Edit and resubmit'}</Link>}
      </div>
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {irmTabs && <GpDealTabs tab={tab} onTab={setTab} />}
      {irmTabs && tab === 'progress' && <GpProjectProgress dealId={d.id} />}
      {irmTabs && tab === 'payments' && <GpInvestorPaymentsTab dealId={d.id} />}

      {showDetails && <>
      {d.changeRequest && (
        <section className="panel prm-action">
          <b>SGK asked for changes</b>
          <p className="body-sm">{d.changeRequest.comment}</p>
          {d.changeRequest.attachmentId && <button className="link" onClick={() => setViewing({ id: d.changeRequest!.attachmentId!, name: '', label: 'Attachment from SGK' })}>Open the attachment</button>}
          <span className="help">{fmtDate(d.changeRequest.at)} · Your project keeps its ID {d.dealCode} when you resubmit.</span>
          <Link className="btn btn-primary btn-sm" href={editHref}>Edit and resubmit</Link>
        </section>
      )}
      {d.status === 'REJECTED' && <div className="banner banner-error" role="status">SGK did not approve this project. The reason is in the history below.</div>}

      {d.status !== 'DRAFT' && !ended && (
        <section className="panel">
          <h2 className="section-title">Progress</h2>
          <ol className="prm-progress">
            {/* The last stage (Closed) counts as done once the deal reaches it, not as "in progress". */}
            {stages.map(([label], i) => {
              const done = i < stageIdx || (i === stageIdx && i === stages.length - 1);
              return <li key={label} className={done ? 'done' : i === stageIdx ? 'on' : ''}>{label}</li>;
            })}
          </ol>
          {!gpi && stageIdx >= stages.findIndex(([l]) => l === 'Go-ahead') && (() => {
            // After the go-ahead each closing step shows as a status, not just ticked or not (bug sheet 18 Dec 2026).
            const order = ['GO_AHEAD_SENT', 'PARTNER_CONFIRMED', 'ADVANCE_DONE', 'REGISTRATION_DONE', 'AGREEMENT_DONE', 'CLOSED', 'COMMISSION_PAID'];
            const at = order.indexOf(d.status);
            const steps: Array<[string, string]> = [['Advance', 'ADVANCE_DONE'], ['Registration', 'REGISTRATION_DONE'], ['Agreement', 'AGREEMENT_DONE']];
            return (
              <dl className="kvs prm-step-status">
                {steps.map(([label, done]) => {
                  const ok = at >= order.indexOf(done);
                  return <div key={label}><dt>{label}</dt><dd><span className={`badge ${ok ? 'badge-ok' : 'badge-pending'}`}>{ok ? 'Completed' : 'Pending'}</span></dd></div>;
                })}
              </dl>
            );
          })()}
        </section>
      )}

      {!gpi && d.price && <LandownerPrice dealId={d.id} price={d.price} ownerEmail={d.owner.email} onDone={load} />}
      {d.status !== 'DRAFT' && <PartnerClosingPanels id={d.id} d={d} dealType={d.dealType} onDone={load} onError={setErr} onOpen={setViewing} />}

      <div className="cols">
        <div className="prm-list">
          {gpi && d.investment && <InvestmentPartnerPanel inv={d.investment} onOpen={setViewing} />}
          {!gpi && <>
          <section className="panel">
            <h2 className="section-title">Land</h2>
            <dl className="kvs">
              {d.land.projectStage && <div><dt>Stage</dt><dd>{d.land.projectStage}</dd></div>}
              {d.land.dealKind && <div><dt>Deal type</dt><dd>{d.land.dealKind}</dd></div>}
              <div><dt>Size</dt><dd>{d.land.sizeValue ? `${d.land.sizeValue} ${unitLabel(d.land.sizeUnit)}` : '—'}</dd></div>
              <div><dt>Asking price</dt><dd>{d.land.askingPrice ? inr(d.land.askingPrice) : '—'}</dd></div>
              <div><dt>Survey details</dt><dd>{d.land.surveyDetails ?? '—'}</dd></div>
              <div><dt>Location</dt><dd>{d.land.latitude !== null ? <a className="link" href={mapsLink(d.land.latitude, d.land.longitude!)} target="_blank" rel="noreferrer">Open in Maps</a> : '—'}</dd></div>
            </dl>
          </section>
          <section className="panel">
            <h2 className="section-title">Owner KYC</h2>
            <p className="body-sm">{d.owner.name ?? '—'}</p>
            <div className="chips">
              {(Object.keys(KYC_LABEL) as KycItem[]).map((k) => {
                const [tone, word] = KYC_TONE[d.kyc[k].status];
                return <span key={k} className={`badge ${tone}`} title={d.kyc[k].note ?? undefined}>{KYC_LABEL[k]}: {word}</span>;
              })}
            </div>
            {(Object.keys(KYC_LABEL) as KycItem[]).filter((k) => d.kyc[k].status === 'REJECTED' && d.kyc[k].note).map((k) => (
              <p key={k} className="error">{KYC_LABEL[k]}: {d.kyc[k].note}</p>
            ))}
          </section>
          <section className="panel">
            <h2 className="section-title">Files</h2>
            <ul className="kyc">{d.files.filter((f) => f.kind !== 'REVIEW_ATTACHMENT').map((f) => <FileLine key={f.id} f={f} onOpen={open} />)}</ul>
          </section>
          {d.status !== 'DRAFT' && (
            <section className="panel">
              <h2 className="section-title">Legal checklist</h2>
              <ul className="checks">
                {d.legal.map((l) => <li key={l.item}><span>{l.verified ? '✓' : '○'} {LEGAL_LABEL[l.item][0]}</span><small>{l.verified ? 'Verified by SGK Legal' : 'Not checked yet'}</small></li>)}
              </ul>
            </section>
          )}
          </>}
        </div>
        <div className="prm-list">
          {d.commission && !d.commissionLines.lines.length && !d.closedAt && (
            <section className="panel">
              <h2 className="section-title">Commission</h2>
              <b className="prm-money">{inr(d.commission.amount)}</b>
              <span className="help">{gpi
                ? `${d.commission.ratePercent}% of your investment, before TDS ${d.tdsPercent}%, once all of it is paid. You are paid in parts: on each phase payment SGK receives.`
                : `About ${d.commission.ratePercent}% of the asking price, before TDS ${d.tdsPercent}%. You are paid in parts as investors pay for the land, up to the final land price.`}</span>
            </section>
          )}
          {d.status !== 'DRAFT' && (
            <section className="panel">
              <h2 className="section-title">History</h2>
              <ul className="history">
                {[...d.timeline].reverse().map((t, i) => (
                  <li key={i}>
                    <b>{EVENT_LABEL[t.event] ?? t.event}</b> <span className="help">· {t.by}</span>
                    {t.comment && <p className="body-sm">{t.comment}</p>}
                    {t.attachmentId && <button className="link" onClick={() => setViewing({ id: t.attachmentId!, name: '', label: 'Attachment from SGK' })}>Attachment</button>}
                    <time>{fmtDate(t.at)} {new Date(t.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</time>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {d.status !== 'DRAFT' && !ended && (
            <section className="panel prm-wa">
              <span>WhatsApp updates for this project</span>
              <button className="btn btn-outline btn-sm" onClick={() => toggleWa(!d.whatsappUpdates)}>{d.whatsappUpdates ? 'On · Turn off' : 'Off · Turn on'}</button>
            </section>
          )}
          {d.canWithdraw && (
            <section className="panel">
              {!withdrawing ? <button className="btn btn-ghost" onClick={() => setWithdrawing(true)}>Withdraw this project</button> : (
                <div className="form">
                  <label className="label" htmlFor="w-r">Why are you withdrawing? (optional)</label>
                  <textarea id="w-r" className="input" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
                  <p className="help">SGK stops working on it. This cannot be undone.</p>
                  <div className="row-actions"><button className="btn btn-danger btn-sm" onClick={withdraw}>Withdraw</button><button className="btn btn-ghost btn-sm" onClick={() => setWithdrawing(false)}>Keep it</button></div>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
      </>}
      {viewing && <FileViewer file={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

export default function Page() {
  return <GpShell>{() => <Detail />}</GpShell>;
}
