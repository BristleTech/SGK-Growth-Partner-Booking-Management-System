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
import { BackLink } from '../../../../../components/BackLink';

interface Holding {
  holdingId: string; dealId: string; dealCode: string | null; dealStatus: string; projectName: string; sharePercent: number; committed: number; gpName: string; gpCode: string | null;
  stages: Stage[]; returns: Ret[]; totals: Totals;
}
interface Detail {
  investor: { id: string; fullName: string; mobile: string; email: string; panMasked: string; status: string; whatsappOptIn: boolean; welcomeSentAt: string | null; createdAt: string };
  bank: (Bank & { verifiedByName?: string | null }) | null; holdings: Holding[]; totals: Totals;
  signIns: Array<{ at: string; lastUsedAt: string | null; endedAt: string | null; device: string | null }>;
  pendingContactChange: { id: string; mobile: string; email: string; reason: string | null; requestedAt: string } | null;
  activity: Array<{ action: string; at: string; by: string | null; amount?: number | null; reference?: string | null; stageNo?: number | null }>;
  nominees: Array<{ holdingId: string; dealCode: string | null; projectName: string; name: string | null; relation: string | null; mobile: string | null }>;
  can: { manage: boolean; recordPayment: boolean; recordPayout: boolean; changeDates: boolean; verifyBank: boolean };
}
/** Every IRM action code the API writes (src/irm, src/jobs, PRM's IRM_PAYMENT_RECEIVED), as a short line for History. */
const ACTION: Record<string, string> = {
  IRM_ACCOUNT_CREATED: 'Account opened', IRM_HOLDING_ADDED: 'Investment linked by PAN', IRM_WELCOME_SENT: 'Welcome sent', IRM_ACCOUNT_DEACTIVATED: 'Deactivated',
  IRM_ACCOUNT_REACTIVATED: 'Reactivated', IRM_ACCOUNTS_SKIPPED: 'Investor accounts skipped', IRM_CONTACT_CHANGE: 'Contact change',
  IRM_CONTACT_CHANGE_REQUESTED: 'Contact change requested', IRM_CONTACT_CHANGED: 'Mobile / email changed',
  IRM_BANK_ADDED: 'Bank account added', IRM_BANK_CHANGED: 'Bank account changed', IRM_BANK_VERIFIED: 'Bank verified', IRM_BANK_REJECTED: 'Bank rejected',
  IRM_BANK_ACCOUNT_VIEWED: 'Full account number viewed', IRM_BANK_NEEDED: 'Reminder: add a bank account',
  IRM_PAYMENT_RECEIVED: 'Payment recorded', IRM_PAYMENT_REVERSED: 'Payment reversed',
  IRM_STAGE_EXTENDED: 'Payment dates moved', IRM_STAGE_DEFAULTED: 'Phase marked defaulted',
  IRM_STAGE_REMINDER: 'Phase payment reminder sent', IRM_STAGE_REMINDER_GP: 'Phase reminder copy to Growth Partner', IRM_STAGE_OVERDUE_ADMIN: 'Overdue phase flagged to Admin',
  IRM_PAYOUT_RECORDED: 'Payout recorded', IRM_PAYOUT_REVERSED: 'Payout reversed', IRM_RETURN_HELD: 'Return put on hold', IRM_RETURN_RELEASED: 'Hold released',
  IRM_RETURN_REMINDER: 'Return reminder sent', IRM_RETURNS_OVERDUE_LIST: 'Overdue returns list to Accounts', IRM_ACCOUNTS_WEEKLY: 'Weekly returns list to Accounts',
  IRM_HOLDING_COMPLETED: 'Investment completed', IRM_HOLDING_TO_NOMINEE: 'Investment moved to the nominee',
  IRM_WHATSAPP_CHOICE: 'WhatsApp choice changed', IRM_FILE_OPENED: 'Document opened',
  IRM_REQUEST_RAISED: 'Request raised', IRM_REQUEST_MESSAGE: 'Request message', IRM_REQUEST_ANSWERED: 'Request answered', IRM_REQUEST_OPEN: 'Request reopened',
  IRM_REQUEST_IN_REVIEW: 'Request in review', IRM_REQUEST_APPROVED: 'Request approved', IRM_REQUEST_DECLINED: 'Request declined', IRM_REQUEST_CLOSED: 'Request closed',
  IRM_NOMINEE_CLAIM_OPENED: 'Nominee claim opened',
  IRM_PROJECT_SET_UP: 'Project set up', IRM_PROJECT_SETTINGS_CHANGED: 'Project settings changed', IRM_SETTINGS_CHANGED: 'IRM settings changed',
  IRM_TEMPLATE_ADDED: 'Template added', IRM_TEMPLATE_CHANGED: 'Template changed',
  IRM_PHASE_ADDED: 'Phase added', IRM_PHASE_RENAMED: 'Phase renamed', IRM_PHASE_MOVED: 'Phase moved', IRM_PHASE_REMOVED: 'Phase removed',
  IRM_MILESTONE_ADDED: 'Milestone added', IRM_MILESTONE_CHANGED: 'Milestone changed', IRM_MILESTONE_MOVED: 'Milestone moved', IRM_MILESTONE_REMOVED: 'Milestone removed',
  IRM_MILESTONE_STATUS_CHANGED: 'Milestone status changed', IRM_MILESTONE_GATE_OVERRIDDEN: 'Milestone started before approval',
  IRM_DATES_PROPOSED: 'New dates proposed', IRM_DATES_ACCEPTED: 'New dates accepted', IRM_DATES_DECLINED: 'New dates declined',
  IRM_PM_ASSIGNED: 'Project Manager assigned', IRM_PM_REMOVED: 'Project Manager removed',
  IRM_APPROVAL_ADDED: 'Approval added', IRM_APPROVAL_CHANGED: 'Approval changed', IRM_APPROVAL_REMOVED: 'Approval removed', IRM_APPROVAL_LETTER_ADDED: 'Approval letter added',
  IRM_APPROVAL_LATE_ALERT: 'Approval late alert', IRM_APPROVAL_EXPIRY_ALERT: 'Approval ending alert',
  IRM_UPDATE_STARTED: 'Site update started', IRM_UPDATE_SUBMITTED: 'Site update sent for review', IRM_UPDATE_PUBLISHED: 'Site update published',
  IRM_UPDATE_AUTO_PUBLISHED: 'Site update published (no review)', IRM_UPDATE_SENT_BACK: 'Site update sent back', IRM_UPDATE_REJECTED: 'Site update rejected',
  IRM_EXCEPTION_ASKED: 'Proof exception asked', IRM_EXCEPTION_GRANTED: 'Proof exception granted', IRM_MEDIA_UPLOADED: 'Photo / video uploaded',
  IRM_MATERIAL_LOGGED: 'Material logged', IRM_MATERIAL_REMOVED: 'Material removed', IRM_QUALITY_RECORDED: 'Test result recorded', IRM_QUALITY_VISIBILITY: 'Test result visibility changed',
};
/** An unknown code still reads as words: IRM_SOME_THING → "Some thing". */
const actionLabel = (code: string) => ACTION[code] ?? (code.replace(/^IRM_/, '').toLowerCase().replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) || code);
/** A short device name from a sign-in's user-agent: "Chrome on Windows", "Safari on iPhone", "Android", else "Browser". */
function deviceLabel(ua: string | null): string {
  if (!ua) return 'Browser';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '';
  if (os === 'Android' && (!br || br === 'Chrome')) return br ? 'Chrome on Android' : 'Android';
  if (br && os) return `${br} on ${os}`;
  return os || br || 'Browser';
}
/** "What's next" for one investment: the next phase payment due, else the next return. */
function whatsNext(h: Holding): string {
  const st = h.stages.find((s) => s.status === 'OVERDUE') ?? h.stages.find((s) => s.status === 'DUE' || s.status === 'PART_PAID') ?? h.stages.find((s) => s.status === 'UPCOMING');
  if (st) return `Phase ${st.stageNo} ${st.status === 'OVERDUE' ? `overdue ${st.daysOverdue} days` : `due ${day(st.dueDate, true)}`} · ${inr(st.balance)} to pay`;
  const r = h.returns.find((x) => x.status === 'OVERDUE') ?? h.returns.find((x) => x.status !== 'SETTLED');
  if (r) return `${returnTitle(r)} ${r.status === 'OVERDUE' ? `overdue ${r.daysOverdue} days` : r.status === 'ON_HOLD' ? 'on hold' : `due ${day(r.dueDate, true)}`} · ${inr(r.balance)} to them`;
  return 'Nothing due. All phases paid and returns settled.';
}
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
  const overdueProjects = [...new Set(d.holdings.filter((h) => h.returns.some((r) => r.status === 'OVERDUE')).map((h) => h.projectName))];
  const payouts = d.holdings.flatMap((h) => h.returns.flatMap((r) => r.payouts));
  const returnsNet = Math.round(payouts.reduce((a, p) => a + p.net, 0) * 100) / 100;
  const returnsGross = Math.round(payouts.reduce((a, p) => a + p.gross, 0) * 100) / 100;
  return (
    <>
      <IrmTabs permissions={permissions} />
      <BackLink fallback="/admin/irm/investors">Investors</BackLink>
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
        <div className="kpi"><span>Returns paid</span><b>{inr(returnsNet)}</b><small>{inr(returnsNet)} net · {inr(returnsGross)} gross before TDS</small></div>
        <div className="kpi"><span>Overdue to them</span><b style={{ color: overdueToThem ? 'var(--status-error)' : undefined }}>{inr(overdueToThem)}</b><small>{overdueProjects.length ? overdueProjects.join(', ') : 'Nothing overdue'}</small></div>
      </div>

      {d.holdings.map((h) => (
        <section key={h.holdingId} className="panel">
          <div className="prm-head">
            <div>
              <h2 className="section-title"><Link className="link" href={`/admin/prm/deals/${h.dealId}`}>{h.dealCode}</Link> · {h.projectName}</h2>
              <p className="body-sm">Share {h.sharePercent}% · their part {inr(h.committed)} · via {h.gpName}{h.gpCode ? ` (${h.gpCode})` : ''}</p>
              <p className="body-sm"><b>What’s next:</b> {whatsNext(h)}</p>
            </div>
          </div>
          <TableScroll label="Phases">
            <table className="list">
              <thead><tr><th>Phase</th><th>Their part</th><th>Received</th><th>Due / last date</th><th>Status</th><th>Payments</th></tr></thead>
              <tbody>
                {h.stages.map((s) => (
                  <tr key={s.stageNo}>
                    <td>Phase {s.stageNo} · {s.percent}%</td><td>{inr(s.part)}</td><td>{inr(s.received)}</td>
                    <td>{day(s.dueDate, true)} / {day(s.endDate, true)}{s.extended || s.dueMoved ? ' (moved)' : ''}</td>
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
            <p className="body-sm">{d.bank.holderName} · {d.bank.accountMasked} · {d.bank.ifsc}{d.bank.rejectReason ? ` · ${d.bank.rejectReason}` : ''}</p>
          ) : <p className="body-sm">Not added yet. The investor adds it in their portal.</p>}
          {d.bank?.verifiedAt && <p className="caption">{d.bank.status === 'REJECTED' ? 'Rejected' : 'Verified'} by {d.bank.verifiedByName ?? 'SGK staff'}, {when(d.bank.verifiedAt)}</p>}
          {d.bank?.status === 'PENDING' && d.can.verifyBank && <Link className="btn btn-outline btn-sm" href="/admin/irm/bank">Open Bank checks</Link>}
          <h2 className="section-title">Sign-ins</h2>
          {d.signIns.length ? d.signIns.map((s, k) => <p key={k} className="body-sm">{when(s.at)}{s.endedAt ? ' · ended' : ' · active'} · <span title={s.device ?? undefined}>{deviceLabel(s.device)}</span></p>) : <p className="body-sm">Never signed in.</p>}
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
          {d.activity.map((a, k) => (
            <p key={k} className="body-sm"><b>{when(a.at)}</b> · {actionLabel(a.action)}{a.stageNo ? ` · phase ${a.stageNo}` : ''}{a.amount ? ` · ${inr(a.amount)}` : ''}{a.reference ? ` · UTR ${a.reference}` : ''}{a.by ? ` · by ${a.by}` : ''}</p>
          ))}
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
