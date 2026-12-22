'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { AdminShell } from '../../../../../components/AdminShell';
import { Field, FormModal, IrmTabs, errFields, errText } from '../../../../../components/IrmStaff';
import { OtpInput } from '../../../../../components/OtpInput';
import { downloadPdf } from '../../../../../components/InvestorParts';
import { TableScroll } from '../../../../../components/TableScroll';
import { api, apiForm } from '../../../../../lib/api';
import { BANK_LABEL, Bank, Ret, Stage, StaffRequestRow, Totals, bankBadge, day, inr, istTime, requestBadge, returnBadge, returnTitle, stageBadge } from '../../../../../lib/irm';

interface Holding {
  holdingId: string; dealId: string; dealCode: string | null; dealStatus: string; projectName: string; sharePercent: number; committed: number; gpName: string; gpCode: string | null;
  stages: Stage[]; returns: Ret[]; totals: Totals;
}
interface Detail {
  investor: { id: string; fullName: string; mobile: string; email: string; panMasked: string; status: string; whatsappOptIn: boolean; welcomeSentAt: string | null; createdAt: string };
  bank: Bank | null; holdings: Holding[]; totals: Totals;
  signIns: Array<{ at: string; lastUsedAt: string | null; endedAt: string | null; device: string | null }>;
  pendingContactChange: { id: string; mobile: string; email: string; reason: string | null; requestedAt: string } | null;
  activity: Array<{ action: string; at: string; by: string | null }>;
  nominees: Array<{ holdingId: string; dealCode: string | null; projectName: string; name: string | null; relation: string | null; mobile: string | null }>;
  can: { manage: boolean; recordPayment: boolean; recordPayout: boolean; changeDates: boolean; verifyBank: boolean };
}
const ACTION: Record<string, string> = {
  IRM_ACCOUNT_CREATED: 'Account opened', IRM_HOLDING_ADDED: 'Investment linked by PAN', IRM_WELCOME_SENT: 'Welcome sent', IRM_ACCOUNT_DEACTIVATED: 'Deactivated',
  IRM_ACCOUNT_REACTIVATED: 'Reactivated', IRM_CONTACT_CHANGE_REQUESTED: 'Contact change requested', IRM_CONTACT_CHANGED: 'Mobile / email changed',
  IRM_BANK_ADDED: 'Bank account added', IRM_BANK_CHANGED: 'Bank account changed', IRM_BANK_VERIFIED: 'Bank verified', IRM_BANK_REJECTED: 'Bank rejected',
  IRM_BANK_ACCOUNT_VIEWED: 'Full account number viewed', IRM_PAYMENT_REVERSED: 'Payment reversed', IRM_STAGE_EXTENDED: 'Last date extended', IRM_STAGE_DEFAULTED: 'Phase marked defaulted',
  IRM_PAYOUT_RECORDED: 'Payout recorded', IRM_PAYOUT_REVERSED: 'Payout reversed', IRM_RETURN_HELD: 'Return put on hold', IRM_RETURN_RELEASED: 'Hold released',
  IRM_WHATSAPP_CHOICE: 'WhatsApp choice changed', IRM_PAYMENT_RECEIVED: 'Payment recorded',
  IRM_REQUEST_RAISED: 'Request raised', IRM_NOMINEE_CLAIM_OPENED: 'Nominee claim opened',
};
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
type Dialog = 'STATUS' | 'CONTACT' | 'CONFIRM' | 'CLAIM' | null;

/** A07 Investor 360: who they are, every investment with its phases and returns, bank, sign-ins and history. */
function Investor360({ permissions }: { permissions: string[] }) {
  const { id } = useParams<{ id: string }>();
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [reason, setReason] = useState('');
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requests, setRequests] = useState<StaffRequestRow[]>([]);
  const [claim, setClaim] = useState<{ holdingId: string; nomineeName: string; nomineePan: string; nomineeMobile: string; nomineeEmail: string; note: string; certificate: File | null; kyc: File | null }>({ holdingId: '', nomineeName: '', nomineePan: '', nomineeMobile: '', nomineeEmail: '', note: '', certificate: null, kyc: null });
  const load = useCallback(() => {
    api<{ items: StaffRequestRow[] }>(`/irm/admin/requests?status=ALL&investorId=${id}`).then((r) => setRequests(r.items)).catch(() => undefined);
    return api<Detail>(`/irm/admin/investors/${id}`).then(setD).catch((e) => setErr(errText(e)));
  }, [id]);
  useEffect(() => { load(); }, [load]);

  function pickHolding(holdingId: string) {
    const n = d?.nominees.find((x) => x.holdingId === holdingId);
    setClaim((c) => ({ ...c, holdingId, nomineeName: c.nomineeName || n?.name || '', nomineeMobile: c.nomineeMobile || (n?.mobile ?? '').replace(/^\+91/, '') }));
  }
  function openClaim() {
    open('CLAIM');
    setClaim({ holdingId: '', nomineeName: '', nomineePan: '', nomineeMobile: '', nomineeEmail: '', note: '', certificate: null, kyc: null });
    if (d?.holdings.length === 1) pickHolding(d.holdings[0].holdingId);
  }
  function open(x: Dialog) { setDialog(x); setReason(''); setMobile(''); setEmail(''); setCode(''); setFields({}); setError(null); }
  async function run(fn: () => Promise<unknown>, msg: string) {
    setBusy(true); setError(null); setFields({});
    try { await fn(); setDialog(null); setDone(msg); load(); } catch (e) { const f = errFields(e); setFields(f); if (!Object.keys(f).length) setError(errText(e)); } finally { setBusy(false); }
  }
  async function welcome() {
    try { await api(`/irm/admin/investors/${id}/welcome`, { method: 'POST' }); setDone('Welcome message sent.'); load(); } catch (e) { setErr(errText(e)); }
  }

  if (err && !d) return <><IrmTabs permissions={permissions} /><div className="banner banner-error">{err}</div></>;
  if (!d) return <IrmTabs permissions={permissions} />;
  const i = d.investor;
  const active = i.status === 'ACTIVE';
  const overdueToThem = d.holdings.flatMap((h) => h.returns).filter((r) => r.status === 'OVERDUE').reduce((a, r) => a + r.balance, 0);
  return (
    <>
      <IrmTabs permissions={permissions} />
      <Link className="link" href="/admin/irm/investors">‹ Investors</Link>
      <div className="prm-head">
        <div className="irm-who">
          <span className="inv-avatar">{i.fullName.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()}</span>
          <div>
            <span className="eyebrow">Investor · since {new Date(i.createdAt).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })}</span>
            <h1 className="h1">{i.fullName} <span className={`badge ${active ? 'badge-ok' : 'badge-neutral'}`}>{active ? 'Active' : 'Deactivated'}</span></h1>
            <p className="body-sm">{i.mobile} · {i.email} · PAN {i.panMasked} · WhatsApp {i.whatsappOptIn ? 'on' : 'off'}</p>
          </div>
        </div>
        {d.can.manage && (
          <div className="irm-actions">
            {active && <button className="btn btn-outline btn-sm" onClick={welcome}>{i.welcomeSentAt ? 'Send welcome again' : 'Send welcome'}</button>}
            {active && <button className="btn btn-outline btn-sm" onClick={() => open(d.pendingContactChange ? 'CONFIRM' : 'CONTACT')}>{d.pendingContactChange ? 'Enter contact-change code' : 'Change email or mobile'}</button>}
            {d.holdings.length > 0 && <button className="btn btn-outline btn-sm" onClick={() => openClaim()}>Open nominee claim</button>}
            <button className={`btn btn-sm ${active ? 'btn-danger' : 'btn-primary'}`} onClick={() => open('STATUS')}>{active ? 'Deactivate' : 'Reactivate'}</button>
          </div>
        )}
      </div>
      {done && <div className="banner banner-info" role="status">{done}</div>}
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      <div className="kpis">
        <div className="kpi"><span>Committed</span><b>{inr(d.totals.committed)}</b><small>{d.holdings.length} investment{d.holdings.length === 1 ? '' : 's'}</small></div>
        <div className="kpi"><span>Paid</span><b>{inr(d.totals.paid)}</b></div>
        <div className="kpi"><span>Returns paid (gross)</span><b>{inr(d.totals.returnsSettled)}</b></div>
        <div className="kpi"><span>Overdue to them</span><b style={{ color: overdueToThem ? 'var(--status-error)' : undefined }}>{inr(overdueToThem)}</b></div>
      </div>

      {d.holdings.map((h) => (
        <section key={h.holdingId} className="panel">
          <div className="prm-head">
            <div>
              <h2 className="section-title"><Link className="link" href={`/admin/prm/deals/${h.dealId}`}>{h.dealCode}</Link> · {h.projectName}</h2>
              <p className="body-sm">Share {h.sharePercent}% · their part {inr(h.committed)} · via {h.gpName}{h.gpCode ? ` (${h.gpCode})` : ''}</p>
            </div>
          </div>
          <TableScroll label="Phases">
            <table className="list">
              <thead><tr><th>Phase</th><th>Their part</th><th>Received</th><th>Due / last date</th><th>Status</th><th>Payments</th></tr></thead>
              <tbody>
                {h.stages.map((s) => (
                  <tr key={s.stageNo}>
                    <td>Phase {s.stageNo} · {s.percent}%</td><td>{inr(s.part)}</td><td>{inr(s.received)}</td>
                    <td>{day(s.dueDate, true)} / {day(s.endDate, true)}{s.extended ? ' (extended)' : ''}</td>
                    <td><span className={stageBadge(s.status)}>{s.statusLabel}</span></td>
                    <td>{s.payments.map((p) => <div key={p.id}><small>{inr(p.amount)} · {day(p.paidOn, true)}{p.reference ? ` · ${p.reference}` : ''}</small></div>)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          {h.returns.length > 0 && (
            <TableScroll label="Returns">
              <table className="list">
                <thead><tr><th>Return</th><th>Amount</th><th>Due</th><th>Status</th><th>Payouts</th></tr></thead>
                <tbody>
                  {h.returns.map((r) => (
                    <tr key={r.id}>
                      <td>{returnTitle(r)}</td><td>{inr(r.part)}</td><td>{day(r.dueDate, true)}</td>
                      <td><span className={returnBadge(r.status)}>{r.statusLabel}</span>{r.holdReason ? <><br /><small className="caption">{r.holdReason}</small></> : null}</td>
                      <td>{r.payouts.map((p) => <div key={p.id}><small>{inr(p.net)} net · {day(p.paidOn, true)} · UTR {p.utr}</small></div>)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          )}
        </section>
      ))}

      <div className="irm-split">
        <section className="panel">
          <h2 className="section-title">Bank {d.bank && <span className={bankBadge(d.bank.status)}>{BANK_LABEL[d.bank.status]}</span>}</h2>
          {d.bank ? (
            <p className="body-sm">{d.bank.holderName} · {d.bank.accountMasked} · {d.bank.ifsc}{d.bank.verifiedAt ? ` · verified ${when(d.bank.verifiedAt)}` : ''}{d.bank.rejectReason ? ` · ${d.bank.rejectReason}` : ''}</p>
          ) : <p className="body-sm">Not added yet. The investor adds it in their portal.</p>}
          {d.bank?.status === 'PENDING' && d.can.verifyBank && <Link className="btn btn-outline btn-sm" href="/admin/irm/bank">Open Bank checks</Link>}
          <h2 className="section-title">Sign-ins</h2>
          {d.signIns.length ? d.signIns.map((s, k) => <p key={k} className="body-sm">{when(s.at)}{s.endedAt ? ' · ended' : ' · active'}{s.device ? ` · ${s.device}` : ''}</p>) : <p className="body-sm">Never signed in.</p>}
          <p className="caption">Investor Portal only. One phone at a time.</p>
          <StaffStatements investorId={id} />
        </section>
        <section className="panel">
          <h2 className="section-title">Nominee</h2>
          {d.nominees.map((n) => (
            <p key={n.holdingId} className="body-sm"><b>{n.projectName}{n.dealCode ? ` · ${n.dealCode}` : ''}:</b> {n.name ? `${n.name}${n.relation ? ` (${n.relation})` : ''}${n.mobile ? ` · ${n.mobile}` : ''}` : 'No nominee named'}</p>
          ))}
          {d.nominees.length === 0 && <p className="body-sm">No investments.</p>}
          <p className="caption">Named by the investor when the investment was made. A claim needs the death certificate and the nominee’s KYC.</p>
          <h2 className="section-title">Requests</h2>
          {requests.map((r) => (
            <p key={r.id} className="body-sm"><Link className="link" href={`/admin/irm/requests/${r.id}`}>{r.subject}</Link> · {r.kindLabel} · <span className={requestBadge(r.status)}>{r.statusLabel}</span> · {istTime(r.createdAt)}</p>
          ))}
          {requests.length === 0 && <p className="body-sm">No questions or requests.</p>}
        </section>
        <section className="panel">
          <h2 className="section-title">History</h2>
          {d.activity.map((a, k) => <p key={k} className="body-sm"><b>{when(a.at)}</b> · {ACTION[a.action] ?? a.action}{a.by ? ` · by ${a.by}` : ''}</p>)}
          {d.activity.length === 0 && <p className="body-sm">Nothing yet.</p>}
        </section>
      </div>

      {dialog === 'CLAIM' && (
        <FormModal title="Open nominee claim" line="Attach the death certificate and the nominee’s KYC. The claim opens In review; approving it in Requests moves the investment to the nominee."
          error={error} busy={busy} submitLabel="Open claim" onCancel={() => setDialog(null)}
          onSubmit={() => run(async () => {
            const f = new FormData();
            for (const k of ['holdingId', 'nomineeName', 'nomineePan', 'nomineeMobile', 'nomineeEmail', 'note'] as const) f.append(k, claim[k]);
            if (claim.certificate) f.append('certificate', claim.certificate);
            if (claim.kyc) f.append('kyc', claim.kyc);
            const r = await apiForm<{ id: string }>(`/irm/admin/investors/${id}/nominee-claim`, f);
            window.location.href = `/admin/irm/requests/${r.id}`;
          }, 'Claim opened.')}>
          <Field id="c-h" label="Investment" error={fields.holdingId}>
            <select id="c-h" className="input" value={claim.holdingId} onChange={(e) => pickHolding(e.target.value)}>
              <option value="">Choose</option>{d.holdings.map((h) => <option key={h.holdingId} value={h.holdingId}>{h.projectName}{h.dealCode ? ` · ${h.dealCode}` : ''}</option>)}
            </select>
          </Field>
          <Field id="c-n" label="Nominee’s full name" error={fields.nomineeName}><input id="c-n" className="input" maxLength={120} value={claim.nomineeName} onChange={(e) => setClaim({ ...claim, nomineeName: e.target.value })} /></Field>
          <Field id="c-p" label="Nominee’s PAN" error={fields.nomineePan}><input id="c-p" className="input" maxLength={10} value={claim.nomineePan} onChange={(e) => setClaim({ ...claim, nomineePan: e.target.value.toUpperCase() })} /></Field>
          <Field id="c-m" label="Nominee’s mobile" error={fields.nomineeMobile}><input id="c-m" className="input" inputMode="numeric" maxLength={14} value={claim.nomineeMobile} onChange={(e) => setClaim({ ...claim, nomineeMobile: e.target.value })} /></Field>
          <Field id="c-e" label="Nominee’s email" error={fields.nomineeEmail}><input id="c-e" className="input" type="email" value={claim.nomineeEmail} onChange={(e) => setClaim({ ...claim, nomineeEmail: e.target.value })} /></Field>
          <Field id="c-c" label="Death certificate (PDF, JPEG or PNG)" error={fields.certificate}><input id="c-c" className="input" type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setClaim({ ...claim, certificate: e.target.files?.[0] ?? null })} /></Field>
          <Field id="c-k" label="Nominee’s KYC (PAN or Aadhaar)" error={fields.kyc}><input id="c-k" className="input" type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setClaim({ ...claim, kyc: e.target.files?.[0] ?? null })} /></Field>
          <Field id="c-note" label="Note" optional error={fields.note}><textarea id="c-note" className="input" maxLength={2000} value={claim.note} onChange={(e) => setClaim({ ...claim, note: e.target.value })} /></Field>
        </FormModal>
      )}
      {dialog === 'STATUS' && (
        <FormModal title={active ? `Deactivate ${i.fullName}?` : `Reactivate ${i.fullName}?`} line={active ? 'They are signed out at once and cannot sign in. Their investments and payments are not changed.' : 'They can sign in again.'}
          error={error} busy={busy} danger={active} submitLabel={active ? 'Deactivate' : 'Reactivate'} onCancel={() => setDialog(null)}
          onSubmit={() => run(() => api(`/irm/admin/investors/${id}/status`, { method: 'POST', body: { active: !active, reason } }), active ? 'Deactivated.' : 'Reactivated.')}>
          <Field id="reason" label="Reason" error={fields.reason}><textarea id="reason" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </FormModal>
      )}
      {dialog === 'CONTACT' && (
        <FormModal title="Change email or mobile" line="A code goes to the new email. The change is made once you enter the code the investor reads out to you." error={error} busy={busy} submitLabel="Send code"
          onCancel={() => setDialog(null)}
          onSubmit={() => run(() => api(`/irm/admin/investors/${id}/contact-change`, { method: 'POST', body: { mobile: mobile || undefined, email: email || undefined, reason } }), 'Code sent to the new email. Enter it with “Enter contact-change code”.')}>
          <Field id="mobile" label="New mobile" optional error={fields.mobile}><input id="mobile" className="input" inputMode="numeric" value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder={i.mobile} /></Field>
          <Field id="email" label="New email" optional error={fields.email}><input id="email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={i.email} /></Field>
          <Field id="reason" label="Reason" error={fields.reason}><textarea id="reason" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        </FormModal>
      )}
      {dialog === 'CONFIRM' && d.pendingContactChange && (
        <FormModal title="Enter the contact-change code" line={`New mobile ${d.pendingContactChange.mobile} · new email ${d.pendingContactChange.email}. Ask the investor for the code sent to the new email.`}
          error={error} busy={busy} submitLabel="Apply change" onCancel={() => setDialog(null)}
          onSubmit={() => run(() => api(`/irm/admin/investors/${id}/contact-change/${d.pendingContactChange!.id}/confirm`, { method: 'POST', body: { code } }), 'Contact details changed. The investor was signed out.')}>
          <OtpInput value={code} onChange={setCode} label="Code" />
          {fields.code && <span className="error" role="alert">{fields.code}</span>}
          <button type="button" className="link" onClick={() => open('CONTACT')}>Send a new code instead</button>
        </FormModal>
      )}
    </>
  );
}

/** Yearly statements (the same PDF the investor downloads). */
function StaffStatements({ investorId }: { investorId: string }) {
  const [years, setYears] = useState<string[]>([]);
  useEffect(() => { api<{ years: string[] }>(`/irm/admin/investors/${investorId}/statements`).then((r) => setYears(r.years)).catch(() => undefined); }, [investorId]);
  return (
    <>
      <h2 className="section-title">Yearly statements</h2>
      {years.length ? <p className="body-sm">{years.map((fy, i) => <span key={fy}>{i ? ' · ' : ''}<button type="button" className="link" onClick={() => downloadPdf(`/irm/admin/investors/${investorId}/statements/${fy}`, `SGK statement FY ${fy}.pdf`)}>FY {fy}</button></span>)}</p>
        : <p className="body-sm">None yet.</p>}
    </>
  );
}

export default function Page() {
  return <AdminShell need="irm.view">{(me) => <Investor360 permissions={me.permissions} />}</AdminShell>;
}
