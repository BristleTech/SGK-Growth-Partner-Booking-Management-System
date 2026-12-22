'use client';
import { useState } from 'react';
import { ApiCallError, api } from '../lib/api';
import { inr } from '../lib/prm';
import { fmtDate } from '../lib/labels';
import { PriceState } from '../lib/prm-gpl';

const msg = (e: unknown, fallback: string) => {
  if (e instanceof ApiCallError) {
    const f = (e as ApiCallError & { details?: { fields?: Record<string, string> } }).details?.fields;
    return f ? Object.values(f).join(' ') : e.message;
  }
  return fallback;
};

/**
 * Send a code to someone's email, then type the code they give back. Used for the landowner (accepted price) and for
 * each investor (amount and share). The code is never shown here; only the person who receives the email has it.
 */
function CodeBox(props: { sendLabel: string; sentNote?: string; onSend: () => Promise<{ sentTo: string }>; onAccept: (code: string) => Promise<void>; disabled?: boolean }) {
  const [sentTo, setSentTo] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function send() {
    setBusy(true); setErr('');
    try { setSentTo((await props.onSend()).sentTo); } catch (e) { setErr(msg(e, 'Could not send the code.')); } finally { setBusy(false); }
  }
  async function accept() {
    setBusy(true); setErr('');
    try { await props.onAccept(code.trim()); setCode(''); setSentTo(''); } catch (e) { setErr(msg(e, 'That code did not match.')); } finally { setBusy(false); }
  }
  return (
    <div className="prm-code">
      <div className="row-actions">
        <button type="button" className="btn btn-outline btn-sm" onClick={send} disabled={busy || props.disabled}>{sentTo ? 'Send a new code' : props.sendLabel}</button>
        {sentTo && <span className="help">Code sent to {sentTo}. {props.sentNote ?? 'Ask them for it.'}</span>}
      </div>
      {sentTo && (
        <div className="row-actions">
          <input className="input prm-code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6-digit code" aria-label="Code from the email"
            value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          <button type="button" className="btn btn-primary btn-sm" onClick={accept} disabled={busy || code.length !== 6}>Confirm code</button>
        </div>
      )}
      {err && <p className="error" role="alert">{err}</p>}
    </div>
  );
}

/** Partner, GPL: the price SGK entered after the in-person talks, accepted by the landowner with an email code. */
export function LandownerPrice({ dealId, price, ownerEmail, onDone }: { dealId: string; price: PriceState; ownerEmail: string | null | undefined; onDone: () => void }) {
  const [email, setEmail] = useState(ownerEmail ?? '');
  if (!price.accepted && !price.open) return null;
  return (
    <section className={`panel ${price.accepted && !price.landownerAcceptedAt && price.open ? 'prm-action' : ''}`}>
      <h2 className="section-title">Price</h2>
      <dl className="kvs">
        <div><dt>Your asking price</dt><dd>{price.asking ? inr(price.asking) : '—'}</dd></div>
        <div><dt>Accepted price (SGK)</dt><dd>{price.accepted ? <b>{inr(price.accepted)}</b> : <span className="help">SGK enters it after the talks with the landowner</span>}</dd></div>
        {price.note && <div><dt>Note from SGK</dt><dd>{price.note}</dd></div>}
      </dl>
      {price.landownerAcceptedAt
        ? <p className="body-sm"><span className="badge badge-ok">✓ Landowner accepted</span> {fmtDate(price.landownerAcceptedAt)}. SGK has been told; the Advance comes next.</p>
        : price.accepted && price.open && (
          <>
            <p className="body-sm">The landowner accepts this price with a code sent to their email. Ask them for the code and enter it here.</p>
            <label className="field"><span className="label">Landowner&apos;s email</span>
              <input className="input" type="email" inputMode="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@gmail.com" /></label>
            <CodeBox sendLabel="Send code to landowner" disabled={!email.trim()}
              onSend={() => api<{ sentTo: string }>(`/prm/deals/${dealId}/landowner-code`, { method: 'POST', body: { email: email.trim() } })}
              onAccept={async (code) => { await api(`/prm/deals/${dealId}/landowner-accept`, { method: 'POST', body: { code } }); onDone(); }} />
          </>
        )}
    </section>
  );
}

/** Staff, GPL: enter the price agreed with the landowner in person (Admin, Sub Admin, Accounts), and see if they accepted. */
export function StaffPricePanel({ dealId, price, canSet, onDone }: { dealId: string; price: PriceState; canSet: boolean; onDone: () => void }) {
  const [value, setValue] = useState(price.accepted ? String(price.accepted) : '');
  const [note, setNote] = useState(price.note ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!price.accepted && !price.open) return null;
  async function save() {
    setBusy(true); setErr('');
    try {
      await api(`/prm/admin/deals/${dealId}/accepted-price`, { method: 'POST', body: { price: Number(value), note } });
      onDone();
    } catch (e) { setErr(msg(e, 'Could not save the price.')); } finally { setBusy(false); }
  }
  return (
    <section className="panel">
      <h2 className="section-title">Accepted price</h2>
      <dl className="kvs">
        <div><dt>Asking price (partner)</dt><dd>{price.asking ? inr(price.asking) : '—'}</dd></div>
        <div><dt>Accepted price</dt><dd>{price.accepted ? <b>{inr(price.accepted)}</b> : '—'}</dd></div>
        <div><dt>Landowner</dt><dd>{price.landownerAcceptedAt
          ? <span className="badge badge-ok">✓ Accepted {fmtDate(price.landownerAcceptedAt)}</span>
          : price.accepted ? <span className="badge badge-pending">Waiting for the landowner&apos;s code</span> : <span className="help">—</span>}</dd></div>
      </dl>
      {canSet && !price.landownerAcceptedAt && (
        <div className="form">
          <p className="help">Enter only the price already agreed with the landowner in person. The partner then sends the landowner a code to accept it. The Advance can be recorded after that.</p>
          <div className="prm-two">
            <label className="field"><span className="label">Accepted price (₹)</span>
              <input className="input" inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value.replace(/[^0-9]/g, ''))} />
              {value && <span className="help">{inr(Number(value))}</span>}</label>
            <label className="field"><span className="label">Note (optional, the partner sees it)</span>
              <input className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          </div>
          {price.accepted && <p className="help">Saving a new price cancels any code already sent; the landowner accepts again.</p>}
          {err && <p className="error" role="alert">{err}</p>}
          <div><button className="btn btn-primary btn-sm" onClick={save} disabled={busy || !value}>{price.accepted ? 'Save new price' : 'Save accepted price'}</button></div>
        </div>
      )}
    </section>
  );
}

const TEAMS: Array<[string, string]> = [['', 'Note only (no one notified)'], ['INTERNAL', 'Internal team'], ['LEGAL', 'Legal'], ['ACCOUNTS', 'Accounts'], ['ADMIN', 'Admin']];

/** BDM coordination: a staff-only note on the deal, optionally sent to a team, who are notified. */
export function CoordinateBox({ dealId, onDone }: { dealId: string; onDone: () => void }) {
  const [team, setTeam] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  async function send() {
    setBusy(true); setErr(''); setOk('');
    try {
      await api(`/prm/admin/deals/${dealId}/coordinate`, { method: 'POST', body: { team, message } });
      setOk(team ? `Sent to ${TEAMS.find(([k]) => k === team)?.[1]}.` : 'Note saved.');
      setMessage('');
      onDone();
    } catch (e) { setErr(msg(e, 'Could not send.')); } finally { setBusy(false); }
  }
  return (
    <section className="panel form">
      <h2 className="section-title">Coordinate</h2>
      <p className="help">Staff only; the partner never sees this. Send the deal to a team to approve or reject, or keep a note.</p>
      <label className="field"><span className="label">Send to</span>
        <select className="input" value={team} onChange={(e) => setTeam(e.target.value)}>{TEAMS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <label className="field"><span className="label">Message</span>
        <textarea className="input" rows={3} maxLength={1500} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="What should they look at?" /></label>
      {err && <p className="error" role="alert">{err}</p>}
      {ok && <p className="help" role="status">{ok}</p>}
      <div><button className="btn btn-primary btn-sm" onClick={send} disabled={busy || !message.trim()}>{team ? 'Send' : 'Save note'}</button></div>
    </section>
  );
}

/** Partner, GPI: one investor accepts the amount and their share with an email code (the partner too, if investing). */
export function InvestorAccept({ dealId, co, onDone }: { dealId: string; co: { id?: string | null; email?: string | null; acceptedAt?: string | null; savedEmail?: string | null }; onDone: () => void }) {
  if (co.acceptedAt) return <span className="badge badge-ok">✓ Accepted {fmtDate(co.acceptedAt)}</span>;
  if (!co.id || !co.savedEmail || co.savedEmail !== (co.email ?? '').trim().toLowerCase()) {
    return <span className="help">Save this investor with their email, then send them a code to accept.</span>;
  }
  return (
    <CodeBox sendLabel="Send code to investor" sentNote="Ask the investor for it."
      onSend={() => api<{ sentTo: string }>(`/prm/gpi/${dealId}/co-investors/${co.id}/code`, { method: 'POST' })}
      onAccept={async (code) => { await api(`/prm/gpi/${dealId}/co-investors/${co.id}/accept`, { method: 'POST', body: { code } }); onDone(); }} />
  );
}
