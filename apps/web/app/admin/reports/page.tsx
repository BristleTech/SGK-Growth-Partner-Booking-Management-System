'use client';
import { useCallback, useEffect, useState } from 'react';
import { AdminShell } from '../../../components/AdminShell';
import { api, ApiCallError } from '../../../lib/api';
import { STATUS_LABEL } from '../../../lib/booking';
import { addDays, istToday, longDate } from '../../../lib/time';
import { TableScroll } from '../../../components/TableScroll';
import { ExportFormat, buildReportDoc, exportReport, fileName } from '../../../lib/report-export';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Rep = Record<string, any>;
const KEYS = ['bookings', 'utilisation', 'decision-makers', 'purposes', 'kyc-pipeline', 'turnaround', 'guests-outcomes', 'gp-activity'];
const CABINS: Array<[string, string]> = [['', 'All cabins'], ['CAB-LOTUS', 'Lotus'], ['CAB-NANDI', 'Nandi'], ['CAB-VAJRA', 'Vajra'], ['CAB-AAKASH', 'Aakash'], ['CAB-SURYA', 'Surya']];
const DMS: Array<[string, string]> = [['', 'All'], ['MD', 'Managing Director'], ['CEO', 'Chief Executive Officer'], ['BDM', 'Business Development Manager'], ['NONE', 'No specific person']];
const DM_NAME: Record<string, string> = Object.fromEntries(DMS.filter(([k]) => k));
const FILTERS: Record<string, { cabin: boolean; dm: boolean }> = {
  bookings: { cabin: true, dm: true }, utilisation: { cabin: true, dm: false }, 'gp-activity': { cabin: false, dm: false }, 'decision-makers': { cabin: true, dm: false },
  purposes: { cabin: true, dm: true }, 'kyc-pipeline': { cabin: false, dm: false }, turnaround: { cabin: true, dm: true }, 'guests-outcomes': { cabin: true, dm: true },
};
function preset(p: string): [string, string] {
  const t = istToday();
  if (p === 'today') return [t, t];
  if (p === '7') return [addDays(t, -6), t];
  const [y, m] = t.split('-').map(Number);
  if (p === 'month') return [`${t.slice(0, 7)}-01`, t];
  const py = m === 1 ? y - 1 : y; const pm = m === 1 ? 12 : m - 1;
  const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  const mm = String(pm).padStart(2, '0');
  return [`${py}-${mm}-01`, `${py}-${mm}-${last}`];
}
const How = ({ t, open }: { t: string; open?: boolean }) => <details className="how" open={open}><summary>How this is counted</summary><p>{t}</p></details>;
const Kpi = ({ l, v, sub }: { l: string; v: string | number; sub?: string }) => <div className="kpi"><span>{l}</span><b>{v}</b>{sub && <small>{sub}</small>}</div>;
const Bar = ({ v, color }: { v: number | null; color: string }) => <span className="ubar"><span><i style={{ width: `${Math.min(100, v ?? 0)}%`, background: color }} /></span><b>{v === null ? '—' : `${v}%`}</b></span>;
const T = ({ label, head, rows }: { label: string; head: string[]; rows: Array<Array<React.ReactNode>> }) => (
  <TableScroll label={label}><table className="list"><thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></TableScroll>
);
const h = (v: number | null) => (v === null ? '—' : `${v} h`);

const FORMATS: Array<[ExportFormat, string, string]> = [['PDF', 'PDF', 'For reading and printing'], ['EXCEL', 'Excel', 'One sheet per report, numbers you can sort and total'], ['WORD', 'Word', 'For editing into a document']];

/** Approved Phase 11 design: Reports (M1–M17). Read-only. Export (PDF / Excel / Word) added from the Dec 2026 bug sheet. */
function Reports({ me }: { me: string }) {
  const [p, setP] = useState('7');
  const [[from, to], setRange] = useState<[string, string]>(preset('7'));
  const [cabin, setCabin] = useState('');
  const [dm, setDm] = useState('');
  const [data, setData] = useState<Record<string, Rep> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [exp, setExp] = useState<null | { format: ExportFormat | null; busy: boolean; error: string | null }>(null);
  const load = useCallback(async () => {
    setErr(null);
    try {
      const out: Record<string, Rep> = {};
      await Promise.all(KEYS.map(async (k) => {
        const qs = new URLSearchParams({ from, to });
        if (cabin && FILTERS[k].cabin) qs.set('cabin', cabin);
        if (dm && FILTERS[k].dm) qs.set('decisionMaker', dm);
        out[k] = await api<Rep>(`/admin/reports/${k}?${qs}`);
      }));
      setData(out);
    } catch (e) { setErr(e instanceof ApiCallError ? e.message : 'Something went wrong.'); }
  }, [from, to, cabin, dm]);
  useEffect(() => {
    load();
  }, [load]);
  const choose = (k: string) => { setP(k); if (k !== 'custom') setRange(preset(k)); };
  const cabinLabel = CABINS.find(([v]) => v === cabin)?.[1] ?? 'All cabins';
  const dmLabel = DMS.find(([v]) => v === dm)?.[1] ?? 'All';
  /** Records the export in the audit log first (no record, no file), then builds the file from the reports on screen. */
  async function runExport() {
    if (!data || !exp?.format) return;
    const format = exp.format;
    setExp({ ...exp, busy: true, error: null });
    try {
      await api('/admin/reports/export-log', { method: 'POST', body: { format, from, to, ...(cabin ? { cabin } : {}), ...(dm ? { decisionMaker: dm } : {}) } });
      const doc = buildReportDoc(data, { from, to, cabinLabel, dmLabel, exportedBy: me, statusLabel: STATUS_LABEL, dmName: DM_NAME });
      await exportReport(doc, format, fileName({ from, to, cabinLabel, dmLabel }));
      setExp(null);
    } catch (e) {
      setExp({ format, busy: false, error: e instanceof ApiCallError ? e.message : 'The file could not be created. Try again.' });
    }
  }
  const b = data?.bookings, u = data?.utilisation, dmr = data?.['decision-makers'], pu = data?.purposes, k = data?.['kyc-pipeline'], ta = data?.turnaround, go = data?.['guests-outcomes'], gp = data?.['gp-activity'];
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <div><span className="label">Admin</span><h1 className="h1">Reports</h1></div><div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span className="badge badge-neutral">Read-only</span><button type="button" className="btn btn-primary btn-sm" disabled={!data} onClick={() => setExp({ format: null, busy: false, error: null })}>Export</button></div>
      </div>
      <section className="panel">
        <div className="chips">{[['today', 'Today'], ['7', 'Last 7 days'], ['month', 'This month'], ['last', 'Last month'], ['custom', 'Custom']].map(([kk, l]) => <button type="button" key={kk} className={`chip${p === kk ? ' on' : ''}`} aria-pressed={p === kk} onClick={() => choose(kk)}>{l}</button>)}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
          <div className="field"><label className="label" htmlFor="rf">From</label><input id="rf" className="input" type="date" value={from} onChange={(e) => { setP('custom'); setRange([e.target.value, to]); }} /></div>
          <div className="field"><label className="label" htmlFor="rt">To</label><input id="rt" className="input" type="date" value={to} onChange={(e) => { setP('custom'); setRange([from, e.target.value]); }} /></div>
          <div className="field" style={{ minWidth: 170 }}><label className="label" htmlFor="rc">Cabin</label><select id="rc" className="input" value={cabin} onChange={(e) => setCabin(e.target.value)}>{CABINS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
          <div className="field" style={{ minWidth: 220 }}><label className="label" htmlFor="rd">Decision maker</label><select id="rd" className="input" value={dm} onChange={(e) => setDm(e.target.value)}>{DMS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
        </div>
        <p className="help">IST calendar days, inclusive. Up to 366 days. Filters apply to the reports that support them.</p>
        {err && <div className="banner banner-error" role="alert">{err}</div>}
      </section>
      {exp && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="ex-title">
          <div className="modal">
            <h2 id="ex-title" className="section-title">Export reports</h2>
            <p className="body-sm">Downloads all the reports below for <b>{longDate(from)} – {longDate(to)}</b> · {cabinLabel} · Decision maker: {dmLabel}. Filters apply to the reports that support them.</p>
            <div className="choices" role="radiogroup" aria-label="File type">
              {FORMATS.map(([f, l, hint]) => (
                <button type="button" key={f} role="radio" aria-checked={exp.format === f} className={`choice${exp.format === f ? ' on' : ''}`} disabled={exp.busy} onClick={() => setExp({ ...exp, format: f, error: null })}>
                  {l}<small className="help" style={{ display: 'block', fontWeight: 500 }}>{hint}</small>
                </button>
              ))}
            </div>
            <div className="banner" style={{ background: '#FDF3D3', color: '#8A5E00' }}>The file includes Growth Partner names. It is for SGK internal use only. Each export is recorded in the Audit log.</div>
            {exp.error && <span className="error" role="alert">{exp.error}</span>}
            <div className="row">
              <button type="button" className="btn btn-ghost" disabled={exp.busy} onClick={() => setExp(null)}>Cancel</button>
              <button type="button" className="btn btn-primary" disabled={!exp.format || exp.busy} onClick={runExport}>{exp.busy ? 'Preparing…' : 'Download'}</button>
            </div>
          </div>
        </div>
      )}
      {b && (
        <section className="panel">
          <h2 className="section-title">Bookings</h2>
          <div className="kpis"><Kpi l="Total bookings (submitted)" v={b.totalBookings} /><Kpi l="Confirmed meetings" v={b.confirmedMeetings} /><Kpi l="Completed meetings" v={b.completedMeetings} /><Kpi l="No-shows" v={b.noShows} sub={b.noShowRate === null ? undefined : `${b.noShowRate}% of completed + no-show`} /></div>
          <div className="bars" role="region" aria-label="Daily bookings" tabIndex={0}>{(() => { const max = Math.max(1, ...b.daily.map((x: any) => x.n)); return b.daily.map((x: any) => <div key={x.day}><small style={{ fontWeight: 600, color: 'inherit' }}>{x.n}</small><i style={{ height: `${(x.n / max) * 110}px` }} /><small>{longDate(x.day).split(',')[0]} {x.day.slice(8)}</small></div>); })()}</div>
          <p className="help">Daily bookings — requests submitted per day.</p>
          <h3 className="section-title" style={{ fontSize: 15 }}>By current status</h3>
          <T label="By current status" head={['Status', 'Requests']} rows={b.byStatus.map((x: any) => [STATUS_LABEL[x.status] ?? x.status, x.n])} />
          <How t={b.definition} />
        </section>
      )}
      {b && (
        <section className="panel">
          <h2 className="section-title">Cancellations, rejections, expiries</h2>
          <div className="kpis">
            <Kpi l="Cancelled" v={b.cancelled.total} sub={`Partner ${b.cancelled.byPartner} · SGK ${b.cancelled.bySgk} · after confirmation ${b.cancelled.afterConfirmation}`} />
            <Kpi l="Rejected" v={b.rejected.total} sub={`Leader ${b.rejected.byLeader} · SGK admin ${b.rejected.byAdmin}`} />
            <Kpi l="Expired" v={b.expired.total} sub={`Pending ${b.expired.pending} · unanswered suggestion ${b.expired.unansweredSuggestion}`} />
          </div>
          <How t="Counted by the date each event happened: cancellation date, rejection date, expiry date." />
        </section>
      )}
      {u && (
        <section className="panel">
          <h2 className="section-title">Utilisation</h2>
          <div className="banner banner-info"><b>Actual utilisation</b> = meetings that took place (checked in or completed). <b>Reserved utilisation</b> = everything booked and confirmed, including no-shows. Do not compare one with the other.</div>
          <div className="kpis"><Kpi l="Actual utilisation" v={u.total.actualPct === null ? '—' : `${u.total.actualPct}%`} sub={`${u.total.actual} of ${u.total.available} cabin-slots`} /><Kpi l="Reserved utilisation" v={u.total.reservedPct === null ? '—' : `${u.total.reservedPct}%`} sub={`${u.total.reserved} of ${u.total.available} cabin-slots`} /></div>
          <T label="Utilisation" head={['Cabin', 'Actual utilisation', 'Reserved utilisation', 'Available cabin-slots']} rows={u.byCabin.map((x: any) => [<b key="n">{x.label}</b>, <Bar key="a" v={x.actualPct} color="#304C0F" />, <Bar key="r" v={x.reservedPct} color="#8A5E00" />, x.available])} />
          <h3 className="section-title" style={{ fontSize: 15 }}>Slot utilisation (all cabins)</h3>
          <T label="Slot utilisation (all cabins)" head={['Slot', 'Actual', 'Reserved']} rows={u.bySlot.map((x: any) => [`${x.key} · ${x.start}–${x.end}`, <Bar key="a" v={x.actualPct} color="#304C0F" />, <Bar key="r" v={x.reservedPct} color="#8A5E00" />])} />
          <How t={u.definition} open />
        </section>
      )}
      <div className="flow">
        {dmr && <section className="panel"><h2 className="section-title">Requests by decision maker</h2><T label="Requests by decision maker" head={['Decision maker', 'Requests', 'Approved', 'Not approved', 'New time suggested']} rows={dmr.rows.map((x: any) => [DM_NAME[x.decisionMaker], x.requests, x.approved ?? '—', x.notApproved ?? '—', x.newTimeSuggested ?? '—'])} /><How t={dmr.definition} /></section>}
        {pu && <section className="panel"><h2 className="section-title">Requests by purpose</h2><T label="Requests by purpose" head={['Purpose', 'Requests']} rows={pu.rows.map((x: any) => [x.label, x.requests])} /><How t={pu.definition} /></section>}
      </div>
      {k && (
        <section className="panel">
          <h2 className="section-title">Activation / KYC pipeline</h2>
          <div className="kpis"><Kpi l="Registrations received" v={k.received} /><Kpi l="Pending activation (now)" v={k.current.pendingActivation} /><Kpi l="Active (now)" v={k.current.active} /><Kpi l="Rejected (now)" v={k.current.rejected} /><Kpi l="Resubmissions" v={k.resubmissions} /><Kpi l="Median days to activation" v={k.medianDaysToActivation ?? '—'} /></div>
          <How t={k.definition} />
        </section>
      )}
      {ta && (
        <section className="panel">
          <h2 className="section-title">Turnaround</h2>
          <T label="Turnaround" head={['Measure', 'Median', '90th percentile', 'Bookings']} rows={[
            ['Approval — sent to leader → leader decision', ta.approval], ['Confirmation — submitted → confirmed (all)', ta.confirmation],
            ['· No specific person: submitted → confirmed', ta.confirmationNoSpecificPerson], ['· Leader requests: leader approval → confirmed', ta.confirmationAfterLeaderApproval],
          ].map(([l, s]: any) => [l, s.notEnoughData ? 'Not enough data' : h(s.medianHours), s.notEnoughData ? '—' : h(s.p90Hours), s.bookings])} />
          <How t={ta.definition} />
        </section>
      )}
      {go && (
        <section className="panel">
          <h2 className="section-title">Guest meetings and outcomes</h2>
          <div className="kpis"><Kpi l="Completed meetings" v={go.meetings} /><Kpi l="Guests present" v={go.guestsPresent} /><Kpi l="Distinct guests" v={go.distinctGuests} /></div>
          <T label="Guest meetings and outcomes" head={['Outcome', 'Meetings', 'Follow-up required']} rows={go.outcomes.map((x: any) => [x.label, x.meetings, x.followUpRequired])} />
          <T label="Guest meetings and outcomes" head={['Follow-up owner', 'Follow-ups']} rows={go.followUpOwners.map((x: any) => [x.label, x.followUps])} />
          <How t={go.definition} />
        </section>
      )}
      {gp && (
        <section className="panel">
          <h2 className="section-title">Growth Partner activity</h2>
          <T label="Growth Partner activity" head={['Growth Partner', 'GP ID', 'Submitted', 'Confirmed', 'Completed', 'No-shows', 'Cancelled', 'Last meeting']}
            rows={gp.partners.map((x: any) => [x.name, <span key="g" style={{ fontFamily: 'var(--font-mono)' }}>{x.gpId}</span>, x.submitted, x.confirmed, x.completed, x.noShows, x.cancelled, x.lastMeeting ? longDate(x.lastMeeting) : '—'])} />
          <How t={gp.definition} />
        </section>
      )}
    </>
  );
}

export default function Page() {
  return <AdminShell need="reports.view">{(me) => <Reports me={me.fullName} />}</AdminShell>;
}
