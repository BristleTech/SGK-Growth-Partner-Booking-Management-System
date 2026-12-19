'use client';
import { PageLoading } from '../../../../../components/PageLoading';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { AdminShell } from '../../../../../components/AdminShell';
import { LockIcon } from '../../../../../components/LockIcon';
import { MeetingDetailsForm } from '../../../../../components/MeetingDetailsForm';
import { api, ApiCallError } from '../../../../../lib/api';
import { DM_LABEL, STATUS_LABEL, statusClass } from '../../../../../lib/booking';
import { Details, Opt, stripPlus91 } from '../../../../../lib/ops';
import { clock12, longDate } from '../../../../../lib/time';
import { WorkflowBooking } from '../../../../../lib/workflow';
import { BackLink } from '../../../../../components/BackLink';

/** Approved Phase 7 design: Edit booking (P7-4 = A). Guests, purpose, agenda, special requirements and note only. */
function Edit() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [b, setB] = useState<WorkflowBooking | null>(null);
  const [d, setD] = useState<Details | null>(null);
  const [orig, setOrig] = useState<Details | null>(null);
  const [opts, setOpts] = useState<Opt[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<WorkflowBooking>(`/admin/bookings/${id}`).then((x) => {
      setB(x);
      const det: Details = {
        guests: x.guests.map((g) => ({ name: g.name, mobile: stripPlus91(g.mobile ?? ''), email: g.email ?? '' })), purposeCode: x.purpose.code,
        purposeOtherText: x.purpose.otherText ?? '', agenda: x.agenda, requestedDecisionMaker: x.decisionMaker,
        specialRequirements: x.specialRequirements.map((r) => r.code), specialInstructions: x.specialInstructions ?? '',
      };
      setD(det); setOrig(det);
    }).catch(() => undefined);
    Promise.all([api<Opt[]>('/reference-options/MEETING_PURPOSE'), api<Opt[]>('/reference-options/SPECIAL_REQUIREMENT')]).then(([a, c]) => setOpts([...a, ...c])).catch(() => undefined);
  }, [id]);

  const label = (code: string) => opts.find((o) => o.code === code)?.label ?? code;
  const diff = useMemo(() => {
    if (!d || !orig) return [] as Array<[string, string, string]>;
    const out: Array<[string, string, string]> = [];
    const gl = (x: Details) => x.guests.map((g) => `${g.name} (${g.mobile})`).join(', ');
    if (gl(d) !== gl(orig)) out.push(['Guests', gl(orig), gl(d)]);
    if (d.purposeCode !== orig.purposeCode || d.purposeOtherText !== orig.purposeOtherText) out.push(['Purpose', label(orig.purposeCode) + (orig.purposeOtherText ? ` · ${orig.purposeOtherText}` : ''), label(d.purposeCode) + (d.purposeOtherText ? ` · ${d.purposeOtherText}` : '')]);
    if (d.agenda !== orig.agenda) out.push(['Agenda', `${orig.agenda.slice(0, 60)}…`, `${d.agenda.slice(0, 60)}…`]);
    const rl = (x: Details) => [...x.specialRequirements].sort().map(label).join(' · ') || 'None';
    if (rl(d) !== rl(orig)) out.push(['Special instructions', rl(orig), rl(d)]);
    if (d.specialInstructions !== orig.specialInstructions) out.push(['Additional instructions', orig.specialInstructions || 'None', d.specialInstructions || 'None']);
    return out;
  }, [d, orig, opts]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    if (!b || !d) return;
    setBusy(true); setMsg(null); setErrors({});
    try {
      await api(`/admin/bookings/${id}`, { method: 'PATCH', body: {
        version: b.version, guests: d.guests.map((g) => ({ name: g.name.trim(), mobile: g.mobile, email: g.email.trim() || undefined })), purposeCode: d.purposeCode,
        purposeOtherText: d.purposeOtherText.trim() || null, agenda: d.agenda.trim(), specialRequirements: d.specialRequirements, specialInstructions: d.specialInstructions.trim() || null,
      } });
      router.push(`/admin/bookings/${id}?done=edited`);
    } catch (e) {
      if (e instanceof ApiCallError && e.details?.fields) setErrors(e.details.fields as Record<string, string>);
      setMsg(e instanceof ApiCallError ? e.message : 'Something went wrong.');
    } finally { setBusy(false); }
  }

  if (!b || !d) return <PageLoading />;
  return (
    <>
      <BackLink fallback={`/admin/bookings/${id}`}>Back</BackLink>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div><span className="label">Booking · <span style={{ fontFamily: 'var(--font-mono)' }}>{b.referenceId}</span></span><h1 className="h1">Edit booking</h1></div>
        <span className={statusClass(b.status)}>{STATUS_LABEL[b.status]}</span>
      </div>
      {msg && <div className="banner banner-error" role="alert">{msg}</div>}
      <div className="flow">
        <div style={{ display: 'grid', gap: 18, minWidth: 0 }}>
          <section className="panel readonly-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
              <h2 className="section-title">Not editable here</h2><Link className="link" href={`/admin/bookings/${id}/move`}>Change cabin/slot</Link>
            </div>
            <dl className="kvs">
              <div><dt>Growth Partner</dt><dd>{b.partner.name} · {b.partner.gpId}</dd></div>
              <div><dt>Decision maker</dt><dd>{DM_LABEL[b.decisionMaker]}</dd></div>
              <div><dt>Date and slot</dt><dd>{longDate(b.date)} · {clock12(b.slot.start)}–{clock12(b.slot.end)}</dd></div>
              <div><dt>Cabin</dt><dd>{b.cabin.name}</dd></div>
            </dl>
            <span className="locknote"><LockIcon /> Partner and decision maker cannot be changed. Date, cabin and slot change through “Change cabin/slot”.</span>
          </section>
          <section className="panel">
            <h2 className="section-title">Guests and meeting details</h2>
            <MeetingDetailsForm value={d} onChange={setD} maxGuests={b.cabin.capacityTotal - 1} hasScreen={b.cabin.hasPresentationScreen} cabinName={b.cabin.name} showDecisionMaker={false} errors={errors} />
          </section>
        </div>
        <aside className="panel summary summary-top" aria-label="Review changes">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><h2 className="section-title">Review changes</h2><span className={statusClass(b.status)}>{STATUS_LABEL[b.status]}</span></div>
          {diff.length ? <ul className="diff">{diff.map(([f, a, c]) => <li key={f}><span className="help">{f}</span><span><s>{a}</s> → <b>{c}</b></span></li>)}</ul> : <p className="help">No changes yet.</p>}
          {b.status === 'CONFIRMED' && <div className="banner" style={{ background: '#FDF3D3', color: '#8A5E00' }}>This booking is <b>Confirmed</b>. Saving re-runs the 8-point check; the booking stays Confirmed only if every check passes. Otherwise nothing is saved.</div>}
          <p className="help">Every change is saved with its before and after values in the booking history.</p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button className="btn btn-primary btn-sm" disabled={busy || !diff.length} onClick={save}>Save changes</button>
            <Link className="btn btn-ghost btn-sm" href={`/admin/bookings/${id}`}>Cancel</Link>
          </div>
        </aside>
      </div>
    </>
  );
}

export default function Page() {
  return <AdminShell need="booking.modify">{() => <Edit />}</AdminShell>;
}
