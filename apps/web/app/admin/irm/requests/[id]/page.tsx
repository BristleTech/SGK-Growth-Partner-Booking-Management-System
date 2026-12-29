'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { AdminShell } from '../../../../../components/AdminShell';
import { openFile } from '../../../../../components/InvestorParts';
import { FormModal, IrmTabs, IrmViewOnly, errFields, errText } from '../../../../../components/IrmStaff';
import { Thread } from '../../../../../components/IrmThread';
import { PageLoading } from '../../../../../components/PageLoading';
import { api } from '../../../../../lib/api';
import { StaffRequestDetail, istTime, requestBadge, requestClosed } from '../../../../../lib/irm';
import { BackLink } from '../../../../../components/BackLink';

type Decision = 'APPROVE' | 'DECLINE' | 'CLOSE';

/** A09 One request: the thread, a reply box, and the outcome (approve / decline, or close a question). */
function RequestDetail({ permissions }: { permissions: string[] }) {
  const { id } = useParams<{ id: string }>();
  const [r, setR] = useState<StaffRequestDetail | null>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [outcome, setOutcome] = useState('');
  const [dErr, setDErr] = useState<string | null>(null);
  const canManage = permissions.includes('irm.investor.manage');
  const load = useCallback(() => { api<StaffRequestDetail>(`/irm/admin/requests/${id}`).then(setR).catch((e) => setErr(errText(e))); }, [id]);
  useEffect(load, [load]);
  async function reply(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setErr('');
    try { await api(`/irm/admin/requests/${id}/messages`, { method: 'POST', body: { body: text } }); setText(''); setMsg('Reply sent. The investor gets it by email and in the app.'); load(); }
    catch (x) { setErr(errFields(x).body ?? errText(x)); } finally { setBusy(false); }
  }
  async function decide() {
    if (!decision) return;
    setBusy(true); setDErr(null);
    try {
      const res = await api<{ status: string; accountCreated?: boolean }>(`/irm/admin/requests/${id}/decision`, { method: 'POST', body: { decision, outcome } });
      setDecision(null); setOutcome('');
      setMsg(res.status === 'APPROVED' && r?.kind === 'NOMINEE_CLAIM' ? `Approved. The investment moved to the nominee${res.accountCreated ? ' and a new investor account was created (welcome sent)' : ''}.` : 'Outcome recorded. The investor is told.');
      load();
    } catch (x) { const f = errFields(x); setDErr(f.outcome ?? f.decision ?? f.nomineeMobile ?? f.nomineePan ?? errText(x)); } finally { setBusy(false); }
  }
  if (err && !r) return <div className="banner banner-error">{err}</div>;
  if (!r) return <PageLoading />;
  const closed = requestClosed(r.status);
  const label = decision === 'APPROVE' ? (r.kind === 'NOMINEE_CLAIM' ? 'Approve the claim' : 'Approve') : decision === 'DECLINE' ? 'Decline' : 'Close the question';
  return (
    <>
      <IrmTabs permissions={permissions} />
      <BackLink fallback="/admin/irm/requests">Back</BackLink>
      <div className="prm-head">
        <div>
          <span className="eyebrow">{r.kindLabel} · <Link className="link" href={`/admin/irm/investors/${r.investorId}`}>{r.investorName}</Link>{r.projectName ? ` · ${r.projectName}` : ''}</span>
          <h1 className="h1">{r.subject}</h1>
          <p className="body-sm">Raised by {r.openedBy} {istTime(r.createdAt)} · <span className={requestBadge(r.status)}>{r.statusLabel}</span></p>
        </div>
      </div>
      <IrmViewOnly permissions={permissions} />
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {msg && <div className="banner banner-info" role="status">{msg}</div>}
      <div className="irm-two">
        <section className="panel">
          <h2 className="section-title">Conversation</h2>
          <Thread opening={r.body} openedAt={r.createdAt} openedBy={r.openedBy === 'SGK' ? 'SGK' : r.investorName} thread={r.thread} staff />
          {canManage && !closed && r.kind !== 'NOMINEE_CLAIM' && (
            <form className="form" onSubmit={reply} noValidate style={{ marginTop: 16 }}>
              <div className="field">
                <label className="label" htmlFor="rq-ans">Reply to the investor</label>
                <textarea id="rq-ans" className="input" rows={4} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
              </div>
              <div className="row"><button className="btn btn-primary btn-sm" type="submit" disabled={busy || text.trim().length < 2}>Send reply</button></div>
            </form>
          )}
        </section>
        <aside className="panel">
          <h2 className="section-title">Outcome</h2>
          {r.outcome ? (
            <>
              <p><span className={requestBadge(r.status)}>{r.statusLabel}</span> {r.closedAt && <small className="caption">{istTime(r.closedAt)}{r.closedBy ? ` by ${r.closedBy}` : ''}</small>}</p>
              <p className="body-sm">{r.outcome}</p>
            </>
          ) : <p className="body-sm">{r.kind === 'QUESTION' ? 'Close the question once it is answered.' : r.kind === 'NOMINEE_CLAIM' ? 'Check the certificate and KYC, then approve to move the investment to the nominee.' : 'Approve or decline with the reason. No payment or return changes automatically; Accounts records any money step.'}</p>}
          {canManage && !closed && (
            <div className="irm-review-actions">
              {r.kind === 'QUESTION' ? <button className="btn btn-primary btn-sm" onClick={() => setDecision('CLOSE')}>Close question</button> : (
                <>
                  <button className="btn btn-primary btn-sm" onClick={() => setDecision('APPROVE')}>Approve</button>
                  <button className="btn btn-outline btn-sm" onClick={() => setDecision('DECLINE')}>Decline</button>
                </>
              )}
            </div>
          )}
          {r.nominee && (
            <>
              <h3 className="irm-h">Nominee</h3>
              <dl className="irm-dl">
                <dt>Name</dt><dd>{r.nominee.name}</dd>
                <dt>PAN</dt><dd>{r.nominee.panMasked ?? '—'}</dd>
                <dt>Mobile</dt><dd>{r.nominee.mobile}</dd>
                <dt>Email</dt><dd>{r.nominee.email}</dd>
              </dl>
              <div className="row">
                {r.files.certificate && canManage && <button className="btn btn-outline btn-sm" onClick={() => openFile(`/irm/admin/requests/${r.id}/files/certificate`)}>Death certificate</button>}
                {r.files.kyc && canManage && <button className="btn btn-outline btn-sm" onClick={() => openFile(`/irm/admin/requests/${r.id}/files/kyc`)}>Nominee KYC</button>}
              </div>
            </>
          )}
          <h3 className="irm-h">Investments</h3>
          <ul className="irm-plain">
            {r.holdings.map((h) => <li key={h.id}>{h.projectName}{h.dealCode ? ` · ${h.dealCode}` : ''} · {h.sharePercent}%{h.id === r.holdingId ? ' · this request' : ''}</li>)}
            {r.holdings.length === 0 && <li>No investments left on this account.</li>}
          </ul>
        </aside>
      </div>
      {decision && (
        <FormModal title={label} line={r.kind === 'NOMINEE_CLAIM' && decision === 'APPROVE' ? 'The investment moves to the nominee now. If the late investor has no other investment, their login closes.' : 'The investor sees this outcome and gets it by email.'}
          error={dErr} busy={busy} submitLabel={label} danger={decision === 'DECLINE'} onCancel={() => { setDecision(null); setDErr(null); }} onSubmit={decide}>
          <div className="field">
            <label className="label" htmlFor="rq-out">Outcome and reason<em aria-hidden="true">*</em></label>
            <textarea id="rq-out" className="input" rows={4} maxLength={500} value={outcome} onChange={(e) => setOutcome(e.target.value)} />
          </div>
        </FormModal>
      )}
    </>
  );
}

export default function Page() {
  return <AdminShell need="irm.view">{(me) => <RequestDetail permissions={me.permissions} />}</AdminShell>;
}
