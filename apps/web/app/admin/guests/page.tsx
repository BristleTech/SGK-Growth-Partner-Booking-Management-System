'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../components/AdminShell';
import { api } from '../../../lib/api';
import { STATUS_LABEL, statusClass } from '../../../lib/booking';
import { shortDay } from '../../../lib/ops';
import { fmtDate } from '../../../lib/labels';
import { TableScroll } from '../../../components/TableScroll';

interface Row { id: string; name: string; mobile: string; email: string | null; lastSeenAt: string; bookings: number; partners: number; nameDiffers: boolean }
interface Detail {
  id: string; name: string; mobile: string; email: string | null; firstSeenAt: string; lastSeenAt: string;
  nameHistory: Array<{ name: string; at: string; referenceId: string | null }>;
  bookings: Array<{ id: string; referenceId: string; status: string; date: string; cabin: string; start: string; partnerName: string; nameAsEntered: string; nameDiffers: boolean }>;
}

/** Approved Phase 7 design: Guest directory (P7-11 = A) — Admin only, read-only. */
function Guests() {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [d, setD] = useState<Detail | null>(null);
  useEffect(() => {
    const t = setTimeout(() => api<{ items: Row[] }>(`/admin/guests?q=${encodeURIComponent(q.trim())}`).then((r) => setRows(r.items)).catch(() => undefined), 200);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    if (sel) api<Detail>(`/admin/guests/${sel}`).then(setD).catch(() => setD(null));
  }, [sel]);
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div><span className="label">Admin</span><h1 className="h1">Guests</h1></div>
        <span className="badge badge-neutral">Admin only · read-only</span>
      </div>
      <p className="body-sm">Guests are matched by mobile number across all bookings. Visible to SGK admin only.</p>
      <div className="guest-split">
        <section className="panel">
          <div className="field"><label className="label" htmlFor="gs">Search by name or mobile</label><input id="gs" className="input" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          <TableScroll label="Guests">
            <table className="list">
              <thead><tr><th>Guest</th><th>Mobile</th><th>Bookings</th><th>Partners</th><th>Last seen</th><th /><th /></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className={sel === r.id ? 'sel' : ''}>
                    <td><b>{r.name}</b></td><td style={{ fontFamily: 'var(--font-mono)' }}>{r.mobile}</td><td>{r.bookings}</td><td>{r.partners}</td>
                    <td>{fmtDate(r.lastSeenAt)}</td><td>{r.nameDiffers && <span className="badge badge-pending">Name differs</span>}</td>
                    <td><button type="button" className="link" onClick={() => setSel(r.id)} aria-label={`View ${r.name}`}>View</button></td>
                  </tr>
                ))}
                {!rows.length && <tr><td colSpan={7} className="center" style={{ padding: 24 }}>No guests found.</td></tr>}
              </tbody>
            </table>
          </TableScroll>
        </section>
        <section className="panel summary-top">
          {!d ? <p className="help">Choose a guest to see their details.</p> : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}><h2 className="section-title" style={{ fontSize: 22 }}>{d.name}</h2><span className="badge badge-neutral">Read-only</span></div>
              <dl className="kvs">
                <div><dt>Mobile</dt><dd>{d.mobile}</dd></div><div><dt>Email</dt><dd>{d.email ?? '—'}</dd></div>
                <div><dt>First seen</dt><dd>{fmtDate(d.firstSeenAt)}</dd></div><div><dt>Last seen</dt><dd>{fmtDate(d.lastSeenAt)}</dd></div>
              </dl>
              <p className="help">Stored name is never changed automatically. Different names entered on bookings are listed below.</p>
              <h3 className="section-title" style={{ fontSize: 16 }}>Names entered on bookings</h3>
              {d.nameHistory.length ? <ul className="history">{d.nameHistory.map((h, i) => <li key={i}><b>{h.name}</b> <span className="help">entered for</span> <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{h.referenceId ?? '—'}</span><time>{fmtDate(h.at)}</time></li>)}</ul> : <p className="help">No different names.</p>}
              <h3 className="section-title" style={{ fontSize: 16 }}>Bookings ({d.bookings.length})</h3>
              <ul className="history">{d.bookings.map((b) => (
                <li key={b.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <span><Link className="link" href={`/admin/bookings/${b.id}`} style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{b.referenceId}</Link><br />{shortDay(b.date)} · {b.cabin} · with {b.partnerName}</span>
                  <span className={statusClass(b.status)}>{STATUS_LABEL[b.status]}</span>
                </li>
              ))}</ul>
            </>
          )}
        </section>
      </div>
    </>
  );
}

export default function Page() {
  return <AdminShell need="guest.view.all">{() => <Guests />}</AdminShell>;
}
