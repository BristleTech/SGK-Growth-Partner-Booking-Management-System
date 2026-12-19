'use client';
import { PageLoading } from '../../../components/PageLoading';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../components/AdminShell';
import { api } from '../../../lib/api';
import { longDate } from '../../../lib/time';
import { TableScroll } from '../../../components/TableScroll';

/* eslint-disable @typescript-eslint/no-explicit-any */
const ST: Record<string, [string, string]> = { OK: ['OK', 'badge-ok'], LATE: ['Late', 'badge-pending'], FAILING: ['Failing', 'badge-bad'] };
const every = (ms: number) => (ms >= 3_600_000 ? `every ${ms / 3_600_000} h` : ms >= 60_000 ? `every ${ms / 60_000} min` : `every ${ms / 1000} s`);
const t = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '—');
const KIND: Record<string, string> = { ACTIVE_RESERVATION_ON_CLOSED_BOOKING: 'Active reservation on a closed booking', HOLD_WITHOUT_OWNER: 'Hold without an owner', HOLD_EXPIRED_OVER_10_MIN: 'Hold expired over 10 minutes ago' };

/** Approved Phase 11 design: System health — read-only. Reconciliation is detect-only: "Reported only — not repaired." */
function Health() {
  const [h, setH] = useState<any>(null);
  const load = useCallback(() => api('/admin/system/health').then(setH).catch(() => undefined), []);
  useEffect(() => {
    load();
    const x = setInterval(load, 30_000);
    return () => clearInterval(x);
  }, [load]);
  if (!h) return <PageLoading />;
  const bad = h.jobs.filter((j: any) => j.status !== 'OK');
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <div><span className="label">Admin · {longDate(h.now.slice(0, 10))} · {t(h.now)}</span><h1 className="h1">System health</h1></div>
        <span className={`badge ${h.overall === 'OK' ? 'badge-ok' : 'badge-bad'}`}>{h.overall === 'OK' ? 'All jobs OK' : 'Attention needed'}</span>
      </div>
      {bad.length > 0 && <div className="banner banner-error"><b>{bad.length} job{bad.length > 1 ? 's' : ''} need{bad.length > 1 ? '' : 's'} attention.</b> {bad.map((j: any) => `${j.label} is ${ST[j.status][0].toLowerCase()}`).join('; ')}.</div>}
      <section className="panel">
        <h2 className="section-title">Background jobs</h2>
        <TableScroll label="Background jobs"><table className="list" style={{ minWidth: 880 }}>
          <thead><tr><th>Job</th><th>Expected</th><th>Last run</th><th>Last success</th><th>Runs · 24 h</th><th>Failures · 24 h</th><th>Status</th></tr></thead>
          <tbody>{h.jobs.map((j: any) => (
            <tr key={j.job} className={j.status !== 'OK' ? 'sel' : ''}><td><b>{j.label}</b></td><td>{every(j.everyMs)}</td><td style={{ fontFamily: 'var(--font-mono)' }}>{t(j.lastRun)}</td>
              <td style={{ fontFamily: 'var(--font-mono)' }}>{t(j.lastSuccess)}</td><td>{j.runs24h.toLocaleString('en-IN')}</td><td>{j.failures24h}</td><td><span className={`badge ${ST[j.status][1]}`}>{ST[j.status][0]}</span></td></tr>
          ))}</tbody>
        </table></TableScroll>
      </section>
      <div className="lanes">
        <section className="panel">
          <h2 className="section-title">Queue and worker</h2>
          <dl className="kvs">
            <div><dt>Worker last seen</dt><dd>{t(h.workerLastSeen)}</dd></div>
            <div><dt>Jobs waiting</dt><dd>{h.queue?.waiting ?? 'Not reported'}</dd></div>
            <div><dt>Jobs delayed</dt><dd>{h.queue?.delayed ?? 'Not reported'}</dd></div>
            <div><dt>Jobs failed (queue)</dt><dd>{h.queue?.failed ?? 'Not reported'}</dd></div>
          </dl>
          {h.latestFailure && (<><h3 className="section-title" style={{ fontSize: 15 }}>Latest failure</h3><dl className="kvs"><div><dt>Job</dt><dd>{h.latestFailure.label}</dd></div><div><dt>When</dt><dd>{t(h.latestFailure.at)}</dd></div><div><dt>Error</dt><dd>{h.latestFailure.message}</dd></div></dl><p className="help">Shown for diagnosis only. Nothing on this page can change data.</p></>)}
        </section>
        <section className="panel">
          <h2 className="section-title">Notifications</h2>
          {h.notifications ? (
            <dl className="kvs">
              <div><dt>Queued</dt><dd>{h.notifications.queued}</dd></div><div><dt>Retrying</dt><dd>{h.notifications.retrying}</dd></div>
              <div><dt>Failed</dt><dd>{h.notifications.failed}</dd></div><div><dt>Skipped (channel inactive)</dt><dd>{h.notifications.skippedChannelInactive.toLocaleString('en-IN')}</dd></div>
            </dl>
          ) : <p className="body-sm">Not available right now.</p>}
          <p className="help">In-app is live; SMS, WhatsApp and email are inactive in this phase.</p>
        </section>
        <section className="panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}><h2 className="section-title">Reconciliation check</h2><span className={`badge ${h.reconciliation?.mismatches.length ? 'badge-pending' : 'badge-neutral'}`}>{h.reconciliation?.mismatches.length ? `${h.reconciliation.mismatches.length} mismatch${h.reconciliation.mismatches.length > 1 ? 'es' : ''}` : 'Detect-only'}</span></div>
          <dl className="kvs"><div><dt>Last check</dt><dd>{h.reconciliation ? t(h.reconciliation.lastCheck) : 'Not run yet'}</dd></div><div><dt>Mismatches found</dt><dd>{h.reconciliation?.mismatches.length ?? 0}</dd></div></dl>
          {h.reconciliation?.mismatches.length > 0 && (
            <ul className="history">{h.reconciliation.mismatches.map((m: any, i: number) => <li key={i}><span>{KIND[m.kind] ?? m.kind}</span>{m.bookingId ? <Link className="link" href={`/admin/bookings/${m.bookingId}`} style={{ fontFamily: 'var(--font-mono)' }}>{m.referenceId}</Link> : <span>—</span>}</li>)}</ul>
          )}
          <p className="help">{h.reconciliation?.mismatches.length ? 'Reported only — not repaired.' : 'Looks for active reservations on closed bookings and holds without an owner. It reports only — it never changes or repairs data.'}</p>
        </section>
      </div>
      <section className="panel">
        <h2 className="section-title">How status is decided</h2>
        <p className="body-sm"><span className="badge badge-ok">OK</span> ran successfully within 3× its interval · <span className="badge badge-pending">Late</span> no successful run within 3× its interval · <span className="badge badge-bad">Failing</span> the last 3 runs failed.</p>
        <p className="help">Run history is kept for 90 days. External alerts (email/SMS) come later.</p>
      </section>
    </>
  );
}

export default function Page() {
  return <AdminShell need="audit.view">{() => <Health />}</AdminShell>;
}
