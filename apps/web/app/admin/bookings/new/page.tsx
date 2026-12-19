'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AdminShell } from '../../../../components/AdminShell';
import { MeetingDetailsForm } from '../../../../components/MeetingDetailsForm';
import { PartnerSlotPicker, Pick } from '../../../../components/PartnerSlotPicker';
import { api, ApiCallError } from '../../../../lib/api';
import { LEADER_NAME } from '../../../../lib/booking';
import { Details, detailsBody, emptyDetails } from '../../../../lib/ops';
import { clock12, longDate } from '../../../../lib/time';
import { BackIcon, BackLink } from '../../../../components/BackLink';

interface Partner { id: string; gpId: string; fullName: string; mobile: string; categoryLabel: string; categoryOther: string | null; status: string }
const STEPS = ['Partner', 'Date', 'Cabin', 'Slot', 'Meeting details', 'Review'];

/** Approved Phase 7 design: New manual booking (P7-1, P7-3 = A). Active partners only; the partner's rules; starts Under review. */
function NewManual() {
  const router = useRouter();
  const [q, setQ] = useState('');
  const [partners, setPartners] = useState<Partner[]>([]);
  const [partner, setPartner] = useState<Partner | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [d, setD] = useState<Details>(emptyDetails());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [hold, setHold] = useState<{ holdId: string; holdExpiresAt: string } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (q.trim().length < 2) return setPartners([]);
    const t = setTimeout(() => api<{ items: Partner[] }>(`/admin/growth-partners?status=ACTIVE&q=${encodeURIComponent(q.trim())}`).then((r) => setPartners(r.items)).catch(() => undefined), 200);
    return () => clearTimeout(t);
  }, [q]);

  const step = !partner ? 1 : !pick ? 2 : hold ? 6 : 5;
  const secs = hold ? Math.max(0, Math.ceil((new Date(hold.holdExpiresAt).getTime() - now) / 1000)) : 0;
  const slot = pick?.cabin.slots.find((s) => s.code === pick.slotCode);

  async function release() {
    if (hold) await api(`/admin/booking-holds/${hold.holdId}`, { method: 'DELETE' }).catch(() => undefined);
    setHold(null);
  }
  async function review() {
    if (!partner || !pick) return;
    setBusy(true); setMsg(null); setErrors({});
    try {
      setHold(await api('/admin/booking-holds', { method: 'POST', body: { partnerId: partner.id, date: pick.date, cabinCode: pick.cabin.code, slotCode: pick.slotCode } }));
    } catch (e) {
      setMsg(e instanceof ApiCallError ? e.message : 'Something went wrong.');
    } finally { setBusy(false); }
  }
  async function create() {
    if (!partner || !hold) return;
    setBusy(true); setMsg(null);
    try {
      const b = await api<{ id: string }>('/admin/bookings/manual', { method: 'POST', body: { partnerId: partner.id, holdId: hold.holdId, ...detailsBody(d) } });
      router.push(`/admin/bookings/${b.id}`);
    } catch (e) {
      if (e instanceof ApiCallError && e.details?.fields) setErrors(e.details.fields as Record<string, string>);
      setMsg(e instanceof ApiCallError ? e.message : 'Something went wrong.');
      if (e instanceof ApiCallError && ['SLOT_NO_LONGER_AVAILABLE', 'REVIEW_HOLD_EXPIRED'].includes(e.code)) setHold(null);
      if (e instanceof ApiCallError && e.code === 'VALIDATION_FAILED') await release();
    } finally { setBusy(false); }
  }

  return (
    <>
      <BackLink fallback="/admin/bookings">Back</BackLink>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div><span className="label">Booking requests</span><h1 className="h1">New manual booking</h1></div>
        <Link className="btn btn-ghost btn-sm" href="/admin/bookings" onClick={() => release()}>Cancel</Link>
      </div>
      <ol className="stepper" aria-label="Steps">{STEPS.map((s, i) => <li key={s} className={step === i + 1 ? 'on' : step > i + 1 ? 'done' : ''}>{i + 1} · {s}</li>)}</ol>
      {msg && <div className="banner banner-error" role="alert">{msg}</div>}
      <div className="flow">
        <div style={{ display: 'grid', gap: 18, minWidth: 0 }}>
          <section className="panel">
            <h2 className="section-title">1 · Growth Partner</h2>
            <p className="body-sm">Only Active Growth Partners can be booked for. The request is created in their name and appears in their My bookings.</p>
            <div className="field"><label className="label" htmlFor="ps">Search by name, mobile or GP ID</label><input id="ps" className="input" value={q} onChange={(e) => setQ(e.target.value)} disabled={!!hold} /></div>
            <div style={{ display: 'grid', gap: 8 }}>
              {(partner && !partners.length ? [partner] : partners).map((p) => (
                <button type="button" key={p.id} className={`partner-pick${partner?.id === p.id ? ' on' : ''}`} aria-pressed={partner?.id === p.id} disabled={!!hold}
                  onClick={() => { setPartner(p); setPick(null); }}>
                  <span className="initials">{p.fullName.split(' ').map((x) => x[0]).slice(0, 2).join('')}</span>
                  <span style={{ flex: 1, display: 'grid', gap: 2, minWidth: 0 }}><b>{p.fullName}</b><span className="help">{p.categoryOther ? `Others · ${p.categoryOther}` : p.categoryLabel} · +91 {p.mobile.replace(/^\+91/, '')}</span></span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{p.gpId}</span><span className="badge badge-ok">Active</span>
                </button>
              ))}
            </div>
          </section>
          {partner && (
            <section className="panel">
              <h2 className="section-title">2–4 · Date, cabin and slot</h2>
              <p className="body-sm">Availability is the partner’s own view: booking window, minimum notice, working days, holidays, blocks, other bookings and one booking per day all apply.</p>
              {!hold ? <PartnerSlotPicker key={partner.id} partnerId={partner.id} value={pick} onChange={setPick} /> : <p className="body-sm"><b>{pick?.cabin.name} · {pick && longDate(pick.date)} · {slot && `${clock12(slot.start)}–${clock12(slot.end)}`}</b> — held for this request.</p>}
            </section>
          )}
          {partner && pick && (
            <section className="panel">
              <h2 className="section-title">5 · Meeting details</h2>
              <MeetingDetailsForm value={d} onChange={setD} maxGuests={pick.cabin.maxGuests} hasScreen={pick.cabin.hasPresentationScreen} cabinName={pick.cabin.name} showDecisionMaker errors={errors} />
            </section>
          )}
        </div>
        <aside className="panel summary summary-top" aria-label="Summary">
          <h2 className="section-title">Summary</h2>
          <dl>
            <div><dt>Growth Partner</dt><dd>{partner ? `${partner.fullName} · ${partner.gpId}` : '—'}</dd></div>
            <div><dt>Date</dt><dd>{pick ? longDate(pick.date) : '—'}</dd></div>
            <div><dt>Cabin</dt><dd>{pick ? `${pick.cabin.name} · ${pick.cabin.descriptor}` : '—'}</dd></div>
            <div><dt>Slot</dt><dd>{slot ? `${clock12(slot.start)}–${clock12(slot.end)} · ${slot.code}` : '—'}</dd></div>
            <div><dt>Guests</dt><dd>{d.guests.filter((g) => g.name.trim()).length || '—'}</dd></div>
            <div><dt>Decision maker</dt><dd>{d.requestedDecisionMaker ? (LEADER_NAME[d.requestedDecisionMaker] ?? 'No specific person') : '—'}</dd></div>
          </dl>
          <div className="banner banner-info">Same rules as a partner booking. No Admin overrides.</div>
          <div className="banner" style={{ background: '#FDF3D3', color: '#8A5E00' }}>The request starts <b>Under review</b> and follows the normal path{d.requestedDecisionMaker && LEADER_NAME[d.requestedDecisionMaker] ? `: sent to the ${LEADER_NAME[d.requestedDecisionMaker]}, then SGK admin’s 8-point confirmation.` : ': SGK admin’s 8-point confirmation.'}</div>
          {hold && secs > 0 ? (
            <>
              <div className="banner banner-info hold" role="status"><span>Slot held for this request.</span><b aria-label="Time left">{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}</b></div>
              <button className="btn btn-primary" disabled={busy} onClick={create}>Create booking request</button>
              <button className="btn btn-ghost btn-sm" onClick={release}><BackIcon />Back to edit</button>
            </>
          ) : (
            <>
              {hold && <div className="banner banner-error">The 5-minute hold has ended. Review again to hold the slot.</div>}
              <button className="btn btn-primary" disabled={busy || !partner || !pick} onClick={review}>Review booking</button>
              <p className="help">The slot is held for 5 minutes once you open Review.</p>
            </>
          )}
        </aside>
      </div>
    </>
  );
}

export default function Page() {
  return <AdminShell need="booking.create">{() => <NewManual />}</AdminShell>;
}
