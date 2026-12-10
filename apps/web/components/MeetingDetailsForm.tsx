'use client';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { DM_OPTIONS, LEADER_NAME } from '../lib/booking';
import { Details, GuestIn, Opt } from '../lib/ops';

/** Guests, purpose, agenda, (decision maker), special instructions — the V0.5 meeting-details block, reused by Admin screens. */
export function MeetingDetailsForm({ value, onChange, maxGuests, hasScreen, cabinName, showDecisionMaker, errors }: {
  value: Details; onChange: (d: Details) => void; maxGuests: number; hasScreen: boolean; cabinName: string; showDecisionMaker: boolean; errors: Record<string, string>;
}) {
  const [purposes, setPurposes] = useState<Opt[]>([]);
  const [specials, setSpecials] = useState<Opt[]>([]);
  useEffect(() => {
    api<Opt[]>('/reference-options/MEETING_PURPOSE').then(setPurposes).catch(() => undefined);
    api<Opt[]>('/reference-options/SPECIAL_REQUIREMENT').then(setSpecials).catch(() => undefined);
  }, []);
  const set = (p: Partial<Details>) => onChange({ ...value, ...p });
  const setGuest = (i: number, k: keyof GuestIn, v: string) => set({ guests: value.guests.map((g, j) => (j === i ? { ...g, [k]: v } : g)) });
  const err = (k: string) => errors[k] && <span className="error" role="alert">{errors[k]}</span>;
  const purpose = purposes.find((p) => p.code === value.purposeCode);
  return (
    <>
      <div className="field">
        <span className="label">Guests<em aria-hidden="true">*</em></span>
        <span className="help">{cabinName} fits the partner and up to {maxGuests} guests. Name and +91 mobile are required for every guest.</span>
        {value.guests.map((g, i) => (
          <div className="guest" key={i}>
            <div className="row"><b>Guest {i + 1}</b>{value.guests.length > 1 && <button type="button" className="btn btn-ghost btn-sm" onClick={() => set({ guests: value.guests.filter((_, j) => j !== i) })}>Remove</button>}</div>
            <div className="grid3">
              <div className="field"><label className="label" htmlFor={`mg${i}n`}>Guest name</label><input id={`mg${i}n`} className="input" value={g.name} onChange={(e) => setGuest(i, 'name', e.target.value)} />{err(`guests.${i}.name`)}</div>
              <div className="field"><label className="label" htmlFor={`mg${i}m`}>Guest mobile</label><span className="input-group"><span className="addon">+91</span><input id={`mg${i}m`} className="input" inputMode="numeric" value={g.mobile} onChange={(e) => setGuest(i, 'mobile', e.target.value)} /></span>{err(`guests.${i}.mobile`)}</div>
              <div className="field"><label className="label" htmlFor={`mg${i}e`}>Guest email (optional)</label><input id={`mg${i}e`} className="input" type="email" value={g.email} onChange={(e) => setGuest(i, 'email', e.target.value)} />{err(`guests.${i}.email`)}</div>
            </div>
          </div>
        ))}
        {value.guests.length < maxGuests && <div><button type="button" className="btn btn-outline btn-sm" onClick={() => set({ guests: [...value.guests, { name: '', mobile: '', email: '' }] })}>Add another guest</button></div>}
        {err('guests')}
      </div>
      <div className="field">
        <span className="label">Purpose of the meeting<em aria-hidden="true">*</em></span>
        <div className="chips">{purposes.map((p) => <button type="button" key={p.code} className={`chip${value.purposeCode === p.code ? ' on' : ''}`} aria-pressed={value.purposeCode === p.code} onClick={() => set({ purposeCode: p.code })}>{value.purposeCode === p.code ? '✓ ' : ''}{p.label}</button>)}</div>
        {purpose?.requiresText && <div className="field"><label className="label" htmlFor="md-other">Describe the purpose<em aria-hidden="true">*</em></label><input id="md-other" className="input" maxLength={120} value={value.purposeOtherText} onChange={(e) => set({ purposeOtherText: e.target.value })} />{err('purposeOtherText')}</div>}
        {err('purposeCode')}
      </div>
      <div className="field">
        <label className="label" htmlFor="md-agenda">Purpose and agenda of the meeting<em aria-hidden="true">*</em></label>
        <textarea id="md-agenda" className="input" maxLength={1000} value={value.agenda} onChange={(e) => set({ agenda: e.target.value })} />
        <span style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>{errors.agenda ? err('agenda') : <span className="help">At least 50 characters</span>}<span className="counter" aria-live="polite">{value.agenda.length} / 1000</span></span>
      </div>
      {showDecisionMaker && (
        <div className="field">
          <span className="label">Requested decision maker<em aria-hidden="true">*</em></span>
          <div className="chips">{DM_OPTIONS.map(([v, l]) => <button type="button" key={v} className={`chip${value.requestedDecisionMaker === v ? ' on' : ''}`} aria-pressed={value.requestedDecisionMaker === v} onClick={() => set({ requestedDecisionMaker: value.requestedDecisionMaker === v ? '' : v })}>{value.requestedDecisionMaker === v ? '✓ ' : ''}{l}</button>)}</div>
          {value.requestedDecisionMaker && <span className="help">{LEADER_NAME[value.requestedDecisionMaker] ? `The request goes to the ${LEADER_NAME[value.requestedDecisionMaker]}, who decides. SGK admin then confirms.` : 'SGK admin reviews and confirms the request directly.'}</span>}
          {err('requestedDecisionMaker')}
        </div>
      )}
      <div className="field">
        <span className="label">Special instructions</span>
        <div className="chips">{specials.filter((s) => hasScreen || !s.requiresPresentationScreen).map((s) => {
          const on = value.specialRequirements.includes(s.code);
          return <button type="button" key={s.code} className={`chip${on ? ' on' : ''}`} aria-pressed={on} onClick={() => set({ specialRequirements: on ? value.specialRequirements.filter((r) => r !== s.code) : [...value.specialRequirements, s.code] })}>{on ? '✓ ' : ''}{s.label}</button>;
        })}</div>
        {!hasScreen && <span className="help">Presentation, display and video need the Presentation Screen, which only SURYA has.</span>}
        {err('specialRequirements')}
        <label className="label" htmlFor="md-note">Additional instructions</label>
        <input id="md-note" className="input" maxLength={500} value={value.specialInstructions} onChange={(e) => set({ specialInstructions: e.target.value })} />
      </div>
    </>
  );
}
