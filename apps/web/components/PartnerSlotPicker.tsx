'use client';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { shortDay } from '../lib/ops';
import { addDays, clock12, istToday } from '../lib/time';

export interface Cabin { code: string; name: string; descriptor: string; maxGuests: number; hasPresentationScreen: boolean; availableSlotCount: number; slots: Array<{ code: string; start: string; end: string; state: string }> }
export interface Pick { date: string; cabin: Cabin; slotCode: string }

const LABEL: Record<string, string> = { FULLY_BOOKED: 'Fully booked', HOLIDAY: 'Holiday', NON_WORKING: 'Closed', ALREADY_BOOKED_BY_YOU: 'Booked by partner', OUTSIDE_WINDOW: 'Outside window' };

/** Date → cabin → slot, exactly as the partner would see availability (their rules, incl. one booking per day). */
export function PartnerSlotPicker({ partnerId, value, onChange, currentDateLabel }: { partnerId: string; value: Pick | null; onChange: (p: Pick | null) => void; currentDateLabel?: Record<string, string> }) {
  const [days, setDays] = useState<Array<{ date: string; state: string }>>([]);
  const [date, setDate] = useState<string | null>(value?.date ?? null);
  const [cabins, setCabins] = useState<Cabin[]>([]);
  const [cabinCode, setCabinCode] = useState<string | null>(value?.cabin.code ?? null);
  useEffect(() => {
    const today = istToday();
    const months = [today.slice(0, 7), addDays(today, 31).slice(0, 7)].filter((m, i, a) => a.indexOf(m) === i);
    Promise.all(months.map((m) => api<Array<{ date: string; state: string }>>(`/admin/partner-availability/calendar?partnerId=${partnerId}&month=${m}`)))
      .then((r) => setDays(r.flat().filter((d) => d.date >= today && d.state !== 'OUTSIDE_WINDOW').slice(0, 21)))
      .catch(() => setDays([]));
  }, [partnerId]);
  useEffect(() => {
    if (!date) return;
    api<{ cabins: Cabin[] }>(`/admin/partner-availability?partnerId=${partnerId}&date=${date}`).then((r) => setCabins(r.cabins)).catch(() => setCabins([]));
  }, [partnerId, date]);
  const cabin = cabins.find((c) => c.code === cabinCode) ?? null;
  return (
    <>
      <span className="label">Date</span>
      <div className="chips pick">
        {days.map((d) => (
          <button type="button" key={d.date} className={`chip${date === d.date ? ' on' : ''}`} disabled={d.state !== 'AVAILABLE'} aria-pressed={date === d.date}
            onClick={() => { setDate(d.date); setCabinCode(null); onChange(null); }}>
            {shortDay(d.date)}<small>{currentDateLabel?.[d.date] ?? (d.state === 'AVAILABLE' ? 'Available' : LABEL[d.state] ?? '')}</small>
          </button>
        ))}
      </div>
      {date && (
        <>
          <span className="label">Cabin · {shortDay(date)}</span>
          <div className="chips pick">
            {cabins.map((c) => (
              <button type="button" key={c.code} className={`chip${cabinCode === c.code ? ' on' : ''}`} disabled={!c.availableSlotCount} aria-pressed={cabinCode === c.code}
                onClick={() => { setCabinCode(c.code); onChange(null); }}>
                {c.name}<small>{c.availableSlotCount ? `${c.availableSlotCount} slots` : 'Fully booked'}</small>
              </button>
            ))}
          </div>
        </>
      )}
      {cabin && date && (
        <>
          <span className="label">Slot · {cabin.name}</span>
          <div className="chips pick">
            {cabin.slots.map((s) => (
              <button type="button" key={s.code} className={`chip${value?.slotCode === s.code && value?.cabin.code === cabin.code && value?.date === date ? ' on' : ''}`} disabled={s.state !== 'AVAILABLE'}
                onClick={() => onChange({ date, cabin, slotCode: s.code })}>{clock12(s.start)}</button>
            ))}
          </div>
          <span className="help">Breaks 1:00–1:20 PM, lunch 1:20–2:30 PM and 2:30–3:00 PM are never bookable.</span>
        </>
      )}
    </>
  );
}
