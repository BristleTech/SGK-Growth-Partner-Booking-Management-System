'use client';
import { PageLoading } from '../../../components/PageLoading';
import { useCallback, useEffect, useState } from 'react';
import { AdminShell } from '../../../components/AdminShell';
import { api } from '../../../lib/api';
import { TableScroll } from '../../../components/TableScroll';

interface Row { id: string; createdAt: string; event: string; channel: string; status: string; skipReason: string | null; attempts: number; failureReason: string | null; recipient: { type: string; name: string | null }; referenceId: string | null }
interface Detail {
  id: string; event: string; channel: string; status: string; skipReason: string | null; attempts: number; recipient: { type: string; name: string | null }; referenceId: string | null;
  createdAt: string; sentAt: string | null; failedAt: string | null; failureReason: string | null; message: { title: string; subject: string | null; body: string };
  attemptHistory: Array<{ attempt: number; startedAt: string; outcome: string; errorMessage: string | null }>;
}
const CH: Record<string, string> = { IN_APP: 'In-app', SMS: 'SMS', WHATSAPP: 'WhatsApp', EMAIL: 'Email' };
const ST: Record<string, [string, string]> = { SENT: ['Sent', 'badge-ok'], QUEUED: ['Queued', 'badge-neutral'], SENDING: ['Sending', 'badge-info'], FAILED: ['Failed', 'badge-bad'], SKIPPED: ['Skipped', 'badge-pending'] };
const REASON: Record<string, string> = { CHANNEL_INACTIVE: 'Channel inactive', NO_LONGER_RELEVANT: 'No longer relevant', RECIPIENT_INACTIVE: 'Recipient inactive' };
const words = (e: string) => e.charAt(0) + e.slice(1).toLowerCase().replace(/_/g, ' ');
const ts = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', second: '2-digit' });
const EVENTS = ['BOOKING_SUBMITTED', 'RESCHEDULE_REQUESTED', 'BOOKING_SENT_TO_LEADER', 'LEADERSHIP_APPROVED', 'LEADERSHIP_REJECTED', 'ALTERNATIVE_SLOT_SUGGESTED', 'ALTERNATIVE_SLOT_ACCEPTED',
  'ALTERNATIVE_SLOT_DECLINED', 'BOOKING_CONFIRMED', 'BOOKING_RESCHEDULED', 'BOOKING_CANCELLED', 'BOOKING_CANCELLED_BY_SGK', 'BOOKING_EXPIRED', 'MEETING_REMINDER', 'GP_REGISTRATION_SUBMITTED', 'GP_ACTIVATED'];

/** Approved Phase 9 design: Admin notification log — read-only (N21). No resend, no edit, no contact details. */
function Log() {
  const [f, setF] = useState({ status: '', event: '', channel: '', q: '' });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ counts: Record<string, number>; items: Row[]; total: number; pageSize: number } | null>(null);
  const [sel, setSel] = useState<Detail | null>(null);
  const load = useCallback(() => {
    const qs = new URLSearchParams({ page: String(page), ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)) });
    api<typeof data>(`/admin/notifications?${qs}`).then(setData).catch(() => undefined);
  }, [f, page]);
  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
  }, [load]);
  const open = async (id: string) => setSel(await api<Detail>(`/admin/notifications/${id}`));
  const set = (k: keyof typeof f, v: string) => { setF({ ...f, [k]: v }); setPage(1); };
  if (!data) return <PageLoading />;
  const to = Math.min(data.total, page * data.pageSize);
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <div><span className="label">Admin</span><h1 className="h1">Notification log</h1></div><span className="badge badge-neutral">Read-only</span>
      </div>
      <div className="banner" style={{ background: '#FDF3D3', color: '#8A5E00' }}><b>External channels are inactive.</b> SMS, WhatsApp and email use test drivers until providers are approved and configured. In-app notifications are live.</div>
      <div className="log-counts">{[['Sent', 'sent'], ['Queued', 'queued'], ['Retrying', 'retrying'], ['Failed', 'failed'], ['Skipped', 'skipped']].map(([l, k]) => <div key={k}><span className="help">{l}</span><b>{(data.counts[k] ?? 0).toLocaleString('en-IN')}</b></div>)}</div>
      <div className="guest-split">
        <section className="panel">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
            <div className="field" style={{ minWidth: 170 }}><label className="label" htmlFor="fs">Status</label>
              <select id="fs" className="input" value={f.status} onChange={(e) => set('status', e.target.value)}><option value="">All statuses</option>{['SENT', 'QUEUED', 'RETRYING', 'FAILED', 'SKIPPED'].map((x) => <option key={x} value={x}>{words(x)}</option>)}</select></div>
            <div className="field" style={{ minWidth: 200 }}><label className="label" htmlFor="fe">Event</label>
              <select id="fe" className="input" value={f.event} onChange={(e) => set('event', e.target.value)}><option value="">All events</option>{EVENTS.map((x) => <option key={x} value={x}>{words(x)}</option>)}</select></div>
            <div className="field" style={{ minWidth: 150 }}><label className="label" htmlFor="fc">Channel</label>
              <select id="fc" className="input" value={f.channel} onChange={(e) => set('channel', e.target.value)}><option value="">All channels</option>{Object.entries(CH).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            <div className="field" style={{ flex: 1, minWidth: 220 }}><label className="label" htmlFor="fq">Booking Reference or recipient</label><input id="fq" className="input" value={f.q} onChange={(e) => set('q', e.target.value)} /></div>
          </div>
          <TableScroll label="Notification log">
            <table className="list" style={{ minWidth: 860 }}>
              <thead><tr><th>Created</th><th>Event</th><th>Recipient</th><th>Channel</th><th>Status</th><th>Attempts</th><th>Booking</th><th /></tr></thead>
              <tbody>
                {data.items.map((r) => (
                  <tr key={r.id} className={sel?.id === r.id ? 'sel' : ''}>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: 13, whiteSpace: 'nowrap' }}>{ts(r.createdAt)}</td>
                    <td><b>{words(r.event)}</b></td>
                    <td>{r.recipient.name ?? '—'}<div className="help">{r.recipient.type === 'STAFF' ? 'Staff' : 'Growth Partner'}</div></td>
                    <td>{CH[r.channel]}</td>
                    <td><span className={`badge ${ST[r.status][1]}`}>{ST[r.status][0]}</span>{(r.skipReason || r.failureReason) && <div className="help">{r.skipReason ? REASON[r.skipReason] ?? r.skipReason : r.failureReason}</div>}</td>
                    <td>{r.attempts}</td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{r.referenceId ?? '—'}</td>
                    <td><button type="button" className="link" onClick={() => open(r.id)}>Details</button></td>
                  </tr>
                ))}
                {!data.items.length && <tr><td colSpan={8} className="center" style={{ padding: 24 }}>No notifications match.</td></tr>}
              </tbody>
            </table>
          </TableScroll>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span className="help">Showing {data.total ? (page - 1) * data.pageSize + 1 : 0}–{to} of {data.total.toLocaleString('en-IN')} · newest first</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-outline btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <button className="btn btn-outline btn-sm" disabled={to >= data.total} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          </div>
        </section>
        <section className="panel summary-top" aria-label="Delivery details">
          {!sel ? <p className="help">Choose a notification to see its delivery details.</p> : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}><h2 className="section-title">Delivery details</h2><span className={`badge ${ST[sel.status][1]}`}>{ST[sel.status][0]}</span></div>
              <dl className="kvs one">
                <div><dt>Event</dt><dd>{words(sel.event)}</dd></div>
                <div><dt>Channel</dt><dd>{CH[sel.channel]}{sel.channel !== 'IN_APP' ? (sel.skipReason ? ` · ${REASON[sel.skipReason] ?? sel.skipReason}` : ' · test driver') : ''}</dd></div>
                <div><dt>Recipient</dt><dd>{sel.recipient.name ?? '—'} · {sel.recipient.type === 'STAFF' ? 'Staff' : 'Growth Partner'}</dd></div>
                <div><dt>Booking</dt><dd style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{sel.referenceId ?? '—'}</dd></div>
                <div><dt>Created</dt><dd>{ts(sel.createdAt)}</dd></div>
                <div><dt>{sel.failedAt ? 'Final attempt' : 'Sent'}</dt><dd>{sel.failedAt ? ts(sel.failedAt) : sel.sentAt ? ts(sel.sentAt) : '—'}</dd></div>
              </dl>
              <h3 className="section-title" style={{ fontSize: 15 }}>Attempts</h3>
              {sel.attemptHistory.length ? (
                <ul className="history">{sel.attemptHistory.map((a) => <li key={a.attempt}><span>Attempt {a.attempt} · {ts(a.startedAt)}</span><time style={{ color: a.outcome === 'SENT' ? '#3B7A14' : '#C40D0D' }}>{a.outcome === 'SENT' ? 'Sent' : a.outcome === 'PERMANENT_ERROR' ? 'Permanent error' : 'Temporary error'}</time></li>)}</ul>
              ) : <p className="help">No delivery attempted.</p>}
              <h3 className="section-title" style={{ fontSize: 15 }}>Message</h3>
              <div className="banner banner-info"><b>{sel.message.title}</b><div className="msg-body">{sel.message.body}</div></div>
              <p className="help">Read-only. Recipient mobile numbers and email addresses are not shown here. External channels are inactive in this phase; messages go to the test driver.</p>
            </>
          )}
        </section>
      </div>
    </>
  );
}

export default function Page() {
  return <AdminShell need="audit.view">{() => <Log />}</AdminShell>;
}
