'use client';
import { useCallback, useEffect, useState } from 'react';
import { BackIcon } from '../../components/BackLink';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { BookingDetail } from '../../lib/bookings-api';
import { GpShell } from '../../components/GpShell';
import { api, ApiCallError } from '../../lib/api';
import { DM_OPTIONS, LEADER_NAME, cabinKey, shortDate } from '../../lib/booking';
import { PartnerMe } from '../../lib/me';
import { normaliseMobile } from '../../lib/mobile';
import { addDays, clock12, istToday, longDate } from '../../lib/time';

interface DayState { date: string; state: string }
interface SlotCell { code: string; start: string; end: string; state: 'AVAILABLE' | 'UNAVAILABLE' | 'HELD_BY_YOU' }
interface Cabin {
  code: string; name: string; descriptor: string; capacityTotal: number; maxGuests: number; hasPresentationScreen: boolean;
  facilities: string[]; availableSlotCount: number; slots: SlotCell[];
}
interface DayAvailability { date: string; state: string; cabins: Cabin[]; nonBookable: Array<{ label: string; start: string; end: string }> }
interface Option { code: string; label: string; requiresText: boolean; requiresPresentationScreen: boolean }
interface Guest { name: string; mobile: string; email: string }
interface Hold { holdId: string; holdExpiresAt: string }

const STEPS = ['Date', 'Cabin', 'Slot', 'Meeting details', 'Review'];
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DOW_FULL = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const emptyGuest = (): Guest => ({ name: '', mobile: '', email: '' });

/**
 * The V0.5 5-step booking flow: Date → Cabin → Slot → Meeting details → Review (5-minute hold) → Submit.
 * Availability always comes from the server (Phase 4 engine). If someone else wins the slot, the partner returns
 * to slot selection with every detail kept (PRD §13).
 */
function BookFlow({ me }: { me: PartnerMe }) {
  const router = useRouter();
  const rescheduleRef = useSearchParams().get('reschedule');
  const [orig, setOrig] = useState<BookingDetail | null>(null);
  const [step, setStep] = useState(1);
  const [month, setMonth] = useState(istToday().slice(0, 7));
  const [days, setDays] = useState<DayState[]>([]);
  const [date, setDate] = useState<string | null>(null);
  const [day, setDay] = useState<DayAvailability | null>(null);
  const [cabinCode, setCabinCode] = useState<string | null>(null);
  const [slotCode, setSlotCode] = useState<string | null>(null);
  const [purposes, setPurposes] = useState<Option[]>([]);
  const [specials, setSpecials] = useState<Option[]>([]);
  const [guests, setGuests] = useState<Guest[]>([emptyGuest()]);
  const [purposeCode, setPurposeCode] = useState('');
  const [purposeOther, setPurposeOther] = useState('');
  const [agenda, setAgenda] = useState('');
  const [dm, setDm] = useState('');
  const [reqs, setReqs] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);
  const [hold, setHold] = useState<Hold | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Option[]>('/reference-options/MEETING_PURPOSE').then(setPurposes).catch(() => undefined);
    api<Option[]>('/reference-options/SPECIAL_REQUIREMENT').then(setSpecials).catch(() => undefined);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    api<DayState[]>(`/availability/calendar?month=${month}`).then(setDays).catch(() => setDays([]));
  }, [month]);
  // P7-10b = B: a reschedule copies guests, purpose, agenda, decision maker and requirements; only date, cabin and slot change.
  useEffect(() => {
    if (!rescheduleRef) return;
    api<BookingDetail>(`/bookings/${rescheduleRef}`).then((o) => {
      setOrig(o);
      setGuests(o.guests.map((g) => ({ name: g.name, mobile: '', email: g.email ?? '' })));
      setPurposeCode(o.purpose.code); setPurposeOther(o.purpose.otherText ?? ''); setAgenda(o.agenda); setDm(o.decisionMaker);
      setReqs(o.specialRequirements.map((r) => r.code)); setNote(o.specialInstructions ?? '');
    }).catch(() => router.replace('/bookings'));
  }, [rescheduleRef, router]);
  const needsScreen = !!orig && specials.some((x) => x.requiresPresentationScreen && orig.specialRequirements.some((r) => r.code === x.code));
  const loadDay = useCallback(async (d: string) => setDay(await api<DayAvailability>(`/availability?date=${d}`)), []);
  useEffect(() => {
    if (date && step >= 2) loadDay(date).catch(() => setDay(null));
  }, [date, step, loadDay]);

  const cabin = day?.cabins.find((c) => c.code === cabinCode) ?? null;
  const slot = cabin?.slots.find((s) => s.code === slotCode) ?? null;
  const leftMs = hold ? new Date(hold.holdExpiresAt).getTime() - now : 0;

  async function releaseHold() {
    if (hold) await api(`/booking-holds/${hold.holdId}`, { method: 'DELETE' }).catch(() => undefined);
    setHold(null);
  }

  async function goStep(n: number) {
    setMsg(null);
    if (n < 5 && hold) await releaseHold();
    setStep(n);
  }

  function pickCabin(code: string) {
    const c = day?.cabins.find((x) => x.code === code);
    if (c && !c.hasPresentationScreen) {
      const screenOnly = specials.filter((s) => s.requiresPresentationScreen).map((s) => s.code);
      if (reqs.some((r) => screenOnly.includes(r))) {
        setReqs(reqs.filter((r) => !screenOnly.includes(r)));
        setMsg({ kind: 'info', text: 'Presentation, display and video were removed: they need the Presentation Screen, which only SURYA has.' });
      }
    }
    if (code !== cabinCode) setSlotCode(null);
    setCabinCode(code);
    setStep(3);
  }

  function validateDetails(): Record<string, string> {
    const e: Record<string, string> = {};
    if (!cabin) return e;
    if (guests.length < 1) e.guests = 'Add at least one guest.';
    if (guests.length > cabin.maxGuests) e.guests = `${cabin.name} fits you and up to ${cabin.maxGuests} guests. Remove ${guests.length - cabin.maxGuests}.`;
    const seen = new Set<string>();
    guests.forEach((g, i) => {
      const m = normaliseMobile(g.mobile);
      if (g.name.trim().length < 2) e[`guests.${i}.name`] = 'Enter the guest’s name';
      if (!m) e[`guests.${i}.mobile`] = 'Enter a valid 10-digit mobile number';
      else if (`+91${m}` === me.mobile) e[`guests.${i}.mobile`] = 'A guest cannot use your own mobile number';
      else if (seen.has(m)) e[`guests.${i}.mobile`] = 'This guest is already added';
      if (m) seen.add(m);
      if (g.email.trim() && !/^\S+@\S+\.\S+$/.test(g.email.trim())) e[`guests.${i}.email`] = 'Enter a valid email address';
    });
    const purpose = purposes.find((p) => p.code === purposeCode);
    if (!purpose) e.purposeCode = 'Choose the purpose of your meeting';
    else if (purpose.requiresText && purposeOther.trim().length < 2) e.purposeOtherText = 'Describe the purpose in a few words';
    if (agenda.trim().length < 50) e.agenda = 'Write at least 50 characters';
    if (agenda.trim().length > 1000) e.agenda = 'Use at most 1,000 characters';
    if (!dm) e.requestedDecisionMaker = 'Choose who you would like to meet';
    return e;
  }

  function handleError(err: unknown) {
    const e = err instanceof ApiCallError ? err : null;
    if (!e) return setMsg({ kind: 'error', text: 'Something went wrong. Try again.' });
    if (e.code === 'SLOT_NOT_AVAILABLE' || e.code === 'SLOT_NO_LONGER_AVAILABLE') {
      setHold(null);
      setSlotCode(null);
      setStep(3);
      if (date) loadDay(date);
      return setMsg({ kind: 'error', text: 'This cabin slot was just taken. Choose another slot — your details are kept.' });
    }
    if (e.code === 'ONE_BOOKING_PER_DAY') {
      setHold(null);
      setStep(1);
      return setMsg({ kind: 'error', text: e.message });
    }
    if (e.code === 'VALIDATION_FAILED' || e.code === 'CABIN_CAPACITY_EXCEEDED' || e.code === 'SPECIAL_REQUIREMENT_NOT_AVAILABLE_IN_CABIN') {
      setErrors((e.details?.fields as Record<string, string>) ?? {});
      setStep(4);
      return setMsg({ kind: 'error', text: e.message });
    }
    setMsg({ kind: 'error', text: e.message });
  }

  async function toReview() {
    if (orig) return placeHold();
    const e = validateDetails();
    setErrors(e);
    if (Object.keys(e).length) return setMsg({ kind: 'error', text: 'Please complete the highlighted fields.' });
    await placeHold();
  }

  async function placeHold() {
    setBusy(true);
    setMsg(null);
    try {
      const h = await api<Hold>('/booking-holds', { method: 'POST', body: { date, cabinCode, slotCode } });
      setHold(h);
      setStep(5);
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!hold) return;
    setBusy(true);
    setMsg(null);
    try {
      if (orig) {
        const n = await api<{ referenceId: string }>(`/bookings/${orig.referenceId}/reschedule`, { method: 'POST', body: { holdId: hold.holdId } });
        router.push(`/book/submitted?ref=${encodeURIComponent(n.referenceId)}&reschedule=1`);
        return;
      }
      const r = await api<{ referenceId: string }>('/bookings', {
        method: 'POST',
        body: {
          holdId: hold.holdId,
          guests: guests.map((g) => ({ name: g.name.trim(), mobile: g.mobile, email: g.email.trim() || undefined })),
          purposeCode, purposeOtherText: purposeOther.trim() || undefined, agenda: agenda.trim(), requestedDecisionMaker: dm,
          specialRequirements: reqs, specialInstructions: note.trim() || undefined,
        },
      });
      router.push(`/book/submitted?ref=${encodeURIComponent(r.referenceId)}`);
    } catch (err) {
      if (err instanceof ApiCallError && err.code === 'REVIEW_HOLD_EXPIRED') {
        setHold(null);
        setMsg({ kind: 'error', text: err.message });
      } else handleError(err);
    } finally {
      setBusy(false);
    }
  }

  async function cancelFlow() {
    await releaseHold();
    router.push('/dashboard');
  }

  const err = (k: string) => errors[k] && <span className="error" role="alert">{errors[k]}</span>;
  const setGuest = (i: number, k: keyof Guest, v: string) => setGuests(guests.map((g, j) => (j === i ? { ...g, [k]: v } : g)));

  // ---------- step bodies ----------
  let body: React.ReactNode = null;
  if (step === 1) {
    const [y, m] = month.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); // 0 = Sun
    const lead = (first + 6) % 7;
    const thisMonth = istToday().slice(0, 7);
    const lastMonth = addDays(istToday(), 31).slice(0, 7);
    const stateLabel: Record<string, string> = { AVAILABLE: '', FULLY_BOOKED: 'Full', HOLIDAY: 'Holiday', NON_WORKING: 'Closed', OUTSIDE_WINDOW: '', ALREADY_BOOKED_BY_YOU: 'Booked' };
    const cells: Array<(typeof days)[number] | null> = [...Array.from({ length: lead }, () => null), ...days];
    const weeks = Array.from({ length: Math.ceil(cells.length / 7) }, (_, w) => cells.slice(w * 7, w * 7 + 7));
    const bookable = days.filter((d) => d.state === 'AVAILABLE').map((d) => d.date);
    const calendarKeys = (e: React.KeyboardEvent<HTMLDivElement>) => {
      const from = (e.target as HTMLElement).dataset?.date;
      const delta = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[e.key];
      if (!from || !delta) return;
      e.preventDefault();
      const target = addDays(from, delta);
      // the target date if bookable, otherwise the nearest bookable date further in the same direction
      const to = delta > 0 ? bookable.find((d) => d >= target) : [...bookable].reverse().find((d) => d <= target);
      if (to) e.currentTarget.querySelector<HTMLButtonElement>(`button[data-date="${to}"]`)?.focus();
    };
    body = (
      <section className="panel">
        <h1 className="section-title">When would you like to meet?</h1>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <button className="btn btn-ghost btn-sm" disabled={month <= thisMonth} onClick={() => setMonth(addDays(`${month}-01`, -1).slice(0, 7))} aria-label="Previous month">‹</button>
          <b>{new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' })}</b>
          <button className="btn btn-ghost btn-sm" disabled={month >= lastMonth} onClick={() => setMonth(addDays(`${month}-28`, 7).slice(0, 7))} aria-label="Next month">›</button>
        </div>
        {/* Phase 12 (D-10): proper grid semantics — grid > row > columnheader / gridcell > button. Tab still reaches every
            bookable date as before; arrow keys also move between bookable dates (←/→ day, ↑/↓ week). */}
        <div className="cal" role="grid" aria-label="Choose a date" onKeyDown={calendarKeys}>
          <div className="cal-row" role="row">
            {DOW.map((d, i) => <span key={d} className="dow" role="columnheader" aria-label={DOW_FULL[i]}>{d}</span>)}
          </div>
          {weeks.map((week, w) => (
            <div key={w} className="cal-row" role="row">
              {week.map((d, i) => d === null ? (
                <span key={`b${i}`} className="cal-cell" role="gridcell"><span className="day blank" /></span>
              ) : (
                <span key={d.date} className="cal-cell" role="gridcell" aria-selected={date === d.date}>
                  <button className={`day${d.state === 'AVAILABLE' ? ' ok' : ''}${date === d.date ? ' sel' : ''}`} disabled={d.state !== 'AVAILABLE'} data-date={d.date}
                    aria-label={`${longDate(d.date)}${d.state === 'AVAILABLE' ? '' : `, ${stateLabel[d.state] || 'not available'}`}`}
                    onClick={() => { setDate(d.date); setCabinCode(null); setSlotCode(null); setMsg(null); setStep(2); }}>
                    <span>{Number(d.date.slice(8))}<small>{stateLabel[d.state]}</small></span>
                  </button>
                </span>
              ))}
            </div>
          ))}
        </div>
        <p className="help">Bookable up to 30 days ahead, Monday to Saturday. One booking per day.</p>
      </section>
    );
  } else if (step === 2 && day) {
    body = (
      <section className="panel">
        <h1 className="section-title">Choose your cabin · {longDate(day.date)}</h1>
        <div className="cabins">
          {day.cabins.map((c) => (
            <article key={c.code} className={`cabin${cabinCode === c.code ? ' sel' : ''}${c.availableSlotCount === 0 ? ' full' : ''}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="media" src={`/cabins/${cabinKey(c.code)}.svg`} alt={`${c.name} cabin illustration`} />
              <div className="body">
                <div className="name">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/cabins/${cabinKey(c.code)}-icon.svg`} alt="" />
                  <div><b>{c.name}</b><div className="help">{c.descriptor}</div></div>
                </div>
                <span className="help">You + up to {c.maxGuests} guests</span>
                <ul>{c.facilities.map((f) => <li key={f}>{f}</li>)}</ul>
                <span className={c.availableSlotCount ? 'badge badge-ok' : 'badge badge-neutral'}>{c.availableSlotCount ? `${c.availableSlotCount} slots free` : 'Fully booked'}</span>
                {orig && (c.maxGuests < orig.guests.length || (needsScreen && !c.hasPresentationScreen))
                  ? <span className="help">{c.maxGuests < orig.guests.length ? `Fits up to ${c.maxGuests} guests` : 'Needs the Presentation Screen (SURYA)'}</span>
                  : <button className={`btn ${cabinCode === c.code ? 'btn-primary' : 'btn-outline'} btn-sm`} disabled={!c.availableSlotCount} onClick={() => pickCabin(c.code)}>
                      {c.availableSlotCount ? `Select ${c.name}` : 'No slots on this date'}
                    </button>}
              </div>
            </article>
          ))}
        </div>
      </section>
    );
  } else if (step === 3 && cabin && day) {
    const row = (s: SlotCell) => (
      <button key={s.code} className={`slotbtn${slotCode === s.code ? ' sel' : ''}`} disabled={s.state === 'UNAVAILABLE'}
        onClick={() => { setSlotCode(s.code); setMsg(null); setStep(4); }}>
        <span><b>{clock12(s.start)}–{clock12(s.end)}</b> <small>{s.code}</small></span>
        <span>{s.state === 'UNAVAILABLE' ? 'Unavailable' : s.state === 'HELD_BY_YOU' ? 'Held for you' : 'Available'}</span>
      </button>
    );
    body = (
      <section className="panel">
        <h1 className="section-title">Choose a slot · {cabin.name} · {longDate(day.date)}</h1>
        <div className="slots">
          <span className="session">Morning</span>
          {cabin.slots.filter((s) => s.start < '13:00').map(row)}
          {day.nonBookable.map((p) => <div key={p.start} className="slotbreak">{clock12(p.start)}–{clock12(p.end)} · {p.label === 'LUNCH' ? 'Lunch' : 'Buffer'} (not bookable)</div>)}
          <span className="session">Afternoon</span>
          {cabin.slots.filter((s) => s.start >= '13:00').map(row)}
        </div>
        <button className="link" onClick={() => goStep(2)}>Change cabin</button>
      </section>
    );
  } else if (step === 4 && cabin && slot && orig) {
    body = (
      <section className="panel">
        <h1 className="section-title">Meeting details (copied)</h1>
        <p className="body-sm">A reschedule keeps your guests, purpose, agenda, decision maker and special instructions. Only the date, cabin and slot change.</p>
        <dl className="kvs">
          <div><dt>Guests</dt><dd>{orig.guests.map((g) => g.name).join(', ')}</dd></div>
          <div><dt>Purpose</dt><dd>{orig.purpose.otherText ? `Other · ${orig.purpose.otherText}` : orig.purpose.label}</dd></div>
          <div><dt>Decision maker</dt><dd>{DM_OPTIONS.find(([v]) => v === orig.decisionMaker)?.[1]}</dd></div>
          <div><dt>Special instructions</dt><dd>{orig.specialRequirements.map((r) => r.label).join(', ') || 'None'}</dd></div>
        </dl>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
          <button className="btn btn-ghost btn-sm" onClick={() => goStep(3)}><BackIcon />Back</button>
          <button className="btn btn-primary btn-sm" disabled={busy} onClick={toReview}>Review reschedule</button>
        </div>
      </section>
    );
  } else if (step === 4 && cabin && slot) {
    const shownSpecials = specials.filter((s) => cabin.hasPresentationScreen || !s.requiresPresentationScreen);
    const purpose = purposes.find((p) => p.code === purposeCode);
    body = (
      <section className="panel">
        <h1 className="section-title">Meeting details</h1>
        <p className="body-sm">Tell SGK leadership who is coming and what you&apos;d like to discuss.</p>
        <div className="field">
          <span className="label">Guests<em aria-hidden="true">*</em></span>
          <span className="help">{cabin.name} fits you and up to {cabin.maxGuests} guests. Name and mobile are required for every guest.</span>
          {guests.map((g, i) => (
            <div className="guest" key={i}>
              <div className="row"><b>Guest {i + 1}</b>{guests.length > 1 && <button className="btn btn-ghost btn-sm" onClick={() => setGuests(guests.filter((_, j) => j !== i))}>Remove</button>}</div>
              <div className="grid3">
                <div className="field"><label className="label" htmlFor={`g${i}-name`}>Guest name</label><input id={`g${i}-name`} className="input" value={g.name} onChange={(e) => setGuest(i, 'name', e.target.value)} />{err(`guests.${i}.name`)}</div>
                <div className="field"><label className="label" htmlFor={`g${i}-mobile`}>Guest mobile</label>
                  <span className="input-group"><span className="addon">+91</span><input id={`g${i}-mobile`} className="input" inputMode="numeric" value={g.mobile} onChange={(e) => setGuest(i, 'mobile', e.target.value)} /></span>{err(`guests.${i}.mobile`)}</div>
                <div className="field"><label className="label" htmlFor={`g${i}-email`}>Guest email (optional)</label><input id={`g${i}-email`} className="input" type="email" value={g.email} onChange={(e) => setGuest(i, 'email', e.target.value)} />{err(`guests.${i}.email`)}</div>
              </div>
            </div>
          ))}
          {guests.length < cabin.maxGuests && <button className="btn btn-outline btn-sm" onClick={() => setGuests([...guests, emptyGuest()])}>Add another guest</button>}
          {err('guests')}
        </div>
        <div className="field">
          <span className="label">Purpose of the meeting<em aria-hidden="true">*</em></span>
          <div className="choices">{purposes.map((p) => <button key={p.code} className={`choice${purposeCode === p.code ? ' on' : ''}`} aria-pressed={purposeCode === p.code} onClick={() => setPurposeCode(p.code)}>{p.label}</button>)}</div>
          {purpose?.requiresText && (
            <div className="field"><label className="label" htmlFor="p-other">Describe the purpose<em aria-hidden="true">*</em></label><input id="p-other" className="input" maxLength={120} value={purposeOther} onChange={(e) => setPurposeOther(e.target.value)} />{err('purposeOtherText')}</div>
          )}
          {err('purposeCode')}
        </div>
        <div className="field">
          <label className="label" htmlFor="agenda">Purpose and agenda of your meeting<em aria-hidden="true">*</em></label>
          <textarea id="agenda" className="input" maxLength={1000} value={agenda} onChange={(e) => setAgenda(e.target.value)} />
          <span style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
            {errors.agenda ? err('agenda') : <span className="help">Topic, expected outcome, amount or land size if relevant. At least 50 characters.</span>}
            <span className="counter" aria-live="polite">{agenda.length} / 1000</span>
          </span>
        </div>
        <div className="field">
          <span className="label">Requested decision maker<em aria-hidden="true">*</em></span>
          <div className="choices">{DM_OPTIONS.map(([v, l]) => <button key={v} className={`choice${dm === v ? ' on' : ''}`} type="button" aria-pressed={dm === v} onClick={() => setDm(dm === v ? '' : v)}>{l}</button>)}</div>
          {dm && <span className="help">{LEADER_NAME[dm] ? `Your request goes to the ${LEADER_NAME[dm]}, who decides. SGK admin then confirms.` : 'SGK admin reviews and confirms your request directly; it is not sent to a leader.'}</span>}
          {err('requestedDecisionMaker')}
        </div>
        <div className="field">
          <span className="label">Special instructions</span>
          <div className="chips">
            {shownSpecials.map((s) => {
              const on = reqs.includes(s.code);
              return <button key={s.code} className={`chip${on ? ' on' : ''}`} aria-pressed={on} onClick={() => setReqs(on ? reqs.filter((r) => r !== s.code) : [...reqs, s.code])}>{on ? '✓ ' : ''}{s.label}</button>;
            })}
          </div>
          {cabin.hasPresentationScreen
            ? <span className="help">{cabin.name} has a Presentation Screen for your project presentation, display or video.</span>
            : <span className="help">Presentation, display and video need the Presentation Screen, which only SURYA has. <button className="link" onClick={() => goStep(2)}>Change cabin</button></span>}
          {err('specialRequirements')}
          <label className="label" htmlFor="note">Additional instructions</label>
          <input id="note" className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
          <button className="btn btn-ghost btn-sm" onClick={() => goStep(3)}><BackIcon />Back</button>
          <button className="btn btn-primary btn-sm" disabled={busy} onClick={toReview}>Review booking</button>
        </div>
      </section>
    );
  } else if (step === 5 && cabin && slot && date) {
    const rr = (l: string, v: React.ReactNode, s: number) => (
      <div className="review-row"><span className="label">{l}</span><div>{v}</div>{orig && s === 4 ? <span /> : <button className="btn btn-ghost btn-sm" onClick={() => goStep(s)}>Edit</button>}</div>
    );
    const secs = Math.max(0, Math.ceil(leftMs / 1000));
    body = (
      <section className="panel">
        <h1 className="section-title">Review your booking</h1>
        {hold && secs > 0 ? (
          <div className="banner banner-info hold" role="status"><span>Your slot is held for you while you review.</span><b aria-label="Time left">{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}</b></div>
        ) : (
          <div className="banner banner-error hold" role="alert"><span>Your 5-minute hold has ended.</span><button className="btn btn-outline btn-sm" disabled={busy} onClick={placeHold}>Hold this slot again</button></div>
        )}
        {rr('Date', longDate(date), 1)}
        {rr('Cabin', `${cabin.name} · ${cabin.descriptor}`, 2)}
        {rr('Slot', `${clock12(slot.start)}–${clock12(slot.end)} (${slot.code})`, 3)}
        {rr('Guests', orig ? orig.guests.map((g) => `${g.name} · ${g.mobileMasked}`).join(', ') : guests.map((g) => `${g.name} · +91 ${normaliseMobile(g.mobile)}`).join(', '), 4)}
        {rr('Purpose', purposeCode === 'OTHER' ? `Other · ${purposeOther}` : purposes.find((p) => p.code === purposeCode)?.label, 4)}
        {rr('Agenda', <span style={{ whiteSpace: 'pre-wrap' }}>{agenda}</span>, 4)}
        {rr('Decision maker', DM_OPTIONS.find(([v]) => v === dm)?.[1], 4)}
        {rr('Special instructions', [...specials.filter((s) => reqs.includes(s.code)).map((s) => s.label), note].filter(Boolean).join(' · ') || 'None', 4)}
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
          <button className="btn btn-ghost btn-sm" onClick={() => goStep(4)}><BackIcon />Back</button>
          <button className="btn btn-primary btn-sm" disabled={busy || !hold || secs <= 0} onClick={submit}>{orig ? 'Submit reschedule request' : 'Submit booking request'}</button>
        </div>
      </section>
    );
  }

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <ol className="stepper" aria-label="Booking steps">
          {STEPS.map((s, i) => <li key={s} className={step === i + 1 ? 'on' : step > i + 1 ? 'done' : ''} aria-current={step === i + 1 ? 'step' : undefined}>{i + 1} · {s}</li>)}
        </ol>
        <button className="btn btn-ghost btn-sm" onClick={cancelFlow}>Cancel</button>
      </div>
      {orig && <div className="banner banner-info"><b>Rescheduling {orig.referenceId}.</b> Current booking: {orig.cabin.name} · {longDate(orig.date)} · {clock12(orig.slot.start)}–{clock12(orig.slot.end)}. It stays reserved until SGK confirms the new slot.</div>}
      {msg && <div className={`banner ${msg.kind === 'error' ? 'banner-error' : 'banner-info'}`} role="alert">{msg.text}</div>}
      <div className="flow">
        <div style={{ minWidth: 0 }}>{body}</div>
        <aside className="panel summary summary-first" aria-label="Your booking">
          <h2 className="section-title">Your booking</h2>
          <dl>
            <div><dt>Date</dt><dd>{date ? shortDate(date) : '—'}</dd></div>
            <div><dt>Cabin</dt><dd>{cabin?.name ?? '—'}</dd></div>
            <div><dt>Slot</dt><dd>{slot ? `${clock12(slot.start)}–${clock12(slot.end)}` : '—'}</dd></div>
            <div><dt>Guests</dt><dd>{guests.filter((g) => g.name.trim()).length || '—'}</dd></div>
          </dl>
          <p className="help">Your slot is held for 5 minutes once you open Review.</p>
        </aside>
      </div>
    </>
  );
}

export default function Page() {
  return <GpShell>{(me) => <Suspense><BookFlow me={me} /></Suspense>}</GpShell>;
}
