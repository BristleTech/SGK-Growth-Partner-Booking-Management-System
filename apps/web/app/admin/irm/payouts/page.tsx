'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../../components/AdminShell';
import { Field, FormModal, IrmTabs, IrmViewOnly, MODES, errFields, errText, todayYmd } from '../../../../components/IrmStaff';
import { TableScroll } from '../../../../components/TableScroll';
import { api, apiForm } from '../../../../lib/api';
import { ReturnStatus, day, inr, returnBadge, returnTitle } from '../../../../lib/irm';
import { downloadPdf } from '../../../../components/InvestorParts';
import { inrShort } from '../../../../lib/prm';
import { exportDocument, exportedAt } from '../../../../lib/report-export';

interface Row {
  holdingId: string; investorId: string; investorName: string; dealId: string; dealCode: string | null; projectId: string; projectName: string;
  returnId: string; yearNo: number; rowType: 'RETURN' | 'PRINCIPAL' | 'REFUND'; rowLabel: string; dueDate: string; part: number; settled: number; balance: number;
  status: ReturnStatus; statusLabel: string; daysOverdue: number; holdReason: string | null; bankHold: boolean; bankVerified: boolean;
  payouts: Array<{ id: string; gross: number; tds: number; net: number; paidOn: string; utr: string; legacy: boolean }>;
  bankStatus: 'VERIFIED' | 'PENDING' | 'REJECTED' | 'NONE';
  /** Only for staff who record payouts: where the money goes (masked account). */
  destination: { holderName: string; accountMasked: string; ifsc: string; bankName: string | null; verifiedAt: string | null } | null;
}
const BANK_STATE: Record<Row['bankStatus'], [string, string]> = {
  VERIFIED: ['Verified', 'badge-ok'], PENDING: ['Waiting for check', 'badge-pending'], REJECTED: ['Rejected', 'badge-bad'], NONE: ['Not added', 'badge-neutral'],
};
interface Data {
  today: string; tdsPercent: number; graceDays: number;
  summary: { dueSoon: number; due: number; overdue: number; overdueCount: number; onHold: number; paidThisMonth: number };
  projects: Array<{ id: string; name: string }>; items: Row[];
}
type Dialog = { kind: 'PAY' | 'HOLD' | 'REVERSE'; row: Row } | null;
const STATUS: Array<[string, string]> = [['OPEN', 'Open'], ['OVERDUE', 'Overdue'], ['DUE', 'Due'], ['DUE_SOON', 'Due soon'], ['ON_HOLD', 'On hold'], ['PART_SETTLED', 'Part paid'], ['UPCOMING', 'Upcoming'], ['SETTLED', 'Settled'], ['', 'All']];
const round2 = (n: number) => Math.round(n * 100) / 100;

function RowDialog({ d, tdsDefault, onClose, onDone }: { d: NonNullable<Dialog>; tdsDefault: number; onClose: () => void; onDone: () => void }) {
  const r = d.row;
  const [gross, setGross] = useState(String(r.balance || ''));
  const [tdsPercent, setTdsPercent] = useState(String(r.rowType === 'RETURN' ? tdsDefault : 0));
  const [paidOn, setPaidOn] = useState(todayYmd());
  const [mode, setMode] = useState('NEFT');
  const [utr, setUtr] = useState('');
  const [receipt, setReceipt] = useState<File | null>(null);
  const live = r.payouts.filter((p) => !p.legacy);
  const [payoutId, setPayoutId] = useState(live[live.length - 1]?.id ?? '');
  const [reason, setReason] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const line = `${r.investorName} · ${r.projectName} · ${returnTitle(r)} · due ${inr(r.balance)} on ${day(r.dueDate)}`;
  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null); setFields({});
    try { await fn(); onDone(); } catch (e) { const f = errFields(e); setFields(f); if (!Object.keys(f).length) setError(errText(e)); } finally { setBusy(false); }
  }
  const g = Number(gross.replace(/,/g, '')) || 0;
  const tds = round2((g * (Number(tdsPercent) || 0)) / 100);

  if (d.kind === 'PAY') {
    return (
      <FormModal title={`Record payout · ${r.investorName}`} line={line} error={error} busy={busy} submitLabel="Save payout" onCancel={onClose}
        onSubmit={() => run(() => {
          const f = new FormData();
          Object.entries({ gross, tdsPercent, paidOn, mode, utr }).forEach(([k, v]) => f.append(k, v));
          if (receipt) f.append('receipt', receipt);
          return apiForm(`/irm/admin/holdings/${r.holdingId}/returns/${r.returnId}/payouts`, f);
        })}>
        {!r.bankVerified && <div className="banner banner-error">This investor has no verified bank account yet. The payout will be refused until Bank checks verifies it.</div>}
        {r.destination && (
          <dl className="inv-dl irm-dl">
            <dt>Pay to</dt><dd>{r.destination.holderName}</dd>
            <dt>Account</dt><dd>{r.destination.accountMasked}{r.destination.bankName ? ` · ${r.destination.bankName}` : ''}</dd>
            <dt>IFSC</dt><dd>{r.destination.ifsc}</dd>
            <dt>Bank check</dt><dd>{r.destination.verifiedAt ? `Verified ${day(r.destination.verifiedAt)}` : BANK_STATE[r.bankStatus][0]}</dd>
          </dl>
        )}
        <div className="irm-grid2">
          <Field id="gross" label="Gross amount (₹)" error={fields.gross}><input id="gross" className="input" inputMode="decimal" value={gross} onChange={(e) => setGross(e.target.value)} /></Field>
          <Field id="tdsPercent" label="TDS %" error={fields.tdsPercent}><input id="tdsPercent" className="input" inputMode="decimal" value={tdsPercent} onChange={(e) => setTdsPercent(e.target.value)} /></Field>
        </div>
        <p className="body-sm">TDS {inr(tds)} · <b>Net paid {inr(round2(g - tds))}</b></p>
        <div className="irm-grid2">
          <Field id="paidOn" label="Paid on" error={fields.paidOn}><input id="paidOn" type="date" className="input" max={todayYmd()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
          <Field id="mode" label="Mode" error={fields.mode}><select id="mode" className="input" value={mode} onChange={(e) => setMode(e.target.value)}>{MODES.map((m) => <option key={m}>{m}</option>)}</select></Field>
        </div>
        <Field id="utr" label="UTR" error={fields.utr}><input id="utr" className="input" value={utr} onChange={(e) => setUtr(e.target.value)} /></Field>
        <Field id="receipt" label="Bank receipt" optional error={fields.file}><input id="receipt" type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setReceipt(e.target.files?.[0] ?? null)} /></Field>
        <p className="caption">Paid to the investor&apos;s verified bank account; the account is saved with the payout.</p>
      </FormModal>
    );
  }
  if (d.kind === 'HOLD') {
    const on = !(r.status === 'ON_HOLD' && !r.bankHold);
    return (
      <FormModal title={on ? 'Put on hold' : 'Release the hold'} line={line} error={error} busy={busy} submitLabel={on ? 'Put on hold' : 'Release'} onCancel={onClose}
        onSubmit={() => run(() => api(`/irm/admin/holdings/${r.holdingId}/returns/${r.returnId}/hold`, { method: 'POST', body: { onHold: on, reason } }))}>
        <Field id="reason" label={on ? 'Why is it on hold? (the investor sees this)' : 'Note'} optional={!on} error={fields.reason}><textarea id="reason" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </FormModal>
    );
  }
  return (
    <FormModal title="Reverse a payout" line={line} error={error} busy={busy} danger submitLabel="Reverse payout" onCancel={onClose}
      onSubmit={() => run(() => api(`/irm/admin/payouts/${payoutId}/reverse`, { method: 'POST', body: { reason } }))}>
      <Field id="payoutId" label="Payout" error={fields.payoutId}>
        <select id="payoutId" className="input" value={payoutId} onChange={(e) => setPayoutId(e.target.value)}>
          {live.map((p) => <option key={p.id} value={p.id}>{inr(p.net)} net on {day(p.paidOn)} · UTR {p.utr}</option>)}
        </select>
      </Field>
      <Field id="reason" label="Why is it reversed?" error={fields.reason}><textarea id="reason" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <p className="caption">For a payout recorded by mistake or returned by the bank. The return shows as unpaid again.</p>
    </FormModal>
  );
}

/** A06 Payouts: returns SGK owes investors, and the record of what was paid. */
function Payouts({ permissions, name }: { permissions: string[]; name: string }) {
  const [status, setStatus] = useState('OPEN');
  const [projectId, setProjectId] = useState('');
  const [rowType, setRowType] = useState('');
  const [q, setQ] = useState('');
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const can = permissions.includes('irm.payout.record');

  const load = useCallback(() => {
    const p = new URLSearchParams({ ...(status ? { status } : {}), ...(projectId ? { projectId } : {}), ...(rowType ? { rowType } : {}), ...(q.trim() ? { q: q.trim() } : {}) });
    return api<Data>(`/irm/admin/payouts?${p}`).then((r) => { setD(r); setErr(''); }).catch((e) => setErr(errText(e)));
  }, [status, projectId, rowType, q]);
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load, q]);

  async function advice(id: string) {
    await downloadPdf(`/irm/admin/payouts/${id}/pdf`, 'SGK payout advice.pdf');
  }
  async function exportExcel() {
    const rows = d?.items ?? [];
    await exportDocument({
      title: 'IRM payouts', meta: [['Showing', STATUS.find(([k]) => k === status)?.[1] ?? 'All'], ['Exported by', name], ['Exported at', `${exportedAt()} IST`]],
      sections: [{ title: 'Returns', tables: [{ head: ['Investor', 'Investment', 'Project', 'Row', 'Due', 'Amount (₹)', 'Paid (₹)', 'Balance (₹)', 'Status', 'Bank'],
        rows: rows.map((r) => [r.investorName, r.dealCode, r.projectName, returnTitle(r), r.dueDate, r.part, r.settled, r.balance, r.statusLabel, BANK_STATE[r.bankStatus ?? 'NONE'][0]]) }] }],
    }, 'EXCEL', 'sgk-irm-payouts');
  }

  const rows = d?.items ?? [];
  return (
    <>
      <IrmTabs permissions={permissions} />
      <div className="prm-head">
        <div>
          <span className="eyebrow">Investor RM</span>
          <h1 className="h1">Payouts</h1>
          <p className="body-sm">Returns SGK owes investors. Overdue shows {d?.graceDays ?? 7} days after the due date.</p>
        </div>
        <button className="btn btn-outline btn-sm prm-export" disabled={!rows.length} onClick={exportExcel}>Export to Excel</button>
      </div>
      <IrmViewOnly permissions={permissions} />
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {done && <div className="banner banner-info" role="status">{done}</div>}
      {d && (
        <>
          <div className="kpis">
            <div className="kpi"><span>Due soon</span><b>{inrShort(d.summary.dueSoon)}</b></div>
            <div className="kpi"><span>Due</span><b>{inrShort(d.summary.due)}</b></div>
            <div className="kpi"><span>Overdue</span><b style={{ color: d.summary.overdue ? 'var(--status-error)' : undefined }}>{inrShort(d.summary.overdue)}</b><small>{d.summary.overdueCount} rows</small></div>
            <div className="kpi"><span>On hold</span><b>{d.summary.onHold}</b></div>
            <div className="kpi"><span>Paid this month (net)</span><b>{inrShort(d.summary.paidThisMonth)}</b></div>
          </div>
          <section className="panel">
            <div className="filters">
              <input className="input" type="search" placeholder="Search by investor or investment ID" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
              <select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>{STATUS.map(([k, l]) => <option key={k} value={k}>Status: {l}</option>)}</select>
              <select className="input" aria-label="Kind" value={rowType} onChange={(e) => setRowType(e.target.value)}>
                <option value="">Kind: All</option><option value="RETURN">Kind: Return</option><option value="PRINCIPAL">Kind: Principal</option><option value="REFUND">Kind: Refund</option>
              </select>
              <select className="input" aria-label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">Project: All</option>{d.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            <TableScroll label="Returns">
              <table className="list">
                <thead><tr><th>Investor</th><th>Project · return</th><th>Amount</th><th>Due</th><th>Bank</th><th>Status</th><th>Paid</th><th /></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={`${r.holdingId}-${r.returnId}`}>
                      <td><Link className="link" href={`/admin/irm/investors/${r.investorId}`}>{r.investorName}</Link></td>
                      <td>{r.projectName} · {returnTitle(r)}<br /><small className="caption">{r.dealCode}</small></td>
                      <td>{inr(r.part)}{r.settled > 0 && r.balance > 0 ? <><br /><small className="caption">{inr(r.balance)} left</small></> : null}</td>
                      <td>{day(r.dueDate, true)}</td>
                      <td><span className={`badge ${BANK_STATE[r.bankStatus ?? 'NONE'][1]}`}>{BANK_STATE[r.bankStatus ?? 'NONE'][0]}</span></td>
                      <td><span className={returnBadge(r.status)}>{r.statusLabel}{r.status === 'OVERDUE' ? ` ${r.daysOverdue} days` : ''}</span>{r.holdReason ? <><br /><small className="caption">{r.holdReason}</small></> : null}</td>
                      <td>{r.payouts.map((p) => (
                        <div key={p.id}><small>{inr(p.net)} net · {day(p.paidOn, true)}{!p.legacy && <> · <button className="link" onClick={() => advice(p.id)}>Advice</button></>}</small></div>
                      ))}</td>
                      <td className="irm-actions">
                        {can && r.balance > 0 && r.status !== 'ON_HOLD' && <button className="btn btn-primary btn-sm" onClick={() => setDialog({ kind: 'PAY', row: r })}>Record payout</button>}
                        {can && r.balance > 0 && !(r.status === 'ON_HOLD' && r.bankHold) && <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: 'HOLD', row: r })}>{r.status === 'ON_HOLD' ? 'Release hold' : 'Hold'}</button>}
                        {can && r.payouts.some((p) => !p.legacy) && <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: 'REVERSE', row: r })}>Reverse</button>}
                      </td>
                    </tr>
                  ))}
                  {rows.length === 0 && <tr><td colSpan={8} className="center" style={{ padding: 24 }}>Nothing here.</td></tr>}
                </tbody>
              </table>
            </TableScroll>
          </section>
        </>
      )}
      {dialog && d && <RowDialog d={dialog} tdsDefault={d.tdsPercent} onClose={() => setDialog(null)} onDone={() => { setDone('Saved.'); setDialog(null); load(); }} />}
    </>
  );
}

export default function Page() {
  return <AdminShell need="irm.view">{(me) => <Payouts permissions={me.permissions} name={me.fullName} />}</AdminShell>;
}
