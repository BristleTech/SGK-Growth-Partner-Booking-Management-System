'use client';
import { useCallback, useEffect, useState } from 'react';
import { AdminShell } from '../../../components/AdminShell';
import { api, ApiCallError } from '../../../lib/api';
import { addDays, clock12, istToday, longDate } from '../../../lib/time';
import { TableScroll } from '../../../components/TableScroll';

interface Block { id: string; reasonCode: string; reasonLabel: string; note: string | null; createdByName: string; createdAt: string }
interface Cell { cabinCode: string; state: 'AVAILABLE' | 'BLOCKED' | 'PAST' | 'ON_HOLD' | 'PENDING' | 'CONFIRMED' | 'BOOKED'; block: Block | null; booking: { referenceId: string | null; partnerName: string | null; suggestedSlot?: boolean } | null }
interface Day {
  date: string; today: string; closed: null | 'NON_WORKING' | 'HOLIDAY'; holidayName: string | null;
  cabins: Array<{ code: string; name: string; capacityTotal?: number; hasPresentationScreen?: boolean }>;
  rows: Array<{ slot: { code: string; start: string; end: string }; cells: Cell[] }>;
  summary: { total: number; available: number; blocked: number; past: number } | null;
  bookingSummary?: { onHold: number; pending: number };
  confirmedCount?: number;
}
interface Reason { code: string; label: string; requiresText: boolean }

/** V0.5 Admin → Cabin calendar: one day, 5 cabins × 7 fixed slots. Click a free cell to block it, a blocked cell to unblock. */
function Calendar({ canBlock }: { canBlock: boolean }) {
  const [date, setDate] = useState(istToday());
  const [day, setDay] = useState<Day | null>(null);
  const [reasons, setReasons] = useState<Reason[]>([]);
  const [modal, setModal] = useState<null | { kind: 'block'; cabin: string; slot: Day['rows'][number]['slot'] } | { kind: 'unblock'; cabin: string; slot: Day['rows'][number]['slot']; block: Block }>(null);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(() => api<Day>(`/admin/calendar?date=${date}`).then(setDay).catch(() => setDay(null)), [date]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    api<Reason[]>('/reference-options/BLOCK_REASON').then(setReasons).catch(() => undefined);
  }, []);

  const cabinName = (code: string) => day?.cabins.find((c) => c.code === code)?.name ?? code;

  async function confirm() {
    if (!modal) return;
    setError(null);
    try {
      if (modal.kind === 'block') {
        await api('/admin/cabin-blocks', { method: 'POST', body: { date, cabinCode: modal.cabin, slotCode: modal.slot.code, reasonCode: reason, note } });
        setToast(`${cabinName(modal.cabin)} · ${clock12(modal.slot.start)}–${clock12(modal.slot.end)} blocked.`);
      } else {
        await api(`/admin/cabin-blocks/${modal.block.id}`, { method: 'DELETE' });
        setToast(`${cabinName(modal.cabin)} · ${clock12(modal.slot.start)}–${clock12(modal.slot.end)} is available to Growth Partners again.`);
      }
      setModal(null);
      load();
    } catch (e) {
      setError(e instanceof ApiCallError ? e.message : 'Something went wrong.');
    }
  }

  const selected = reasons.find((r) => r.code === reason);
  const sub = date === day?.today ? 'Today' : date < (day?.today ?? '') ? 'Past date' : canBlock ? 'Click an available cell to block it' : '';

  return (
    <>
      {/* Phase 12 (D-13): the page heading, visually hidden as in the approved prototype ("Cabin calendar · <date>") */}
      <h1 className="sr-only">Cabin calendar · {longDate(date)}</h1>
      <div className="calnav">
        <button className="iconbtn" aria-label="Previous day" onClick={() => setDate(addDays(date, -1))}>‹</button>
        <div className="title"><b>{longDate(date)}</b><span className="help">{sub}</span></div>
        <button className="iconbtn" aria-label="Next day" onClick={() => setDate(addDays(date, 1))}>›</button>
        <button className="btn btn-outline btn-sm" onClick={() => setDate(istToday())}>Today</button>
        <span className="spacer" />
        <input className="input" type="date" aria-label="Go to date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
      </div>
      {toast && <div className="banner banner-info" role="status">{toast}</div>}
      {day?.closed ? (
        <div className="panel center">
          <h2 className="section-title">{day.closed === 'NON_WORKING' ? 'Office closed · not a working day' : `Office holiday · ${day.holidayName}`}</h2>
          <p className="body-sm">No cabin slots on this date.</p>
        </div>
      ) : day?.summary ? (
        <>
          <section className="panel">
            <div className="capacity" aria-label="Capacity">
              <span><b>{day.summary.total}</b>cabin-slots</span>
              <span><b>{day.summary.available}</b>available</span>
              <span><b>{day.summary.blocked}</b>blocked</span>
              <span><b>{day.summary.past}</b>past</span>
              <span><b>{day.bookingSummary?.onHold ?? 0}</b>on hold</span>
              <span><b>{day.bookingSummary?.pending ?? 0}</b>pending</span>
              <span><b>{day.confirmedCount ?? 0}</b>confirmed</span>
            </div>
          </section>
          <section className="panel">
            <TableScroll label={`Cabin calendar · ${longDate(date)}`}>
              <table className="matrix">
                <thead>
                  <tr><th className="slot">Slot</th>{day.cabins.map((c) => <th key={c.code}>{c.name}{c.hasPresentationScreen ? ' · screen' : ''}</th>)}</tr>
                </thead>
                <tbody>
                  {day.rows.map((r) => (
                    <tr key={r.slot.code}>
                      <th className="slot">{clock12(r.slot.start)}–{clock12(r.slot.end)}<br /><small>{r.slot.code}</small></th>
                      {r.cells.map((c) => (
                        <td key={c.cabinCode}>
                          {c.state === 'PAST' ? (
                            <div className="cell past"><span>Past</span></div>
                          ) : c.state === 'ON_HOLD' || c.state === 'PENDING' || c.state === 'CONFIRMED' || c.state === 'BOOKED' ? (
                            <div className={`cell ${c.state === 'ON_HOLD' ? 'onhold' : c.state === 'CONFIRMED' ? 'confirmed' : 'pending'}`}
                              aria-label={`${cabinName(c.cabinCode)} ${clock12(r.slot.start)}: ${c.state === 'ON_HOLD' ? 'on hold' : c.state === 'CONFIRMED' ? 'confirmed' : c.booking?.suggestedSlot ? 'pending, suggested slot' : 'pending'}, ${c.booking?.partnerName ?? ''}`}>
                              <span>{c.state === 'ON_HOLD' ? 'On hold' : c.state === 'CONFIRMED' ? 'Confirmed' : c.booking?.suggestedSlot ? 'Pending · suggested slot' : 'Pending'}</span>
                              <small>{c.booking?.partnerName}</small>
                              {c.booking?.referenceId && <small style={{ fontFamily: 'var(--font-mono)' }}>{c.booking.referenceId}</small>}
                            </div>
                          ) : (
                            <button
                              type="button"
                              className={`cell ${c.state === 'BLOCKED' ? 'blocked' : 'available'}`}
                              disabled={!canBlock}
                              aria-label={`${cabinName(c.cabinCode)} ${clock12(r.slot.start)}: ${c.state === 'BLOCKED' ? `blocked, ${c.block!.reasonLabel}` : 'available'}`}
                              onClick={() => {
                                setError(null);
                                setReason('');
                                setNote('');
                                setModal(c.state === 'BLOCKED' ? { kind: 'unblock', cabin: c.cabinCode, slot: r.slot, block: c.block! } : { kind: 'block', cabin: c.cabinCode, slot: r.slot });
                              }}
                            >
                              <span>{c.state === 'BLOCKED' ? 'Blocked' : 'Available'}</span>
                              {c.block && <small>{c.block.reasonLabel}</small>}
                            </button>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
            <div className="legend">
              <span><i className="swatch" style={{ background: '#fff', borderColor: '#9BC36A' }} />Available</span>
              <span><i className="swatch" style={{ background: '#E8EEDD', borderColor: '#304C0F' }} />On hold</span>
              <span><i className="swatch" style={{ background: '#FDF3D3', borderColor: '#F4AE00' }} />Pending</span>
              <span><i className="swatch" style={{ background: '#E6EEF6', borderColor: '#2F5D8A' }} />Confirmed</span>
              <span><i className="swatch" style={{ background: '#ECEAE3', borderColor: '#3A3D36' }} />Blocked</span>
              <span><i className="swatch" style={{ background: '#F6F5F1', borderColor: '#E4E0D3' }} />Past</span>
              <span className="help">Breaks 1:00–1:20 PM, lunch 1:20–2:30 PM and 2:30–3:00 PM are never bookable.</span>
            </div>
          </section>
        </>
      ) : null}

      {modal && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="b-title">
          <div className="modal">
            <h2 id="b-title" className="section-title">{modal.kind === 'block' ? 'Block this slot' : 'Unblock this slot?'}</h2>
            <p className="body-sm">{cabinName(modal.cabin)} · {longDate(date)} · {clock12(modal.slot.start)}–{clock12(modal.slot.end)} ({modal.slot.code})</p>
            {modal.kind === 'block' ? (
              <>
                <span className="label">Reason</span>
                <div className="radios">
                  {reasons.map((r) => (
                    <label key={r.code}><input type="radio" name="reason" checked={reason === r.code} onChange={() => setReason(r.code)} />{r.label}</label>
                  ))}
                </div>
                {selected?.requiresText && (
                  <>
                    <label className="label" htmlFor="b-note">Explain the reason<em aria-hidden="true">*</em></label>
                    <textarea id="b-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} />
                  </>
                )}
              </>
            ) : (
              <p className="body-sm">
                Blocked for: <b>{modal.block.reasonLabel}{modal.block.note ? ` — ${modal.block.note}` : ''}</b> (by {modal.block.createdByName}). It becomes Available to Growth Partners again.
              </p>
            )}
            {error && <span className="error" role="alert">{error}</span>}
            <div className="row">
              <button className="btn btn-ghost" onClick={() => setModal(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={confirm}>{modal.kind === 'block' ? 'Block slot' : 'Unblock'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default function Page() {
  return <AdminShell need="booking.view.all">{(me) => <Calendar canBlock={me.permissions.includes('cabin.block')} />}</AdminShell>;
}
