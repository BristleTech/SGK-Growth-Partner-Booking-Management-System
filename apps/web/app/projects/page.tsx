'use client';
import { useCallback, useEffect, useState } from 'react';
import { GpShell } from '../../components/GpShell';
import { TableScroll } from '../../components/TableScroll';
import { ApiCallError, api } from '../../lib/api';
import { fmtDate } from '../../lib/labels';
import { DEAL_TYPE_LABEL, PRM_PARTNER_STATUS, PrmDeal, prmBadge } from '../../lib/prm';

interface Home { whatsapp: { answered: boolean; optIn: boolean | null; consentText: string }; deals: PrmDeal[]; canAddProject: boolean }

/**
 * GP PRM Phase 1: the partner's Projects home. Asks once for WhatsApp updates (Meta needs a recorded opt-in), lists the
 * partner's own land deals (GPL) and investments (GPI). Adding a project opens in Phase 2 (land) and Phase 4 (investment).
 */
function Projects() {
  const [home, setHome] = useState<Home | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState(false);

  const load = useCallback(() => {
    api<Home>('/prm/home').then((h) => { setHome(h); setError(''); })
      .catch((e) => setError(e instanceof ApiCallError ? e.message : 'Could not load your projects.'));
  }, []);
  useEffect(load, [load]);

  async function answer(optIn: boolean) {
    setBusy(true); setError('');
    try {
      await api('/prm/whatsapp-preference', { method: 'PUT', body: { optIn } });
      setChanging(false);
      load();
    } catch (e) {
      setError(e instanceof ApiCallError ? e.message : 'Could not save your answer.');
    } finally {
      setBusy(false);
    }
  }

  const ask = home && (!home.whatsapp.answered || changing);
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        <div>
          <h1 className="h1">My projects</h1>
          <p className="body-sm">Bring land deals and investments to SGK and follow each one from submission to close.</p>
        </div>
        <button className="btn btn-primary btn-sm" type="button" disabled title="Coming soon">+ Add project (coming soon)</button>
      </div>
      {error && <div className="banner banner-error" role="alert">{error}</div>}

      {ask && (
        <section className="panel" aria-labelledby="wa-title">
          <h2 className="section-title" id="wa-title">WhatsApp updates</h2>
          <p className="body-sm">{home.whatsapp.consentText}</p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button className="btn btn-primary btn-sm" type="button" disabled={busy} onClick={() => void answer(true)}>Yes, send me WhatsApp updates</button>
            <button className="btn btn-outline btn-sm" type="button" disabled={busy} onClick={() => void answer(false)}>No, only show updates here</button>
          </div>
        </section>
      )}
      {home && home.whatsapp.answered && !changing && (
        <p className="help">
          WhatsApp updates: <b>{home.whatsapp.optIn ? 'On' : 'Off'}</b>.{' '}
          <button type="button" className="link" onClick={() => setChanging(true)}>Change</button>
        </p>
      )}

      <section className="panel">
        <h2 className="section-title">Projects</h2>
        {home && !home.deals.length && (
          <p className="help">No projects yet. Soon you will be able to submit a land deal (GPL) from your phone at the site, and invest in projects SGK publishes (GPI).</p>
        )}
        {home && home.deals.length > 0 && (
          <TableScroll label="My projects">
            <table className="list">
              <thead><tr><th>Project ID</th><th>Name</th><th>Type</th><th>Status</th><th>Last update</th></tr></thead>
              <tbody>
                {home.deals.map((d) => (
                  <tr key={d.id}>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{d.code ?? '—'}</td>
                    <td><b>{d.name ?? 'Untitled draft'}</b></td>
                    <td>{DEAL_TYPE_LABEL[d.dealType]}</td>
                    <td><span className={prmBadge(d.status)}>{PRM_PARTNER_STATUS[d.status] ?? d.status}</span></td>
                    <td>{fmtDate(d.statusChangedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </section>
    </>
  );
}

export default function Page() {
  return <GpShell>{() => <Projects />}</GpShell>;
}
