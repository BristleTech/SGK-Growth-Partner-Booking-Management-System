import { DM_LABEL } from '../lib/booking';
import { clock12, longDate } from '../lib/time';
import { HISTORY_LABEL, WorkflowBooking } from '../lib/workflow';

/** Shared read-only facts for Admin and leadership booking screens. */
export function BookingFacts({ b, showFullMobiles }: { b: WorkflowBooking; showFullMobiles?: boolean }) {
  const dl = (l: string, v: React.ReactNode) => <div><dt>{l}</dt><dd>{v}</dd></div>;
  return (
    <>
      <section className="panel">
        <h2 className="section-title">{b.cabin.name} · {longDate(b.date)} · {clock12(b.slot.start)}–{clock12(b.slot.end)}</h2>
        <dl className="kvs">
          {dl('Growth Partner', `${b.partner.name} · ${b.partner.gpId ?? ''}`)}
          {dl('Category', b.partner.category)}
          {dl('Partner mobile', b.partner.mobile)}
          {dl('Decision maker', DM_LABEL[b.decisionMaker])}
          {dl('Purpose', b.purpose.otherText ? `Other · ${b.purpose.otherText}` : b.purpose.label)}
          {dl('Special requirements', b.specialRequirements.length ? b.specialRequirements.map((r) => r.label).join(', ') : 'None')}
        </dl>
        {b.specialInstructions && <p className="body-sm"><b>Additional instructions:</b> {b.specialInstructions}</p>}
        <div><span className="label">Agenda</span><p className="body-sm" style={{ whiteSpace: 'pre-wrap' }}>{b.agenda}</p></div>
      </section>
      <section className="panel">
        <h2 className="section-title">Guests ({b.guests.length})</h2>
        <ul className="history">
          {b.guests.map((g, i) => (
            <li key={i}><b>{g.name}</b> · {showFullMobiles && g.mobile ? g.mobile : g.mobileMasked}{g.email ? ` · ${g.email}` : ''}
              {g.nameDiffersFromRecord ? <span className="badge badge-pending" style={{ marginLeft: 8 }}>Name differs from guest record</span> : null}</li>
          ))}
        </ul>
      </section>
      {b.history && (
        <section className="panel">
          <h2 className="section-title">History</h2>
          <ul className="history">
            {b.history.map((h, i) => (
              <li key={i}><time>{new Date(h.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} · {h.actorType === 'STAFF' ? h.actorRole : h.actorType === 'SYSTEM_JOB' ? 'System' : 'Growth Partner'}</time>
                {HISTORY_LABEL[h.action] ?? h.action}{typeof h.metadata?.reason === 'string' ? ` · ${h.metadata.reason}` : ''}{typeof h.metadata?.note === 'string' ? ` · “${h.metadata.note}”` : ''}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
