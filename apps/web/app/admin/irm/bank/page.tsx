'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../../components/AdminShell';
import { Field, IrmTabs, errFields, errText } from '../../../../components/IrmStaff';
import { TableScroll } from '../../../../components/TableScroll';
import { api } from '../../../../lib/api';
import { Bank, day } from '../../../../lib/irm';

interface Row extends Bank {
  investorId: string; investorName: string; nextReturnDue: string | null;
  /** The investor replaced an earlier account. */
  changed?: boolean;
  /** Their next unsettled return and its state, e.g. "Overdue (on hold)". */
  nextReturn?: { dueDate: string; status: string; label: string } | null;
}
interface Full { accountNumber: string; proof: { url: string; mimeType: string } }

/** The check panel: the full account number and the proof (opening it is logged), then Verify or Reject. */
function Check({ r, onDone }: { r: Row; onDone: (msg: string) => void }) {
  const [full, setFull] = useState<Full | null>(null);
  const [reason, setReason] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ticks, setTicks] = useState([false, false]);
  async function reveal() {
    try { setFull(await api<Full>(`/irm/admin/bank/${r.investorId}/full`)); } catch (e) { setError(errText(e)); }
  }
  async function decide(decision: 'VERIFY' | 'REJECT') {
    setBusy(true); setError(null); setFields({});
    try {
      await api(`/irm/admin/bank/${r.investorId}/decision`, { method: 'POST', body: { decision, reason } });
      onDone(decision === 'VERIFY' ? `${r.investorName}'s account is verified.` : `${r.investorName} was asked to fix the bank details.`);
    } catch (e) { const f = errFields(e); setFields(f); if (!Object.keys(f).length) setError(errText(e)); } finally { setBusy(false); }
  }
  return (
    <section className="panel">
      <h2 className="section-title">{r.investorName}{r.changed ? <small className="caption"> · changed an earlier account</small> : null}</h2>
      <dl className="inv-dl irm-dl">
        <dt>Account holder</dt><dd>{r.holderName}</dd>
        <dt>Account number</dt><dd>{full ? full.accountNumber : r.accountMasked}</dd>
        <dt>IFSC</dt><dd>{r.ifsc}{r.bankName ? ` · ${r.bankName}` : ''}</dd>
      </dl>
      {!full
        ? <button className="btn btn-outline btn-sm" onClick={reveal}>Show full number and proof</button>
        : <a className="btn btn-outline btn-sm" href={full.proof.url} target="_blank" rel="noreferrer">Open the cheque / passbook proof</a>}
      <p className="caption">Opening the full number is recorded in the audit log.</p>
      {r.status === 'PENDING' && (
        <>
          <label className="inv-check"><input type="checkbox" checked={ticks[0]} onChange={(e) => setTicks([e.target.checked, ticks[1]])} /> <span>Name on cheque matches PAN name</span></label>
          <label className="inv-check"><input type="checkbox" checked={ticks[1]} onChange={(e) => setTicks([ticks[0], e.target.checked])} /> <span>Account number and IFSC match the proof</span></label>
          <Field id="reason" label="Reason (needed to reject; the investor sees it)" optional error={fields.reason}><textarea id="reason" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          {error && <span className="error" role="alert">{error}</span>}
          <div className="irm-actions">
            <button className="btn btn-primary btn-sm" disabled={busy || !full || !ticks[0] || !ticks[1]} onClick={() => decide('VERIFY')}>Verify</button>
            <button className="btn btn-danger btn-sm" disabled={busy} onClick={() => decide('REJECT')}>Reject</button>
          </div>
        </>
      )}
    </section>
  );
}

/** A08 Bank checks: investor bank accounts waiting for verification. Returns go only to a verified account. */
function BankChecks({ permissions }: { permissions: string[] }) {
  const [status, setStatus] = useState('PENDING');
  const [items, setItems] = useState<Row[] | null>(null);
  const [pick, setPick] = useState<Row | null>(null);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');
  const load = useCallback(() => api<{ items: Row[] }>(`/irm/admin/bank?status=${status}`).then((r) => { setItems(r.items); setErr(''); }).catch((e) => setErr(errText(e))), [status]);
  useEffect(() => { load(); setPick(null); }, [load]);
  return (
    <>
      <IrmTabs permissions={permissions} />
      <div className="prm-head">
        <div>
          <span className="eyebrow">Investor RM</span>
          <h1 className="h1">Bank checks</h1>
          <p className="body-sm">Investor bank accounts waiting for verification. Returns go only to a verified account.</p>
        </div>
      </div>
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {done && <div className="banner banner-info" role="status">{done}</div>}
      <div className="irm-split">
        <section className="panel">
          <div className="filters">
            <select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="PENDING">To check</option><option value="VERIFIED">Verified</option><option value="REJECTED">Rejected</option>
            </select>
          </div>
          <TableScroll label="Bank accounts">
            <table className="list">
              <thead><tr><th>Investor</th><th>Bank</th><th>Added</th><th>Next return</th></tr></thead>
              <tbody>
                {(items ?? []).map((r) => (
                  <tr key={r.investorId} className={pick?.investorId === r.investorId ? 'irm-picked' : ''}>
                    <td><button className="link" onClick={() => { setPick(r); setDone(''); }}>{r.investorName}</button>{r.changed && <small className="caption"> (changed)</small>}<br /><Link className="caption" href={`/admin/irm/investors/${r.investorId}`}>Investor 360</Link></td>
                    <td>{r.bankName ?? r.ifsc.slice(0, 4)} {r.accountMasked}</td>
                    <td>{r.submittedAt ? new Date(r.submittedAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' }) : '—'}</td>
                    <td>{r.nextReturn ? <>{day(r.nextReturn.dueDate, true)}<br /><small className={r.nextReturn.label.startsWith('Overdue') ? 'error' : 'caption'}>{r.nextReturn.label}</small></> : day(r.nextReturnDue, true)}</td>
                  </tr>
                ))}
                {items && items.length === 0 && <tr><td colSpan={4} className="center" style={{ padding: 24 }}>Nothing to check.</td></tr>}
              </tbody>
            </table>
          </TableScroll>
        </section>
        {pick ? <Check key={pick.investorId} r={pick} onDone={(m) => { setDone(m); setPick(null); load(); }} /> : <section className="panel"><p className="body-sm">Choose an account to check it.</p></section>}
      </div>
    </>
  );
}

export default function Page() {
  return <AdminShell need="irm.bank.verify">{(me) => <BankChecks permissions={me.permissions} />}</AdminShell>;
}
