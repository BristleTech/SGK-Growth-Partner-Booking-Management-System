'use client';
import { useCallback, useEffect, useState } from 'react';
import { AdminShell } from '../../../../components/AdminShell';
import { PrmStaffTabs } from '../../../../components/PrmTabs';
import { api } from '../../../../lib/api';
import { inr } from '../../../../lib/prm';
import { errorText, fmtDay, todayIst } from '../../../../lib/prm-closing';
import { ExportDoc, ExportFormat, Table, exportDocument, exportedAt } from '../../../../lib/report-export';

interface Report {
  from: string; to: string; type: 'GPL' | 'GPI' | null;
  kpis: { dealsSent: number; closed: number; pipelineValue: number; commissionDue: number; commissionPaid: number; returnsDue: number };
  pipeline: Array<{ status: string; label: string; gpl: number; gpi: number; value: number }>;
  ageing: Array<{ status: string; label: string; deals: number; openNow: number; avgDays: number; maxDays: number }>;
  partners: Array<{ gpId: string | null; name: string; gpl: number; gpi: number; closed: number; rejected: number; commissionNet: number }>;
  investments: Array<{ project: string; status: string; projectValue: number; committed: number; investments: number; open: number; received: number; tenureMonths: number }>;
  returns: Array<{ dealCode: string; project: string; yearNo: number; dueDate: string; amount: number; paid: boolean; paidOn: string | null; overdue: boolean }>;
  commissions: Array<{ dealCode: string; dealType: string; gpId: string | null; partnerName: string; stageNo: number | null; base: number; ratePercent: number; gross: number; tds: number; net: number; status: string; paidOn: string | null; closedOn: string | null }>;
}

/** The six PRM reports as tables, with PDF / Excel / Word export (same helper as the booking reports). */
function tables(r: Report): Array<{ key: string; title: string; who: string; about: string; table: Table }> {
  return [
    { key: 'pipeline', title: 'Pipeline', who: 'Management', about: 'Number and value of deals in each status', table: { head: ['Status', 'GPL', 'GPI', 'Value (₹)'], rows: r.pipeline.map((x) => [x.label, x.gpl, x.gpi, Math.round(x.value)]) } },
    { key: 'ageing', title: 'Review ageing', who: 'Internal, Legal', about: 'Deals waiting in internal or legal review, days waiting', table: { head: ['Step', 'Deals', 'Waiting now', 'Average days', 'Longest days'], rows: r.ageing.map((x) => [x.label, x.deals, x.openNow, x.avgDays, x.maxDays]) } },
    { key: 'partners', title: 'GP performance', who: 'Management', about: 'Per partner: submitted, closed, rejected, commission', table: { head: ['GP ID', 'Partner', 'GPL', 'GPI', 'Closed', 'Rejected', 'Commission net (₹)'], rows: r.partners.map((x) => [x.gpId, x.name, x.gpl, x.gpi, x.closed, x.rejected, x.commissionNet]) } },
    { key: 'investments', title: 'Investments', who: 'Accounts', about: 'Payment stages received vs pending, per project', table: { head: ['Project', 'Status', 'Value (₹)', 'Committed (₹)', 'Open (₹)', 'Investments', 'Received in period (₹)', 'Tenure (months)'], rows: r.investments.map((x) => [x.project, x.status, x.projectValue, x.committed, x.open, x.investments, x.received, x.tenureMonths]) } },
    { key: 'returns', title: 'ROI schedule', who: 'Accounts', about: 'Returns due in the period: paid, due and overdue', table: { head: ['Investment', 'Project', 'Year', 'Due date', 'Amount (₹)', 'Status'], rows: r.returns.map((x) => [x.dealCode, x.project, x.yearNo, fmtDay(x.dueDate), x.amount, x.paid ? `Paid ${fmtDay(x.paidOn)}` : x.overdue ? 'Overdue' : 'Due']) } },
    { key: 'commissions', title: 'Commission', who: 'Accounts', about: 'Gross, TDS and net per received phase payment, due and paid, per partner', table: { head: ['Deal', 'Type', 'GP ID', 'Partner', 'Phase', 'On (₹)', 'Rate %', 'Gross (₹)', 'TDS (₹)', 'Net (₹)', 'Status', 'Earned', 'Paid'], rows: r.commissions.map((x) => [x.dealCode, x.dealType, x.gpId, x.partnerName, x.stageNo ? `Phase ${x.stageNo}` : 'Whole deal', x.base, x.ratePercent, x.gross, x.tds, x.net, x.status, fmtDay(x.closedOn), fmtDay(x.paidOn)]) } },
  ];
}

type PipeRow = Report['pipeline'][number];

/**
 * Pipeline in workflow order: one horizontal stacked bar per status (land = slot 1 blue, investment = slot 2 orange;
 * colour follows the type, never the rank), count at the bar end, hover / focus tooltip with the split and value.
 * The Pipeline table below is the table view.
 */
function PipelineChart({ rows }: { rows: PipeRow[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...rows.map((r) => r.gpl + r.gpi));
  const hasGpl = rows.some((r) => r.gpl > 0);
  const hasGpi = rows.some((r) => r.gpi > 0);
  if (!rows.length) return <p className="help">No deals sent in this period.</p>;
  return (
    <figure className="prm-chart" aria-label="Deals by status, in workflow order">
      {hasGpl && hasGpi && (
        <div className="prm-legend"><span><i className="sw gpl" /> Land (GPL)</span><span><i className="sw gpi" /> Investment (GPI)</span></div>
      )}
      <div className="prm-bars" onMouseLeave={() => setHover(null)}>
        {rows.map((r, i) => {
          const n = r.gpl + r.gpi;
          return (
            <div key={r.status} className={`prm-bar-row${hover === i ? ' on' : ''}`} tabIndex={0} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
              aria-label={`${r.label}: ${n} deal${n === 1 ? '' : 's'} (${r.gpl} land, ${r.gpi} investment), value ${inr(r.value)}`}>
              <span className="prm-bar-label">{r.label}</span>
              <span className="prm-bar-track">
                <span className="prm-bar-fill" style={{ width: `${(n / max) * 100}%` }}>
                  {r.gpl > 0 && <span className="seg gpl" style={{ flexGrow: r.gpl }} />}
                  {r.gpi > 0 && <span className="seg gpi" style={{ flexGrow: r.gpi }} />}
                </span>
                <span className="prm-bar-n">{n}</span>
              </span>
              {hover === i && (
                <span className="prm-tip" role="tooltip">
                  <b>{r.label}</b>
                  {hasGpl && <span><i className="sw gpl" /> Land {r.gpl}</span>}
                  {hasGpi && <span><i className="sw gpi" /> Investment {r.gpi}</span>}
                  <span>Value {inr(r.value)}</span>
                </span>
              )}
            </div>
          );
        })}
      </div>
    </figure>
  );
}

function Reports({ permissions, name }: { permissions: string[]; name: string }) {
  const [from, setFrom] = useState(`${todayIst().slice(0, 4)}-01-01`);
  const [to, setTo] = useState(todayIst());
  const [r, setR] = useState<Report | null>(null);
  const [show, setShow] = useState<string | null>(null);
  const [type, setType] = useState('');
  const [err, setErr] = useState('');
  const allowed = permissions.includes('prm.reports');
  const load = useCallback(() => { setErr(''); api<Report>(`/prm/admin/reports?from=${from}&to=${to}${type ? `&type=${type}` : ''}`).then(setR).catch((e) => setErr(errorText(e, 'Could not load the reports.'))); }, [from, to, type]);
  useEffect(() => { if (allowed) load(); }, [allowed, load]);

  async function exportAll(format: ExportFormat) {
    if (!r) return;
    const doc: ExportDoc = {
      title: 'GP PRM reports',
      meta: [['Period', `${fmtDay(r.from)} to ${fmtDay(r.to)}`], ['Type', r.type === 'GPL' ? 'Land (GPL)' : r.type === 'GPI' ? 'Investment (GPI)' : 'All'], ['Exported by', name], ['Exported at', `${exportedAt()} IST`]],
      sections: [
        { title: 'Summary', kpis: [['Deals sent', r.kpis.dealsSent], ['Closed', r.kpis.closed], ['Pipeline value (₹)', Math.round(r.kpis.pipelineValue)], ['Commission due (₹)', r.kpis.commissionDue], ['Commission paid (₹)', r.kpis.commissionPaid], ['Returns due (₹)', r.kpis.returnsDue]], tables: [] },
        ...tables(r).map((t) => ({ title: t.title, tables: [t.table] })),
      ],
    };
    await exportDocument(doc, format, `sgk-prm-reports-${r.type ? `${r.type.toLowerCase()}-` : ''}${r.from}-to-${r.to}`);
  }

  /** One report card's Excel: the same table as "Open", with the period and type on top. */
  async function exportOne(x: ReturnType<typeof tables>[number]) {
    if (!r) return;
    await exportDocument({
      title: `GP PRM: ${x.title}`,
      meta: [['Period', `${fmtDay(r.from)} to ${fmtDay(r.to)}`], ['Type', r.type === 'GPL' ? 'Land (GPL)' : r.type === 'GPI' ? 'Investment (GPI)' : 'All'], ['Exported by', name], ['Exported at', `${exportedAt()} IST`]],
      sections: [{ title: x.title, tables: [x.table] }],
    }, 'EXCEL', `sgk-prm-${x.key}-${r.from}-to-${r.to}`);
  }

  if (!allowed) return (<><PrmStaffTabs permissions={permissions} /><section className="panel"><p className="help">PRM reports need the &quot;PRM reports&quot; permission. Ask Admin.</p></section></>);
  const t = r ? tables(r) : [];
  const cur = t.find((x) => x.key === show);
  return (
    <>
      <PrmStaffTabs permissions={permissions} />
      <div className="prm-head">
        <div><span className="eyebrow">GP PRM</span><h1 className="h1">Reports</h1>
          <p className="body-sm">Every report filters by date range and type, and exports to Excel. No KYC or bank numbers are included.</p></div>
        <div className="prm-report-filters">
          <label className="field"><span className="label">From</span><input className="input" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="field"><span className="label">To</span><input className="input" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="field"><span className="label">Type</span><select className="input" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All types</option><option value="GPL">Land (GPL)</option><option value="GPI">Investment (GPI)</option></select></label>
        </div>
      </div>
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {r && (
        <>
          <section className="panel">
            <div className="prm-card-top"><h2 className="section-title">Pipeline now</h2><span className="help">In workflow order · deals sent in the period</span></div>
            <PipelineChart rows={r.pipeline} />
          </section>
          <div className="prm-report-cards">
            {t.map((x) => (
              <section key={x.key} className={`panel prm-report-card${show === x.key ? ' on' : ''}`}>
                <h2 className="section-title">{x.title}</h2>
                <p className="body-sm">{x.about}</p>
                <span className="help">For {x.who} · {x.table.rows.length} row{x.table.rows.length === 1 ? '' : 's'}</span>
                <div className="prm-report-btns">
                  <button className="btn btn-outline" aria-expanded={show === x.key} onClick={() => setShow(show === x.key ? null : x.key)}>{show === x.key ? 'Close' : 'Open'}</button>
                  <button className="btn btn-outline" onClick={() => exportOne(x)}>Excel</button>
                </div>
              </section>
            ))}
          </div>
          {cur && (
            <section className="panel" id="prm-report-open">
              <div className="prm-card-top"><h2 className="section-title">{cur.title}</h2><span className="help">For {cur.who}</span></div>
              {cur.table.rows.length === 0 ? <p className="help">Nothing in this period.</p> : (
                <div className="table-wrap"><table className="list"><thead><tr>{cur.table.head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
                  <tbody>{cur.table.rows.map((row, i) => <tr key={i}>{row.map((c, j) => <td key={j}>{typeof c === 'number' && cur.table.head[j].includes('₹') ? inr(c) : c ?? '—'}</td>)}</tr>)}</tbody></table></div>
              )}
            </section>
          )}
          <p className="help prm-export-all">All reports in one file:{' '}
            <button className="link" onClick={() => exportAll('EXCEL')}>Excel</button> ·{' '}
            <button className="link" onClick={() => exportAll('PDF')}>PDF</button> ·{' '}
            <button className="link" onClick={() => exportAll('WORD')}>Word</button></p>
        </>
      )}
    </>
  );
}

export default function Page() {
  return <AdminShell need="prm.view">{(me) => <Reports permissions={me.permissions} name={me.fullName} />}</AdminShell>;
}
