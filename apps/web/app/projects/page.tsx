'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { GpShell } from '../../components/GpShell';
import { PrmPartnerTabs } from '../../components/PrmTabs';
import { ApiCallError, api } from '../../lib/api';
import { GROUP_LABEL, Slab, inr, slabRange } from '../../lib/prm';
import { fmtDate } from '../../lib/labels';

interface Overview {
  whatsappOptIn: boolean | null;
  counts: Record<keyof typeof GROUP_LABEL, number>;
  commission: { due: number; dueProjects: number; paidNet: number; paidProjects: number };
  slabs: Slab[];
  tdsPercent: number;
  updates: Array<{ dealId: string; dealCode: string | null; text: string; at: string }>;
}

const TONE: Record<keyof typeof GROUP_LABEL, string> = {
  DRAFT: 'badge-neutral', IN_REVIEW: 'badge-info', ACTION_NEEDED: 'badge-pending', IN_PROGRESS: 'badge-info', CLOSED: 'badge-ok', NOT_APPROVED: 'badge-bad',
};

function WhatsAppChoice({ value, onSaved }: { value: boolean | null; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function save(optIn: boolean) {
    setBusy(true); setErr('');
    try {
      await api('/prm/me/whatsapp', { method: 'POST', body: { optIn } });
      onSaved();
    } catch (e) {
      setErr(e instanceof ApiCallError ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }
  if (value === null) {
    return (
      <section className="panel prm-optin" aria-labelledby="wa-title">
        <h2 className="section-title" id="wa-title">Updates on WhatsApp</h2>
        <p className="body-sm">SGK can send updates about your projects (changes asked, go-ahead, office visits, payments) to your registered mobile on WhatsApp. Updates always appear here too, and you can change this at any time.</p>
        {err && <div className="banner banner-error" role="alert">{err}</div>}
        <div className="row-actions">
          <button className="btn btn-primary" disabled={busy} onClick={() => void save(true)}>Send me WhatsApp updates</button>
          <button className="btn btn-outline" disabled={busy} onClick={() => void save(false)}>Not now</button>
        </div>
      </section>
    );
  }
  return (
    <div className="prm-wa">
      <button type="button" role="switch" aria-checked={value} className={`switch ${value ? 'on' : ''}`} disabled={busy} onClick={() => void save(!value)}
        aria-label="WhatsApp updates"><span className="knob" /></button>
      <span>WhatsApp updates: <b>{value ? 'On' : 'Off'}</b></span>
      {err && <span className="error">{err}</span>}
    </div>
  );
}

function SlabTable({ type, title, note, slabs }: { type: 'GPL' | 'GPI'; title: string; note: string; slabs: Slab[] }) {
  return (
    <div className={`prm-rates-box prm-rates-${type.toLowerCase()}`}>
      <h3 className="prm-rates-head"><span className="idchip">{type}</span> {title}</h3>
      <table className="list prm-rates">
        <thead><tr><th>Deal value</th><th className="num">Rate</th></tr></thead>
        <tbody>{slabs.map((s) => <tr key={`${s.dealType}${s.minAmount}`}><td>{slabRange(s)}</td><td className="num">{s.ratePercent}%</td></tr>)}</tbody>
      </table>
      <p className="prm-rates-note">{note}</p>
    </div>
  );
}

function ProjectsOverview() {
  const [d, setD] = useState<Overview | null>(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    api<Overview>('/prm/me').then((o) => { setD(o); setErr(''); }).catch((e) => setErr(e instanceof ApiCallError ? e.message : 'Something went wrong.'));
  }, []);
  useEffect(load, [load]);

  return (
    <>
      <PrmPartnerTabs />
      <h1 className="sr-only">Project dashboard</h1>
      {/* Top row: WhatsApp updates switch on the left, Add project on the right. */}
      <div className="prm-topbar">
        {d && d.whatsappOptIn !== null ? <WhatsAppChoice value={d.whatsappOptIn} onSaved={load} /> : <span />}
        <Link className="btn btn-primary btn-sm" href="/projects/new">Add project</Link>
      </div>
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {d && (
        <>
          {d.whatsappOptIn === null && <WhatsAppChoice value={null} onSaved={load} />}
          <div className="prm-counts">
            {(Object.keys(GROUP_LABEL) as Array<keyof typeof GROUP_LABEL>).map((k) => (
              <Link key={k} href={`/projects/mine?group=${k}`} className="prm-count"><b>{d.counts[k]}</b><span className={`badge ${TONE[k]}`}>{GROUP_LABEL[k]}</span></Link>
            ))}
          </div>
          <section className="panel">
            <h2 className="section-title">Commission</h2>
            <div className="prm-two">
              <div><span className="help">Due</span><b className="prm-money">{inr(d.commission.due)}</b><span className="help">{d.commission.dueProjects} projects</span></div>
              <div><span className="help">Paid (after TDS)</span><b className="prm-money ok">{inr(d.commission.paidNet)}</b><span className="help">{d.commission.paidProjects} projects</span></div>
            </div>
            <Link className="link" href="/projects/payments">See payments</Link>
          </section>
          <section className="panel">
            <h2 className="section-title">Your commission rates</h2>
            <div className="prm-two">
              <SlabTable type="GPL" title="Land deals" note="GPL: on the final agreed land price." slabs={d.slabs.filter((s) => s.dealType === 'GPL')} />
              <SlabTable type="GPI" title="Investments" note="GPI: on your investment amount." slabs={d.slabs.filter((s) => s.dealType === 'GPI')} />
            </div>
            <p className="help">TDS ({d.tdsPercent}%) is deducted when commission is paid.</p>
          </section>
          <section className="panel">
            <h2 className="section-title">Latest updates</h2>
            {d.updates.length === 0 ? <p className="help">No updates yet. When you add a project, every step SGK takes shows here.</p> : (
              <ul className="history">{d.updates.map((u, i) => <li key={i}><Link className="link" href={`/projects/deal/${u.dealId}`}>{u.dealCode}</Link> {u.text}<time>{fmtDate(u.at)}</time></li>)}</ul>
            )}
          </section>
        </>
      )}
    </>
  );
}

export default function Page() {
  return <GpShell>{() => <ProjectsOverview />}</GpShell>;
}
