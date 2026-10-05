'use client';
import { useEffect, useState } from 'react';
import { api, ApiCallError } from '../lib/api';
import { RView, clearScan, scanFor } from '../lib/reception';
import { clock12, istToday, longDate } from '../lib/time';

interface Opt { code: string; label: string; requiresText: boolean }
const line = (v: { cabin: { name: string }; slot: { start: string; end: string } }) => `${v.cabin.name} · ${clock12(v.slot.start)}–${clock12(v.slot.end)}`;

/**
 * V0.5 Check in pop-up (R8, R9). The same pop-up and endpoint serve the board shortcut and the booking view (R21).
 * Method: QR_SCAN when this booking's pass was just verified on this device (re-checked by the server), else MANUAL_SEARCH.
 */
export function CheckInModal({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (v: RView) => void }) {
  const [v, setV] = useState<RView | null>(null);
  const [n, setN] = useState(1);
  const [idOk, setIdOk] = useState(false);
  const [cabOk, setCabOk] = useState(false);
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<RView>(`/reception/bookings/${id}/check-in-details`).then((x) => { setV(x); setN(x.guestCount); }).catch((e) => setErr(e instanceof ApiCallError ? e.message : 'Something went wrong.'));
  }, [id]);
  async function go() {
    if (!v) return;
    setBusy(true); setErr(null);
    const qr = scanFor(v.referenceId);
    try {
      const r = await api<RView>(`/reception/bookings/${id}/check-in`, { method: 'POST', body: { guestsPresent: n, photoIdVerified: idOk, cabinReady: cabOk, notes: notes.trim() || undefined,
        method: qr ? 'QR_SCAN' : 'MANUAL_SEARCH', qrPayload: qr ?? undefined } });
      clearScan();
      onDone(r);
    } catch (e) {
      setErr(e instanceof ApiCallError ? e.message : 'Something went wrong.');
    } finally { setBusy(false); }
  }
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="ci-title">
      <div className="modal">
        <h2 id="ci-title" className="section-title">Check in</h2>
        {v && (
          <>
            <p className="body-sm"><b>{v.partnerName}</b> · {v.gpId} · <span style={{ fontFamily: 'var(--font-mono)' }}>{v.referenceId}</span></p>
            <p className="body-sm">Guests: {v.guests.map((g) => `${g.name} · ${g.mobile}`).join(' · ')}</p>
            <p className="body-sm">Prepare: {v.toPrepare.join(', ') || 'nothing extra'}</p>
            <div className="handover"><div><span className="help">Cabin to hand over</span><span className="cn">{v.cabin.name}</span><span className="help">up to {v.cabin.capacityTotal} people · as booked · until {clock12(v.slot.end)}</span></div></div>
            {v.arrivingEarly && <div className="banner banner-info">Arriving more than 30 minutes early.</div>}
            <div className="field" style={{ maxWidth: 220 }}>
              <label className="label" htmlFor="ci-n">Guests present</label>
              <select id="ci-n" className="input" value={n} onChange={(e) => setN(Number(e.target.value))}>{Array.from({ length: v.guestCount }, (_, i) => i + 1).map((k) => <option key={k} value={k}>{k} of {v.guestCount}</option>)}</select>
            </div>
            <label className="check"><input type="checkbox" checked={idOk} onChange={(e) => setIdOk(e.target.checked)} /><span>Photo ID verified</span></label>
            <label className="check"><input type="checkbox" checked={cabOk} onChange={(e) => setCabOk(e.target.checked)} /><span>{v.cabin.name} is free and prepared</span></label>
            <div className="field"><label className="label" htmlFor="ci-notes">Reception notes (optional)</label><input id="ci-notes" className="input" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
          </>
        )}
        {err && <span className="error" role="alert">{err}</span>}
        <div className="row">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!v || !idOk || !cabOk || busy} onClick={go}>Check in</button>
        </div>
      </div>
    </div>
  );
}

/** V0.5 "Checked in" cabin hand-over. */
export function HandoverModal({ v, onClose }: { v: RView; onClose: () => void }) {
  const [h, m] = v.slot.end.split(':').map(Number);
  const t = h * 60 + m - 10;
  const alertAt = `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="ho-title">
      <div className="modal">
        <h2 id="ho-title" className="section-title">Checked in</h2>
        <div className="handover"><div><span className="help">Cabin confirmed</span><span className="cn">{v.cabin.name}</span><span className="help">{v.partnerName} · {clock12(v.slot.start)}–{clock12(v.slot.end)}</span></div></div>
        <p className="body-sm">The meeting ends at {clock12(v.slot.end)}. The partner gets a 10-minute alert at {clock12(alertAt)}.</p>
        <div className="row"><button className="btn btn-primary" onClick={onClose}>Done</button></div>
      </div>
    </div>
  );
}

/** Mark no-show (manual, after the grace period). */
export function NoShowModal({ v, onClose, onDone }: { v: { id: string; partnerName: string; cabin: { name: string }; slot: { start: string; end: string } }; onClose: () => void; onDone: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="ns-title">
      <div className="modal">
        <h2 id="ns-title" className="section-title">Mark no-show?</h2>
        <p className="body-sm">{v.partnerName} · {line(v)}. The partner is told; this can’t be undone.</p>
        {err && <span className="error" role="alert">{err}</span>}
        <div className="row">
          <button className="btn btn-ghost" onClick={onClose}>Keep</button>
          <button className="btn btn-danger" onClick={async () => { try { await api(`/reception/bookings/${v.id}/no-show`, { method: 'POST' }); onDone(); } catch (e) { setErr(e instanceof ApiCallError ? e.message : 'Something went wrong.'); } }}>Mark no-show</button>
        </div>
      </div>
    </div>
  );
}

/** V0.5 "Meeting completed" pop-up (R14): outcome, notes, follow-up date and owner. */
export function CompleteModal({ v, onClose, onDone }: { v: { id: string; partnerName: string; cabin: { name: string }; slot: { start: string; end: string } }; onClose: () => void; onDone: () => void }) {
  const [outcomes, setOutcomes] = useState<Opt[]>([]);
  const [owners, setOwners] = useState<Opt[]>([]);
  const [code, setCode] = useState('');
  const [notes, setNotes] = useState('');
  const [fu, setFu] = useState(false);
  const [date, setDate] = useState('');
  const [owner, setOwner] = useState('');
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api<Opt[]>('/reference-options/MEETING_OUTCOME').then(setOutcomes).catch(() => undefined);
    api<Opt[]>('/reference-options/FOLLOW_UP_OWNER').then((o) => { setOwners(o); setOwner(o[0]?.code ?? ''); }).catch(() => undefined);
  }, []);
  const needsNote = outcomes.find((o) => o.code === code)?.requiresText;
  async function go() {
    setErrs({}); setErr(null);
    try {
      await api(`/reception/bookings/${v.id}/complete`, { method: 'POST', body: { outcomeCode: code, notes: notes.trim() || undefined, followUpRequired: fu,
        followUpDate: fu ? date : undefined, followUpOwnerCode: fu ? owner : undefined } });
      onDone();
    } catch (e) {
      if (e instanceof ApiCallError && e.details?.fields) setErrs(e.details.fields as Record<string, string>);
      setErr(e instanceof ApiCallError ? e.message : 'Something went wrong.');
    }
  }
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="mc-title">
      <div className="modal">
        <h2 id="mc-title" className="section-title">Meeting completed</h2>
        <p className="body-sm">{v.partnerName} · {line(v)}</p>
        <span className="label">Outcome (required)</span>
        <div className="radios">{outcomes.map((o) => <label key={o.code}><input type="radio" name="outcome" checked={code === o.code} onChange={() => setCode(o.code)} />{o.label}</label>)}</div>
        {errs.outcomeCode && <span className="error">{errs.outcomeCode}</span>}
        <label className="label" htmlFor="mc-notes">Notes{needsNote ? <em aria-hidden="true">*</em> : ''}</label>
        <textarea id="mc-notes" className="input" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        {errs.notes && <span className="error">{errs.notes}</span>}
        <label className="check"><input type="checkbox" checked={fu} onChange={(e) => setFu(e.target.checked)} /><span>Follow-up required</span></label>
        {fu && (
          <div className="grid3" style={{ gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
            <div className="field"><label className="label" htmlFor="mc-date">Follow-up date<em aria-hidden="true">*</em></label><input id="mc-date" className="input" type="date" min={istToday()} value={date} onChange={(e) => setDate(e.target.value)} />{errs.followUpDate && <span className="error">{errs.followUpDate}</span>}</div>
            <div className="field"><label className="label" htmlFor="mc-owner">Owner</label><select id="mc-owner" className="input" value={owner} onChange={(e) => setOwner(e.target.value)}>{owners.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select></div>
          </div>
        )}
        {err && !Object.keys(errs).length && <span className="error" role="alert">{err}</span>}
        <div className="row">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!code} onClick={go}>Mark completed</button>
        </div>
      </div>
    </div>
  );
}

export { longDate };
