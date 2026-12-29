'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../../components/AdminShell';
import { Field, FormModal, IrmTabs, IrmViewOnly, MODES, errFields, errText, todayYmd } from '../../../../components/IrmStaff';
import { TableScroll } from '../../../../components/TableScroll';
import { api, apiForm } from '../../../../lib/api';
import { StageStatus, day, inr, stageBadge } from '../../../../lib/irm';
import { inrShort } from '../../../../lib/prm';
import { exportDocument, exportedAt } from '../../../../lib/report-export';

interface Row {
  holdingId: string; investorId: string; investorName: string; dealId: string; dealCode: string | null; projectId: string; projectName: string; gpName: string;
  stageNo: number; part: number; received: number; balance: number; dueDate: string; endDate: string; extended: boolean; dueMoved: boolean;
  status: StageStatus; statusLabel: string; daysOverdue: number; lastRemindedOn: string | null;
  payments: Array<{ id: string; amount: number; paidOn: string; mode: string; reference: string | null }>;
}
interface Data {
  today: string; atRiskDays: number;
  summary: { dueNow: number; dueNowInvestors: number; overdue: number; overdueCount: number; overdueInvestors: number; atRisk: number; atRiskInvestors: number; defaulted: number; receivedThisMonth: number };
  projects: Array<{ id: string; name: string }>; items: Row[];
}
const people = (n: number) => `${n} investor${n === 1 ? '' : 's'}`;
type Dialog = { kind: 'PAY' | 'REVERSE' | 'EXTEND' | 'DEFAULT'; row: Row } | null;

const STATUS: Array<[string, string]> = [['OPEN', 'Open (due, part paid, overdue)'], ['OVERDUE', 'Overdue'], ['DUE', 'Due'], ['PART_PAID', 'Part paid'], ['UPCOMING', 'Upcoming'], ['PAID', 'Paid'], ['DEFAULTED', 'Defaulted'], ['', 'All']];

/** The dialogs of a Collections row: record a payment, reverse one, move the last date, mark defaulted. */
function RowDialog({ d, onClose, onDone }: { d: NonNullable<Dialog>; onClose: () => void; onDone: () => void }) {
  const r = d.row;
  const [amount, setAmount] = useState(String(r.balance || ''));
  const [paidOn, setPaidOn] = useState(todayYmd());
  const [mode, setMode] = useState('NEFT');
  const [reference, setReference] = useState('');
  const [receipt, setReceipt] = useState<File | null>(null);
  const [eventId, setEventId] = useState(r.payments[r.payments.length - 1]?.id ?? '');
  const [newDueDate, setNewDueDate] = useState(r.dueDate);
  const [newEndDate, setNewEndDate] = useState(r.endDate);
  const [reason, setReason] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const line = `${r.investorName} · ${r.projectName} · phase ${r.stageNo} · their part ${inr(r.part)}, balance ${inr(r.balance)}`;

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null); setFields({});
    try { await fn(); onDone(); } catch (e) { const f = errFields(e); setFields(f); if (!Object.keys(f).length) setError(errText(e)); } finally { setBusy(false); }
  }

  if (d.kind === 'PAY') {
    return (
      <FormModal title="Record payment" line={line} error={error} busy={busy} submitLabel="Save payment" onCancel={onClose}
        onSubmit={() => run(() => {
          const f = new FormData();
          Object.entries({ stageNo: String(r.stageNo), amount, paidOn, mode, reference }).forEach(([k, v]) => f.append(k, v));
          if (receipt) f.append('receipt', receipt);
          return apiForm(`/irm/admin/holdings/${r.holdingId}/stage-payments`, f);
        })}>
        <Field id="amount" label="Amount received (₹)" error={fields.amount}><input id="amount" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field id="paidOn" label="Received on" error={fields.paidOn}><input id="paidOn" type="date" className="input" max={todayYmd()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
        <Field id="mode" label="Mode" error={fields.mode}><select id="mode" className="input" value={mode} onChange={(e) => setMode(e.target.value)}>{MODES.map((m) => <option key={m}>{m}</option>)}</select></Field>
        <Field id="reference" label="UTR / reference" optional error={fields.reference}><input id="reference" className="input" value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
        <Field id="receipt" label="Receipt (PDF or photo)" optional error={fields.file}><input id="receipt" type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setReceipt(e.target.files?.[0] ?? null)} /></Field>
        <p className="caption">The investor gets a message and sees this payment in their portal. Commission lines follow as in PRM.</p>
      </FormModal>
    );
  }
  if (d.kind === 'REVERSE') {
    return (
      <FormModal title="Reverse a payment" line={line} error={error} busy={busy} danger submitLabel="Reverse payment" onCancel={onClose}
        onSubmit={() => run(() => api(`/irm/admin/stage-payments/${eventId}/reverse`, { method: 'POST', body: { reason } }))}>
        <Field id="eventId" label="Payment" error={fields.eventId}>
          <select id="eventId" className="input" value={eventId} onChange={(e) => setEventId(e.target.value)}>
            {r.payments.map((p) => <option key={p.id} value={p.id}>{inr(p.amount)} on {day(p.paidOn)}{p.reference ? ` · ${p.reference}` : ''}</option>)}
          </select>
        </Field>
        <Field id="reason" label="Why is it reversed?" error={fields.reason}><textarea id="reason" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <p className="caption">Use this only for a payment recorded by mistake. Unpaid commission and landowner lines from it are removed; if one is already paid, the reversal is refused.</p>
      </FormModal>
    );
  }
  if (d.kind === 'EXTEND') {
    return (
      <FormModal title="Move the payment dates" line={line} error={error} busy={busy} submitLabel="Save new dates" onCancel={onClose}
        onSubmit={() => run(() => api(`/irm/admin/holdings/${r.holdingId}/stages/${r.stageNo}/extend`, { method: 'POST', body: { newDueDate, newEndDate, reason } }))}>
        <Field id="newDueDate" label="New due date" error={fields.newDueDate}><input id="newDueDate" type="date" className="input" value={newDueDate} onChange={(e) => setNewDueDate(e.target.value)} /></Field>
        <Field id="newEndDate" label="New last date" error={fields.newEndDate}><input id="newEndDate" type="date" className="input" min={newDueDate} value={newEndDate} onChange={(e) => setNewEndDate(e.target.value)} /></Field>
        <Field id="reason" label="Why?" error={fields.reason}><textarea id="reason" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <p className="caption">The investor and the Growth Partner are told the new dates, not the reason. To move a phase for the whole project, open the project on the Projects board.</p>
      </FormModal>
    );
  }
  return (
    <FormModal title="Mark as Defaulted" line={line} error={error} busy={busy} danger submitLabel="Mark Defaulted" onCancel={onClose}
      onSubmit={() => run(() => api(`/irm/admin/holdings/${r.holdingId}/stages/${r.stageNo}/default`, { method: 'POST', body: { reason } }))}>
      <Field id="reason" label="What was agreed?" error={fields.reason}><textarea id="reason" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <p className="caption">The phase stops showing as overdue. Payments can still be recorded against it later.</p>
    </FormModal>
  );
}

/** "Record payment" from the page header: choose the investment and phase first, then the same form as on a row. */
function PickRow({ onPick, onClose }: { onPick: (r: Row) => void; onClose: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<Data>('/irm/admin/collections?status=').then((x) => setRows(x.items.filter((r) => r.status !== 'PAID'))).catch((e) => setError(errText(e))); }, []);
  const keyOf = (r: Row) => `${r.holdingId}-${r.stageNo}`;
  return (
    <FormModal title="Record payment" line="Choose the investor's investment and phase." error={error} busy={!rows} submitLabel="Next"
      onCancel={onClose} onSubmit={() => { const r = rows?.find((x) => keyOf(x) === key); if (r) onPick(r); else setError('Choose the investment and phase'); }}>
      <Field id="pick" label="Investment and phase">
        <select id="pick" className="input" value={key} onChange={(e) => setKey(e.target.value)}>
          <option value="">{rows ? 'Choose' : 'Loading…'}</option>
          {(rows ?? []).map((r) => <option key={keyOf(r)} value={keyOf(r)}>{r.investorName} · {r.projectName}{r.dealCode ? ` (${r.dealCode})` : ''} · Phase {r.stageNo} · {inr(r.balance)} left · {r.statusLabel}</option>)}
        </select>
      </Field>
    </FormModal>
  );
}

/** A05 Collections: investor phase payments that are due or overdue. */
function Collections({ permissions, name }: { permissions: string[]; name: string }) {
  const [status, setStatus] = useState('OPEN');
  const [projectId, setProjectId] = useState('');
  const [q, setQ] = useState('');
  const [d, setD] = useState<Data | null>(null);
  const [atRiskDays, setAtRiskDays] = useState(30);
  const [err, setErr] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [picking, setPicking] = useState(false);
  const [done, setDone] = useState('');
  const canPay = permissions.includes('irm.payment.record');
  const canDates = permissions.includes('irm.dates.change');

  const load = useCallback(() => {
    const p = new URLSearchParams({ ...(status ? { status } : {}), ...(projectId ? { projectId } : {}), ...(q.trim() ? { q: q.trim() } : {}) });
    return api<Data>(`/irm/admin/collections?${p}`).then((r) => { setD(r); setErr(''); }).catch((e) => setErr(errText(e)));
  }, [status, projectId, q]);
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load, q]);
  useEffect(() => { if (d?.atRiskDays) setAtRiskDays(d.atRiskDays); }, [d?.atRiskDays]);

  async function remind(r: Row) {
    try {
      await api('/irm/admin/collections/remind', { method: 'POST', body: { holdingId: r.holdingId, stageNo: r.stageNo } });
      setDone(`Reminder sent to ${r.investorName}, with a copy to the Growth Partner.`); void load();
    } catch (e) { setErr(errText(e)); }
  }
  const rows = d?.items ?? [];
  const atRisk = rows.filter((r) => r.status === 'OVERDUE' && r.daysOverdue >= atRiskDays);

  async function exportExcel() {
    await exportDocument({
      title: 'IRM collections', meta: [['Showing', STATUS.find(([k]) => k === status)?.[1] ?? 'All'], ['Exported by', name], ['Exported at', `${exportedAt()} IST`]],
      sections: [{ title: 'Phase payments', tables: [{ head: ['Investor', 'Investment', 'Project', 'Phase', 'Their part (₹)', 'Paid (₹)', 'Balance (₹)', 'Last date', 'Status', 'Days overdue', 'Growth Partner'],
        rows: rows.map((r) => [r.investorName, r.dealCode, r.projectName, r.stageNo, r.part, r.received, r.balance, r.endDate, r.statusLabel, r.daysOverdue || null, r.gpName]) }] }],
    }, 'EXCEL', 'sgk-irm-collections');
  }

  return (
    <>
      <IrmTabs permissions={permissions} />
      <div className="prm-head">
        <div>
          <span className="eyebrow">Investor RM</span>
          <h1 className="h1">Collections</h1>
          <p className="body-sm">Investor phase payments that are due or overdue. Reminders are sent automatically.</p>
        </div>
        <div className="irm-actions prm-export">
          {canPay && <button className="btn btn-primary btn-sm" onClick={() => setPicking(true)}>Record payment</button>}
          <button className="btn btn-outline btn-sm" disabled={!rows.length} onClick={exportExcel}>Export to Excel</button>
        </div>
      </div>
      <IrmViewOnly permissions={permissions} />
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {done && <div className="banner banner-info" role="status">{done}</div>}
      {d && (
        <>
          <div className="kpis">
            <div className="kpi"><span>Due now</span><b>{inrShort(d.summary.dueNow)}</b><small>{people(d.summary.dueNowInvestors)}</small></div>
            <div className="kpi"><span>Overdue</span><b style={{ color: d.summary.overdue ? 'var(--status-error)' : undefined }}>{inrShort(d.summary.overdue)}</b><small>{people(d.summary.overdueInvestors)} · {d.summary.overdueCount} phase payment{d.summary.overdueCount === 1 ? '' : 's'}</small></div>
            <div className="kpi"><span>At risk ({atRiskDays}+ days)</span><b style={{ color: d.summary.atRisk ? 'var(--status-error)' : undefined }}>{inrShort(d.summary.atRisk)}</b><small>{people(d.summary.atRiskInvestors)}</small></div>
            <div className="kpi"><span>Defaulted</span><b>{inrShort(d.summary.defaulted)}</b></div>
            <div className="kpi"><span>Collected this month</span><b>{inrShort(d.summary.receivedThisMonth)}</b></div>
          </div>
          {atRisk.map((r) => (
            <div key={`${r.holdingId}-${r.stageNo}`} className="banner banner-warn irm-risk">
              <span><b>At risk:</b> {r.investorName}, {r.projectName} phase {r.stageNo}, {r.daysOverdue} days overdue ({inr(r.balance)}). Decide: move the dates, or mark Defaulted and agree next steps.</span>
              {canDates && <span className="irm-actions"><button className="btn btn-outline btn-sm" onClick={() => setDialog({ kind: 'EXTEND', row: r })}>Move dates</button><button className="btn btn-outline btn-sm" onClick={() => setDialog({ kind: 'DEFAULT', row: r })}>Mark Defaulted</button></span>}
            </div>
          ))}
          <section className="panel">
            <div className="filters">
              <input className="input" type="search" placeholder="Search by investor or investment ID" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
              <select className="input" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>{STATUS.map(([k, l]) => <option key={k} value={k}>Status: {l}</option>)}</select>
              <select className="input" aria-label="Project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">Project: All</option>{d.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            <TableScroll label="Phase payments">
              <table className="list">
                <thead><tr><th>Investor</th><th>Project · phase</th><th>Their part</th><th>Paid</th><th>Last date</th><th>Status</th><th>Growth Partner</th><th /></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={`${r.holdingId}-${r.stageNo}`}>
                      <td><Link className="link" href={`/admin/irm/investors/${r.investorId}`}>{r.investorName}</Link></td>
                      <td>{r.projectName} · Phase {r.stageNo}<br /><small className="caption">{r.dealCode}</small></td>
                      <td>{inr(r.part)}</td>
                      <td>{inr(r.received)}</td>
                      <td>{day(r.endDate, true)}{r.extended ? <><br /><small className="caption">moved</small></> : null}</td>
                      <td><span className={stageBadge(r.status)}>{r.statusLabel}{r.status === 'OVERDUE' ? ` ${r.daysOverdue} days` : ''}</span>{r.status === 'OVERDUE' && r.received > 0 && <> <span className={stageBadge('PART_PAID')}>Part paid</span></>}{r.lastRemindedOn && <><br /><small className="caption">reminded {day(r.lastRemindedOn, true)}</small></>}</td>
                      <td>{r.gpName}</td>
                      <td className="irm-actions">
                        {canPay && r.status !== 'PAID' && <button className="btn btn-primary btn-sm" onClick={() => setDialog({ kind: 'PAY', row: r })}>Record payment</button>}
                        {canPay && ['DUE', 'PART_PAID', 'OVERDUE'].includes(r.status) && <button className="btn btn-outline btn-sm" disabled={r.lastRemindedOn === d?.today} title={r.lastRemindedOn === d?.today ? 'Already reminded today' : undefined} onClick={() => remind(r)}>Remind now</button>}
                        {canPay && r.payments.length > 0 && <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: 'REVERSE', row: r })}>Reverse</button>}
                        {canDates && r.status !== 'PAID' && <button className="btn btn-ghost btn-sm" onClick={() => setDialog({ kind: 'EXTEND', row: r })}>Move dates</button>}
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
      {picking && <PickRow onClose={() => setPicking(false)} onPick={(r) => { setPicking(false); setDialog({ kind: 'PAY', row: r }); }} />}
      {dialog && <RowDialog d={dialog} onClose={() => setDialog(null)} onDone={() => { setDone('Saved.'); setDialog(null); load(); }} />}
    </>
  );
}

export default function Page() {
  return <AdminShell need="irm.view">{(me) => <Collections permissions={me.permissions} name={me.fullName} />}</AdminShell>;
}
