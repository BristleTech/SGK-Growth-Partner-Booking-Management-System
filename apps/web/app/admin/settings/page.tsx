'use client';
import { PageLoading } from '../../../components/PageLoading';
import { useCallback, useEffect, useState } from 'react';
import { AdminShell } from '../../../components/AdminShell';
import { DemoLogin } from '../../../components/DemoLogin';
import { api, ApiCallError } from '../../../lib/api';
import { addDays, clock12, istToday, longDate } from '../../../lib/time';

interface Settings {
  bookingWindowDays: number; minimumNoticeMinutes: number; workingDays: string[]; officeHours: { open: string; close: string };
  reception?: { lateArrivalGraceMinutes: number; graceOptions: number[]; noShowMode: string };
  lastBookableDate: string; noticeOptions: Array<{ minutes: number; label: string }>; officeHoursOptions: { open: string[]; close: string[] };
  slotTemplate: { cabins: Array<{ code: string; name: string; capacityTotal: number; hasPresentationScreen: boolean }>; slots: Array<{ code: string; start: string; end: string }>; nonBookable: Array<{ label: string; start: string; end: string }> };
}
interface Holiday { id: string; date: string; name: string }
const DAYS: Array<[string, string]> = [['MON', 'Mon'], ['TUE', 'Tue'], ['WED', 'Wed'], ['THU', 'Thu'], ['FRI', 'Fri'], ['SAT', 'Sat'], ['SUN', 'Sun']];

/** V0.5 Admin → Booking settings, limited to P4-5 = A: window, notice, office hours, working days, holidays. */
function SettingsScreen() {
  const [s, setS] = useState<Settings | null>(null);
  const [form, setForm] = useState<(Pick<Settings, 'bookingWindowDays' | 'minimumNoticeMinutes' | 'workingDays' | 'officeHours'> & { lateArrivalGraceMinutes?: number }) | null>(null);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [hol, setHol] = useState({ date: '', name: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const x = await api<Settings>('/admin/settings');
    setS(x);
    setForm({ bookingWindowDays: x.bookingWindowDays, minimumNoticeMinutes: x.minimumNoticeMinutes, workingDays: x.workingDays, officeHours: x.officeHours,
      lateArrivalGraceMinutes: x.reception?.lateArrivalGraceMinutes });
    setHolidays(await api<Holiday[]>('/admin/holidays'));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  /** The page-level result of the last Save, shown next to the Save buttons (top and bottom). */
  const [result, setResult] = useState<null | { ok: boolean; text: string }>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!form || !s || saving) return;
    setErrors({});
    setResult(null);
    const unchanged = form.bookingWindowDays === s.bookingWindowDays && form.minimumNoticeMinutes === s.minimumNoticeMinutes
      && JSON.stringify([...form.workingDays].sort()) === JSON.stringify([...s.workingDays].sort())
      && form.officeHours.open === s.officeHours.open && form.officeHours.close === s.officeHours.close
      && (form.lateArrivalGraceMinutes ?? null) === (s.reception?.lateArrivalGraceMinutes ?? null);
    if (unchanged) {
      setResult({ ok: true, text: 'No changes to save.' });
      return;
    }
    setSaving(true);
    try {
      await api('/admin/settings', { method: 'PUT', body: form });
      setResult({ ok: true, text: 'Settings saved. They apply to new bookings at once; existing bookings keep their slots.' });
      await load();
    } catch (e) {
      if (e instanceof ApiCallError && e.details?.fields) {
        setErrors(e.details.fields as Record<string, string>);
        setResult({ ok: false, text: 'Not saved. Correct the settings marked in red, then save again.' });
      } else setResult({ ok: false, text: e instanceof ApiCallError ? e.message : 'Not saved. Something went wrong — try again.' });
    } finally {
      setSaving(false);
    }
  }

  async function addHoliday() {
    setErrors({});
    try {
      await api('/admin/holidays', { method: 'POST', body: hol });
      setHol({ date: '', name: '' });
      load();
    } catch (e) {
      if (e instanceof ApiCallError && e.details?.fields) setErrors(e.details.fields as Record<string, string>);
      else setErrors({ holiday: e instanceof ApiCallError ? e.message : 'Something went wrong.' });
    }
  }

  async function removeHoliday(id: string) {
    await api(`/admin/holidays/${id}`, { method: 'DELETE' }).catch(() => undefined);
    load();
  }

  if (!s || !form) return <PageLoading />;
  const windowEnd = Number.isInteger(form.bookingWindowDays) ? addDays(istToday(), form.bookingWindowDays) : s.lastBookableDate;
  const err = (k: string) => errors[k] && <span className="error" role="alert">{errors[k]}</span>;
  const resultBanner = result && <div className={`banner ${result.ok ? 'banner-info' : 'banner-error'}`} role={result.ok ? 'status' : 'alert'} style={{ justifySelf: 'stretch' }}>{result.text}</div>;

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        <div>
          <h1 className="h1">Booking settings</h1>
          <p className="body-sm">These are SGK policy settings, not fixed rules. Changes apply to new bookings at once; existing bookings keep their slots.</p>
        </div>
        <button className="btn btn-primary btn-sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button>
      </div>
      {resultBanner}
      <div className="setgrid">
        <section className="panel">
          <h2 className="section-title">Booking window</h2>
          <p className="body-sm">How far ahead Growth Partners can book.</p>
          <div className="field">
            <label className="label" htmlFor="windowDays">Days ahead</label>
            <input id="windowDays" className="input" inputMode="numeric" value={String(form.bookingWindowDays)} onChange={(e) => setForm({ ...form, bookingWindowDays: Number(e.target.value) })} />
            <span className="help">Today + {form.bookingWindowDays} days = up to {longDate(windowEnd)}</span>
            {err('bookingWindowDays')}
          </div>
        </section>
        <section className="panel">
          <h2 className="section-title">Minimum advance notice</h2>
          <p className="body-sm">How close to a slot&apos;s start it can still be requested.</p>
          <div className="field">
            <label className="label" htmlFor="notice">Notice</label>
            <select id="notice" className="input" value={form.minimumNoticeMinutes} onChange={(e) => setForm({ ...form, minimumNoticeMinutes: Number(e.target.value) })}>
              {s.noticeOptions.map((o) => <option key={o.minutes} value={o.minutes}>{o.label}</option>)}
            </select>
            {err('minimumNoticeMinutes')}
          </div>
        </section>
        <section className="panel">
          <h2 className="section-title">Office hours</h2>
          <p className="body-sm">Office opening times, shown for information. The 7 bookable slots per cabin (10 AM–1 PM, 3–7 PM) do not change.</p>
          <div className="grid2">
            <div className="field">
              <label className="label" htmlFor="openAt">Opens</label>
              <select id="openAt" className="input" value={form.officeHours.open} onChange={(e) => setForm({ ...form, officeHours: { ...form.officeHours, open: e.target.value } })}>
                {s.officeHoursOptions.open.map((t) => <option key={t} value={t}>{clock12(t)}</option>)}
              </select>
            </div>
            <div className="field">
              <label className="label" htmlFor="closeAt">Closes</label>
              <select id="closeAt" className="input" value={form.officeHours.close} onChange={(e) => setForm({ ...form, officeHours: { ...form.officeHours, close: e.target.value } })}>
                {s.officeHoursOptions.close.map((t) => <option key={t} value={t}>{clock12(t)}</option>)}
              </select>
            </div>
          </div>
          {err('officeHours')}
        </section>
        <section className="panel">
          <h2 className="section-title">Working days</h2>
          <p className="body-sm">Days on which cabins can be booked.</p>
          <div className="chips">
            {DAYS.map(([v, l]) => {
              const on = form.workingDays.includes(v);
              return (
                <button key={v} type="button" className={`chip${on ? ' on' : ''}`} aria-pressed={on}
                  onClick={() => setForm({ ...form, workingDays: on ? form.workingDays.filter((d) => d !== v) : [...form.workingDays, v] })}>
                  {on ? '✓ ' : ''}{l}
                </button>
              );
            })}
          </div>
          {err('workingDays')}
        </section>
        <section className="panel">
          <h2 className="section-title">Holidays</h2>
          <p className="body-sm">Office closed for the whole day.</p>
          {holidays.length ? holidays.map((h) => (
            <div className="hol" key={h.id}>
              <span className="date">{h.date}</span><span className="name">{h.name}</span>
              <button className="btn btn-ghost btn-sm" onClick={() => removeHoliday(h.id)} aria-label={`Remove ${h.name}`}>Remove</button>
            </div>
          )) : <p className="help">No holidays set.</p>}
          <div className="hol">
            <input className="input" type="date" aria-label="Holiday date" min={istToday()} style={{ maxWidth: 180 }} value={hol.date} onChange={(e) => setHol({ ...hol, date: e.target.value })} />
            <input className="input" aria-label="Holiday name" placeholder="Holiday name" style={{ flex: 1, minWidth: 160 }} value={hol.name} onChange={(e) => setHol({ ...hol, name: e.target.value })} />
            <button className="btn btn-outline btn-sm" onClick={addHoliday}>Add</button>
          </div>
          {err('date')}{err('name')}{err('holiday')}
        </section>
        {s.reception && (
          <>
            {/* V0.5 sections: grace period (D12, Admin-editable) and no-show rule (D13: manual in this phase) */}
            <section className="panel">
              <h2 className="section-title">Grace period</h2>
              <p className="body-sm">How late a partner can arrive before reception may mark a no-show.</p>
              <div className="field" style={{ maxWidth: 260 }}>
                <label className="label" htmlFor="grace">Minutes</label>
                <select id="grace" className="input" value={form.lateArrivalGraceMinutes ?? 15} onChange={(e) => setForm({ ...form, lateArrivalGraceMinutes: Number(e.target.value) })}>
                  {s.reception.graceOptions.map((m) => <option key={m} value={m}>{m} minutes</option>)}
                </select>
                {err('lateArrivalGraceMinutes')}
              </div>
            </section>
            <section className="panel">
              <h2 className="section-title">No-show rule</h2>
              <p className="body-sm">What happens when a confirmed partner doesn’t arrive.</p>
              <div className="field" style={{ maxWidth: 420 }}>
                <label className="label" htmlFor="noshow">Rule</label>
                <select id="noshow" className="input" value="MANUAL" disabled><option value="MANUAL">Reception marks it after the grace period</option></select>
              </div>
            </section>
          </>
        )}
        <DemoLogin />
        <section className="panel">
          <h2 className="section-title">Cabins and slot template (locked)</h2>
          <p className="body-sm">
            {s.slotTemplate.cabins.length} cabins × {s.slotTemplate.slots.length} fixed one-hour slots = {s.slotTemplate.cabins.length * s.slotTemplate.slots.length} bookable cabin slots per day. Cabins:{' '}
            {s.slotTemplate.cabins.map((c) => `${c.name} (${c.capacityTotal} people${c.hasPresentationScreen ? ', Presentation Screen' : ''})`).join(', ')}.
          </p>
          <div className="tpl">{s.slotTemplate.slots.map((x) => <span key={x.code}><b>{x.code}</b>{clock12(x.start)}–{clock12(x.end)}</span>)}</div>
          <p className="help">To block a specific cabin slot (maintenance, internal meeting, event), use the Cabin calendar.</p>
        </section>
      </div>
      {/* A second Save at the bottom, so settings changed lower down (grace period) can be saved without scrolling up. */}
      <div style={{ display: 'grid', gap: 10, justifyItems: 'end' }}>
        {resultBanner}
        <button className="btn btn-primary btn-sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button>
      </div>
    </>
  );
}

export default function Page() {
  return <AdminShell need="settings.manage">{() => <SettingsScreen />}</AdminShell>;
}
