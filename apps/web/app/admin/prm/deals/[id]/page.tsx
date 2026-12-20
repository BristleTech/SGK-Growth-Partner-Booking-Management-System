'use client';
import { PageLoading } from '../../../../../components/PageLoading';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { AdminShell } from '../../../../../components/AdminShell';
import { PrmStaffTabs, ViewOnlyNote } from '../../../../../components/PrmTabs';
import { FileLine, FileViewer } from '../../../../../components/PrmFiles';
import { BackLink } from '../../../../../components/BackLink';
import { InvestmentStaffPanels, StaffClosingPanels, StaffStagesCard, StageStepper } from '../../../../../components/PrmClosing';
import { CoordinateBox, StaffPricePanel } from '../../../../../components/PrmConsent';
import { ApiCallError, api, apiForm } from '../../../../../lib/api';
import { inr, statusTone } from '../../../../../lib/prm';
import {
  DealFile, EVENT_LABEL, FILE_LABEL, KYC_FILE, KYC_LABEL, KycItem, LAND_DOC_LABEL, LEGAL_ITEMS, LEGAL_LABEL, LegalItem, StaffDealFull, mapsLink, unitLabel,
} from '../../../../../lib/prm-gpl';
import { fmtDate, fmtSize } from '../../../../../lib/labels';
import { EXPORTABLE, buildDealExport } from '../../../../../lib/prm-deal-export';
import { ExportFormat, exportDocument } from '../../../../../lib/report-export';

const KYC_TONE: Record<string, [string, string]> = {
  VERIFIED: ['badge-ok', 'Verified'], REJECTED: ['badge-bad', 'Rejected'], PENDING: ['badge-pending', 'To check'], MISSING: ['badge-neutral', 'Missing'],
};
/** Date and time in IST (fmtDate already includes the time). */
const when = (iso: string) => fmtDate(iso);

/** One decision box: choose, write the comment the partner reads, optional attachment, send. */
function Decision({ title, options, onSend, note }: {
  title: string; note?: string;
  options: Array<{ value: string; label: string; tone: 'primary' | 'outline' | 'danger'; disabled?: string; commentOptional?: boolean }>;
  onSend: (decision: string, comment: string, file: File | null) => Promise<void>;
}) {
  const [choice, setChoice] = useState(options[0].value);
  const [comment, setComment] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const opt = options.find((o) => o.value === choice)!;
  // What still stops this decision; said out loud instead of a silently greyed-out button.
  const missing = opt.disabled ? `First ${opt.disabled}.` : !opt.commentOptional && !comment.trim() ? 'Write a comment for the partner first.' : null;
  async function send() {
    if (missing) {
      setWhy(missing);
      if (!opt.disabled) box.current?.focus();
      return;
    }
    setWhy(null);
    setBusy(true);
    try { await onSend(choice, comment.trim(), file); setComment(''); setFile(null); } finally { setBusy(false); }
  }
  return (
    <section className="panel form prm-decision">
      <h2 className="section-title">{title}</h2>
      <div className="radios">
        {options.map((o) => (
          <label key={o.value}><input type="radio" name={title} checked={choice === o.value} onChange={() => { setChoice(o.value); setWhy(null); }} disabled={!!o.disabled} />
            {o.label}{o.disabled && <span className="help"> — {o.disabled}</span>}</label>
        ))}
      </div>
      <div className="field">
        <label className="label" htmlFor={`c-${title}`}>Comment for the partner{opt.commentOptional ? ' (optional)' : ' (required)'}</label>
        <textarea ref={box} id={`c-${title}`} className={`input${why && !comment.trim() && !opt.disabled ? ' is-invalid' : ''}`} maxLength={2000} value={comment}
          onChange={(e) => { setComment(e.target.value); if (e.target.value.trim()) setWhy(null); }} aria-describedby={why ? `w-${title}` : undefined}
          placeholder={choice.includes('CHANGES') ? 'What should the partner fix or add?' : choice.includes('REJECT') ? 'Why it is not approved' : ''} />
        <span className="help">{opt.commentOptional ? 'Kept in the history for SGK.' : 'The partner sees this comment.'}</span>
      </div>
      <label className="field"><span className="label">Attachment (optional)</span>
        <input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
      {note && <p className="help">{note}</p>}
      {why && <span id={`w-${title}`} className="error" role="alert">{why}</span>}
      <button className={`btn btn-${opt.tone}`} disabled={busy} aria-disabled={!!missing} onClick={send}>
        {busy ? 'Saving…' : opt.label}
      </button>
    </section>
  );
}

/** Export a completed deal (Closed / Commission paid): everything about it in one PDF, Excel or Word file. */
function ExportDeal({ d, name }: { d: StaffDealFull; name: string }) {
  const [busy, setBusy] = useState<ExportFormat | null>(null);
  async function go(f: ExportFormat) {
    setBusy(f);
    try { await exportDocument(buildDealExport(d, name), f, `sgk-${d.dealCode.toLowerCase()}`); } finally { setBusy(null); }
  }
  return (
    <div className="prm-deal-export" role="group" aria-label="Export this deal">
      <span className="help">Export</span>
      {(['PDF', 'EXCEL', 'WORD'] as const).map((f) => (
        <button key={f} className="btn btn-outline btn-sm" disabled={!!busy} onClick={() => go(f)}>{busy === f ? 'Preparing…' : f === 'EXCEL' ? 'Excel' : f === 'WORD' ? 'Word' : 'PDF'}</button>
      ))}
    </div>
  );
}

function DealReview({ permissions, name }: { permissions: string[]; name: string }) {
  const { id } = useParams<{ id: string }>();
  const [d, setD] = useState<StaffDealFull | null>(null);
  const [missing, setMissing] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  const [viewing, setViewing] = useState<{ id: string; name: string; label: string } | null>(null);
  const [rejecting, setRejecting] = useState<KycItem | null>(null);
  const [kycNote, setKycNote] = useState('');
  const [legal, setLegal] = useState<Record<LegalItem, { verified: boolean; note: string }> | null>(null);
  const [legalNote, setLegalNote] = useState('');
  const [legalDirty, setLegalDirty] = useState(false);
  const [comment, setComment] = useState('');

  const load = useCallback(async () => {
    try {
      const r = await api<StaffDealFull>(`/prm/admin/deals/${id}`);
      setD(r);
      setLegal(Object.fromEntries(r.legal.map((l) => [l.item, { verified: l.verified, note: l.note ?? '' }])) as Record<LegalItem, { verified: boolean; note: string }>);
      setLegalNote(r.legalNote ?? '');
      setLegalDirty(false);
    } catch {
      setMissing(true);
    }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const fail = (e: unknown) => setMsg({ tone: 'error', text: e instanceof ApiCallError ? (e.details?.fields ? Object.values(e.details.fields as Record<string, string>)[0] : e.message) : 'Something went wrong.' });
  async function run(fn: () => Promise<unknown>, done: string): Promise<boolean> {
    setMsg(null);
    try {
      await fn();
      setMsg({ tone: 'info', text: done });
      await load();
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }
  const kyc = (item: KycItem, decision: 'VERIFY' | 'REJECT', note = '') =>
    run(() => api(`/prm/admin/deals/${id}/kyc`, { method: 'POST', body: { item, decision, note } }), `${KYC_LABEL[item]} ${decision === 'VERIFY' ? 'verified' : 'rejected'}.`)
      .then(() => { setRejecting(null); setKycNote(''); });
  const decide = (path: string, done: Record<string, string>) => async (decision: string, c: string, file: File | null) => {
    const fd = new FormData();
    fd.append('decision', decision);
    fd.append('comment', c);
    if (file) fd.append('attachment', file);
    await run(() => apiForm(`/prm/admin/deals/${id}/${path}`, fd), done[decision]);
  };
  const saveLegal = () => run(() => api(`/prm/admin/deals/${id}/legal`, {
    method: 'PUT', body: { items: Object.fromEntries(Object.entries(legal ?? {}).map(([k, v]) => [k, { verified: v.verified, note: v.note }])), note: legalNote },
  }), 'Checklist saved.');
  const postComment = () => run(() => api(`/prm/admin/deals/${id}/comments`, { method: 'POST', body: { comment } }), 'Comment sent to the partner.').then(() => setComment(''));

  if (missing) return <section className="panel center-stack"><p className="body-sm">This deal was not found.</p><Link className="btn btn-primary" href="/admin/prm">Review queue</Link></section>;
  if (!d || !legal) return <PageLoading />;
  const open = (f: DealFile) => setViewing({ id: f.id, name: f.name, label: FILE_LABEL[f.kind] ?? f.kind });
  const of = (k: string) => d.files.filter((f) => f.kind === k);
  const savedLegalCount = d.legal.filter((l) => l.verified).length;
  const gpi = d.dealType === 'GPI';
  const kycDone = gpi ? d.readiness.kycVerified : (Object.keys(KYC_LABEL) as KycItem[]).every((k) => d.kyc[k].status === 'VERIFIED');

  return (
    <>
      <PrmStaffTabs permissions={permissions} />
      <BackLink fallback="/admin/prm">Review queue</BackLink>
      <div className="prm-deal-head">
        <div className="prm-deal-top">
          <div className="prm-deal-id"><span className="prm-code">{d.dealCode}</span><span className={`badge ${statusTone(d.status)}`}>{d.statusLabel}</span></div>
          {EXPORTABLE.includes(d.status) && <ExportDeal d={d} name={name} />}
        </div>
        <h1 className="h1">{d.title}{gpi ? ` · ${d.partner.name}` : ''}</h1>
        <p className="help">{gpi ? 'Investment (GPI)' : 'Land deal (GPL)'} · sent {d.submittedAt ? when(d.submittedAt) : '—'} · in this step since {fmtDate(d.statusChangedAt)}</p>
      </div>
      <ViewOnlyNote permissions={permissions} />
      {msg && <div className={`banner banner-${msg.tone}`} role={msg.tone === 'error' ? 'alert' : 'status'}>{msg.text}</div>}
      <StageStepper d={d} dealType={d.dealType} />

      <div className="cols">
        <div className="prm-list">
          {!gpi && d.price && <StaffPricePanel key={`${d.price.accepted}-${d.price.landownerAcceptedAt}`} dealId={d.id} price={d.price} canSet={d.can.setPrice} onDone={load} />}
          <StaffClosingPanels id={d.id} partnerId={d.partner.id} onOpen={(f) => setViewing(f)} d={d} dealType={d.dealType} readiness={d.readiness as Record<string, boolean>} run={run} />
          {gpi && d.investment && (
            <InvestmentStaffPanels id={d.id} inv={d.investment} canVerify={permissions.includes('prm.kyc.verify')} kycOpen={d.can.verifyKyc} run={run}
              onOpen={(f) => setViewing(f)} />
          )}

          {!gpi && <>
          <section className="panel">
            <h2 className="section-title">Land</h2>
            <dl className="kvs">
              {d.land.projectStage && <div><dt>Project stage</dt><dd>{d.land.projectStage}</dd></div>}
              {d.land.dealKind && <div><dt>Deal type</dt><dd>{d.land.dealKind}</dd></div>}
              <div><dt>Size</dt><dd>{d.land.sizeValue ? `${d.land.sizeValue} ${unitLabel(d.land.sizeUnit)}` : '—'}</dd></div>
              <div><dt>Asking price</dt><dd>{d.land.askingPrice ? inr(d.land.askingPrice) : '—'}</dd></div>
              <div><dt>Government value</dt><dd>{d.land.govtValue ? inr(d.land.govtValue) : '—'}</dd></div>
              <div><dt>Commission slab</dt><dd>{d.commission ? `${d.commission.ratePercent}% · ${inr(d.commission.amount)} at asking price` : '—'}</dd></div>
              <div><dt>Survey details</dt><dd>{d.land.surveyDetails ?? '—'}</dd></div>
              <div><dt>Location</dt><dd>{d.land.latitude !== null ? <a className="link" href={mapsLink(d.land.latitude, d.land.longitude!)} target="_blank" rel="noreferrer">{d.land.latitude.toFixed(5)}, {d.land.longitude!.toFixed(5)} · Open map</a> : '—'}</dd></div>
              <div style={{ gridColumn: '1 / -1' }}><dt>Address</dt><dd>{d.land.address ?? '—'}</dd></div>
            </dl>
          </section>

          <section className="panel">
            <h2 className="section-title">Site visit</h2>
            <ul className="kyc prm-tiles-2">{[...of('SITE_PHOTO'), ...of('SELFIE')].map((f) => <FileLine key={f.id} f={f} onOpen={open} />)}</ul>
          </section>

          <section className="panel">
            <h2 className="section-title">Land documents ({of('LAND_DOCUMENT').length})</h2>
            <table className="list prm-doc-table">
              <thead><tr><th>Type</th><th>File</th><th>Size</th><th>Uploaded</th></tr></thead>
              <tbody>
                {of('LAND_DOCUMENT').map((f) => (
                  <tr key={f.id}>
                    <td>{f.docType ? LAND_DOC_LABEL[f.docType] : 'Land document'}</td>
                    <td>{f.canOpen ? <button className="link" onClick={() => open(f)}>{f.name}</button> : f.name}</td>
                    <td>{fmtSize(f.sizeBytes)}</td>
                    <td>{fmtDate(f.uploadedAt)}</td>
                  </tr>
                ))}
                {of('LAND_DOCUMENT').length === 0 && <tr><td colSpan={4} className="help">No land documents.</td></tr>}
              </tbody>
            </table>
            {d.duplicates.length === 0 ? <span className="badge badge-ok prm-dup">Duplicate check passed: no other project has this land or these files</span>
              : <span className="badge badge-bad prm-dup">Duplicate check: matches {d.duplicates.map((m) => m.dealCode).join(', ')}</span>}
          </section>

          <section className="panel">
            <h2 className="section-title">Landowner</h2>
            <dl className="kvs">
              <div><dt>Name</dt><dd>{d.owner.name}</dd></div>
              <div><dt>Mobile</dt><dd>{d.owner.mobile}</dd></div>
              <div><dt>Email</dt><dd>{d.owner.email ?? '—'}</dd></div>
              <div><dt>Gender</dt><dd>{d.owner.gender ? d.owner.gender[0] + d.owner.gender.slice(1).toLowerCase() : '—'}</dd></div>
              <div><dt>PAN</dt><dd>{d.owner.panNumber}</dd></div>
            </dl>
            <span className="help">{d.owner.consent ? '✓ The partner confirmed the owner agreed to share these details.' : 'Owner consent not confirmed.'}</span>
          </section>

          <section className="panel">
            <div className="prm-card-top"><h2 className="section-title">Owner KYC</h2>
              <span className="badge badge-info">{permissions.includes('prm.kyc.verify') ? 'You can see KYC clear' : 'Aadhaar is masked for you'}</span></div>
            <ul className="kyc prm-tiles-3">
              {(Object.keys(KYC_LABEL) as KycItem[]).map((k) => {
                const f = d.files.find((x) => x.kind === KYC_FILE[k]);
                const s = d.kyc[k];
                const [tone, word] = KYC_TONE[s.status];
                return f ? (
                  <FileLine key={k} f={f} onOpen={open} extra={
                    <div className="prm-verify">
                      <span className={`badge ${tone}`} title={s.checkedBy ? `${s.checkedBy}, ${s.checkedAt ? when(s.checkedAt) : ''}${s.note ? ` — ${s.note}` : ''}` : undefined}>
                        {s.status === 'VERIFIED' ? '✓ Verified' : s.status === 'REJECTED' ? '✗ Rejected' : word}</span>
                      {d.can.verifyKyc && <>
                        <button className={`btn btn-sm ${s.status === 'VERIFIED' ? 'btn-verified' : 'btn-outline'}`} disabled={s.status === 'VERIFIED'} onClick={() => kyc(k, 'VERIFY')}>{s.status === 'VERIFIED' ? 'Verified' : 'Verify'}</button>
                        <button className={`btn btn-sm ${s.status === 'REJECTED' ? 'btn-rejected' : 'btn-outline'}`} disabled={s.status === 'REJECTED'} onClick={() => { setRejecting(k); setKycNote(''); }}>{s.status === 'REJECTED' ? 'Rejected' : 'Reject'}</button>
                      </>}
                    </div>
                  } />
                ) : <li key={k}><b>{KYC_LABEL[k]}</b><span className="badge badge-neutral">Missing</span></li>;
              })}
            </ul>
            {rejecting && (
              <div className="form prm-inline-form">
                <label className="label" htmlFor="k-note">Why is the owner's {KYC_LABEL[rejecting]} rejected?</label>
                <input id="k-note" className="input" maxLength={500} value={kycNote} onChange={(e) => setKycNote(e.target.value)} placeholder="e.g. Image is blurred; name does not match" />
                <div className="row-actions"><button className="btn btn-danger btn-sm" disabled={!kycNote.trim()} onClick={() => kyc(rejecting, 'REJECT', kycNote.trim())}>Reject {KYC_LABEL[rejecting]}</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => setRejecting(null)}>Cancel</button></div>
              </div>
            )}
            {(Object.keys(KYC_LABEL) as KycItem[]).filter((k) => d.kyc[k].status === 'REJECTED').map((k) => <p key={k} className="error">{KYC_LABEL[k]}: {d.kyc[k].note}</p>)}
            {!permissions.includes('prm.kyc.verify') && <p className="help">Aadhaar is masked. Only staff with "Verify KYC" can open the full card.</p>}
          </section>
          </>}

          {(d.status === 'LEGAL_REVIEW' || d.status === 'AWAITING_FINAL_APPROVAL') && (
            <section className="panel form">
              <div className="prm-card-top"><h2 className="section-title">Legal checklist</h2><span className="badge badge-info">{savedLegalCount} of 4 verified</span></div>
              <ul className="prm-legal">
                {LEGAL_ITEMS.map((item) => {
                  const saved = d.legal.find((l) => l.item === item)!;
                  return (
                    <li key={item}>
                      <label className="check"><input type="checkbox" disabled={!d.can.legal} checked={legal[item].verified}
                        onChange={(e) => { setLegal({ ...legal, [item]: { ...legal[item], verified: e.target.checked } }); setLegalDirty(true); }} />
                        <span><b>{LEGAL_LABEL[item][0]}</b><br /><span className="help">{LEGAL_LABEL[item][1]}</span></span></label>
                      {d.can.legal ? <input className="input" aria-label={`Note for ${LEGAL_LABEL[item][0]}`} placeholder="Note (optional)" maxLength={500} value={legal[item].note}
                        onChange={(e) => { setLegal({ ...legal, [item]: { ...legal[item], note: e.target.value } }); setLegalDirty(true); }} />
                        : saved.note && <span className="help">{saved.note}</span>}
                      {saved.checkedBy && <span className="help">{saved.verified ? 'Verified' : 'Marked not verified'} by {saved.checkedBy}, {saved.checkedAt ? when(saved.checkedAt) : ''}</span>}
                    </li>
                  );
                })}
              </ul>
              {d.can.legal ? (
                <>
                  <div className="field"><label className="label" htmlFor="l-note">Legal note (SGK only)</label>
                    <textarea id="l-note" className="input" maxLength={1000} value={legalNote} onChange={(e) => { setLegalNote(e.target.value); setLegalDirty(true); }} /></div>
                  <button className={`btn ${legalDirty ? 'btn-primary' : 'btn-outline'}`} onClick={saveLegal} disabled={!legalDirty}>
                    {legalDirty ? 'Save checklist' : d.legal.some((l) => l.checkedBy) ? '✓ Saved' : 'Save checklist'}</button>
                </>
              ) : d.legalNote && <p className="body-sm">{d.legalNote}</p>}
            </section>
          )}

          {d.can.legal && (
            <Decision title="Legal decision" onSend={decide('legal-decision', {
              FINAL_APPROVAL: 'Sent for final approval.', CHANGES: 'Sent back to the partner for changes.', REJECT: 'Deal rejected.',
            })} note={legalDirty ? 'Save the checklist first.' : undefined} options={[
              { value: 'FINAL_APPROVAL', label: 'Send for final approval', tone: 'primary', commentOptional: true, disabled: savedLegalCount < 4 || legalDirty ? 'all 4 items must be verified and saved' : undefined },
              { value: 'CHANGES', label: 'Request changes', tone: 'outline' },
              { value: 'REJECT', label: 'Reject', tone: 'danger' },
            ]} />
          )}

          {d.can.legal && (
            <section className="panel form">
              <h2 className="section-title">Legal comments</h2>
              <p className="help">The partner sees these comments on their project.</p>
              <ul className="history">{d.history.filter((h) => h.event === 'LEGAL_COMMENT').map((h, i) => <li key={i}><b>{h.by}</b><p className="body-sm">{h.comment}</p><time>{when(h.at)}</time></li>)}</ul>
              <textarea className="input" aria-label="New comment" maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="e.g. Please share the 1985 sale deed" />
              <button className="btn btn-outline btn-sm" disabled={!comment.trim()} onClick={postComment}>Send comment</button>
            </section>
          )}
          <section className="panel">
            <h2 className="section-title">Activities</h2>
            <ul className="history prm-timeline">
              {[...d.history].reverse().map((h, i) => (
                <li key={i}>
                  <time>{when(h.at)}</time>
                  <div>
                    <b>{h.by}</b> · {EVENT_LABEL[h.event] ?? h.event}{h.partnerVisible ? '' : <span className="help"> · SGK only</span>}
                    {h.comment && <p className="body-sm">{h.comment}</p>}
                    {h.attachmentId && <button className="link" onClick={() => setViewing({ id: h.attachmentId!, name: '', label: 'Attachment' })}>Attachment</button>}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <div className="prm-list">
          {d.can.internalDecision && (
            <Decision title="Internal review" onSend={decide('internal-decision', {
              APPROVE: gpi ? 'Approved and sent for final approval.' : 'Approved and sent to Legal.', CHANGES: 'Sent back to the partner for changes.', REJECT: 'Deal rejected.',
            })} options={[
              { value: 'APPROVE', label: gpi ? 'Approve and send for final approval' : 'Approve and send to Legal', tone: 'primary', disabled: kycDone ? undefined : gpi ? "verify every co-investor's KYC first" : 'verify the owner KYC first' },
              { value: 'CHANGES', label: 'Request changes', tone: 'outline' },
              { value: 'REJECT', label: 'Reject', tone: 'danger' },
            ]} />
          )}

          <StaffStagesCard id={d.id} d={d} dealType={d.dealType} onOpen={(f) => setViewing(f)} run={run} />
          <section className="panel">
            <h2 className="section-title">Growth Partner</h2>
            <dl className="kvs prm-kvs-1">
              <div><dt>Name</dt><dd>{d.partner.name}</dd></div>
              <div><dt>GP ID</dt><dd>{d.partner.gpId ? <Link className="link" href={`/admin/partners/${d.partner.id}`}>{d.partner.gpId}</Link> : '—'}</dd></div>
              <div><dt>Mobile</dt><dd>{d.partner.mobile}</dd></div>
              <div><dt>Email</dt><dd>{d.partner.email}</dd></div>
              <div><dt>Projects sent</dt><dd>{d.partner.dealsSent}</dd></div>
            </dl>
          </section>
          {d.can.coordinate && <CoordinateBox dealId={d.id} onDone={load} />}
        </div>
      </div>
      {viewing && <FileViewer file={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

export default function Page() {
  return <AdminShell need="prm.view">{(me) => <DealReview permissions={me.permissions} name={me.fullName} />}</AdminShell>;
}
