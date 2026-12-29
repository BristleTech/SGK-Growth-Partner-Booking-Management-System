'use client';
import Link from 'next/link';
import { ReactNode, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { FeedItem, InvestorApproval, InvestorMaterials, InvestorMilestone, InvestorProgress, approvalBadge, day, istTime, milestoneBadge, qty } from '../lib/irm';
import { openBlob } from './InvestorParts';
import { PhotoViewer } from './PhotoViewer';

const tone = (m: InvestorMilestone) => (m.status === 'DONE' ? 'done' : m.status === 'DELAYED' ? 'bad' : m.status === 'IN_PROGRESS' ? 'now' : '');

/** Shows the loading / error state of a tab and then its content. */
export function useTab<T>(path: string): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => { setError(null); api<T>(path).then(setData).catch(() => setError('Could not load this. Try again.')); }, [path, n]);
  return { data, error, reload: () => setN((x) => x + 1) };
}
export function TabState({ error, children }: { error: string | null; children: ReactNode }) {
  if (error) return <div className="banner banner-error" role="alert">{error}</div>;
  return <>{children ?? <p className="caption">Loading…</p>}</>;
}

function Milestone({ m }: { m: InvestorMilestone }) {
  return (
    <div className={`inv-ms ${tone(m)}`}>
      <div className="inv-row"><b>{m.name}</b><span className={milestoneBadge(m.status)}>{m.label}</span></div>
      <small className="caption">
        {m.status === 'DONE' && m.doneAt ? `Done ${day(m.doneAt.slice(0, 10), true)}` : m.revisedEnd ? `Was ${day(m.plannedEnd, true)} · now ${day(m.revisedEnd, true)}` : m.plannedEnd ? `Planned ${m.plannedStart ? `${day(m.plannedStart, true)} – ` : ''}${day(m.plannedEnd, true)}` : 'Dates to be set'}
        {m.publishedUpdates ? ` · ${m.publishedUpdates} site update${m.publishedUpdates === 1 ? '' : 's'}` : ''}
      </small>
      {m.revisedReason && <small className="caption">Why the date moved: {m.revisedReason}</small>}
      {m.holdReason && <small className="caption">On hold: {m.holdReason}</small>}
      {m.waitingFor && <small className="caption">Starts after {m.waitingFor} is approved.</small>}
    </div>
  );
}

/** I02 Progress tab: overall %, the current phase, every phase with its milestones, and (Phase 3) the site update feed. */
/** A 5-minute link to one stamped photo or video (only for an investor in that project). */
export function useMediaUrl(mediaId: string | undefined, gpDealId?: string) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!mediaId) return;
    let live = true;
    api<{ url: string }>(gpDealId ? `/prm/deals/${gpDealId}/irm/media/${mediaId}/url` : `/investor/media/${mediaId}/url`).then((r) => { if (live) setUrl(r.url); }).catch(() => undefined);
    return () => { live = false; };
  }, [mediaId, gpDealId]);
  return url;
}

function FeedCard({ f, gpDealId }: { f: FeedItem; gpDealId?: string }) {
  const first = f.media.find((m) => m.kind === 'PHOTO') ?? f.media[0];
  const url = useMediaUrl(first?.kind === 'PHOTO' ? first.id : undefined, gpDealId);
  const photos = f.media.filter((m) => m.kind === 'PHOTO').length;
  const videos = f.media.length - photos;
  const Wrap = ({ children }: { children: ReactNode }) => (gpDealId ? <div className="inv-feed">{children}</div> : <Link href={`/investor/updates/${f.id}`} className="inv-feed">{children}</Link>);
  return (
    <Wrap>
      <span className="inv-feed-img">{url ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={url} alt="" /> : first?.kind === 'VIDEO' ? '▶' : ''}</span>
      <span className="inv-feed-body">
        <small className="caption">{f.milestoneName}{f.marksDone ? ' · Done' : ''}</small>
        <b>{f.note}</b>
        <small className="caption">{istTime(f.publishedAt)} · {photos} photo{photos === 1 ? '' : 's'}{videos ? ` · ${videos} video${videos === 1 ? '' : 's'}` : ''}</small>
        {f.exception ? <span className="badge badge-pending">Outside site (allowed)</span> : f.insideSite ? <small className="caption">Inside site ✓</small> : null}
      </span>
    </Wrap>
  );
}

/** Site updates published for this project, newest first, 10 at a time. */
function Feed({ dealId, first, next, gp }: { dealId: string; first: FeedItem[]; next: string | null; gp?: boolean }) {
  const [items, setItems] = useState(first);
  const [cursor, setCursor] = useState(next);
  const [busy, setBusy] = useState(false);
  async function more() {
    if (!cursor) return;
    setBusy(true);
    try {
      const r = await api<InvestorProgress>(`${gp ? `/prm/deals/${dealId}/irm` : `/investor/projects/${dealId}`}/progress?before=${encodeURIComponent(cursor)}`);
      setItems((l) => [...l, ...r.feed]); setCursor(r.nextCursor);
    } catch { /* keep what is shown */ } finally { setBusy(false); }
  }
  return (
    <div className="inv-card inv-list">
      <b className="inv-h3">Site updates</b>
      {!items.length && <p className="inv-text">No site update yet. You get a notice when SGK posts photos and videos from the site.</p>}
      {items.map((f) => <FeedCard key={f.id} f={f} gpDealId={gp ? dealId : undefined} />)}
      {cursor && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={more}>Load more</button>}
    </div>
  );
}

/** gp: the Growth Partner's view of their own GPI (G01), through /prm/deals/:id/irm. */
export function ProgressTab({ dealId, feed, gp }: { dealId: string; feed?: (p: InvestorProgress) => ReactNode; gp?: boolean }) {
  const { data: p, error } = useTab<InvestorProgress>(gp ? `/prm/deals/${dealId}/irm/progress` : `/investor/projects/${dealId}/progress`);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (!p || error) return <TabState error={error}>{null}</TabState>;
  if (!p.setUp) return <div className="inv-card"><p className="inv-text">SGK will show the site progress here once the project plan is ready.</p></div>;
  const cur = (p.phaseIndex ?? 1) - 1; // phaseIndex counts from 1
  return (
    <>
      <div className="inv-card inv-prog-head">
        <span className="inv-ring" style={{ ['--p' as string]: p.progress }} aria-label={`${p.progress}% complete`}><b>{p.progress}%</b></span>
        <div>
          <small className="caption">{p.kindLabel} · phase {cur + 1} of {p.phases.length}</small>
          <b className="inv-h3" style={{ display: 'block' }}>{p.phaseName ?? 'Not started'}</b>
          {p.milestoneName && <small className="caption">Now: {p.milestoneName}</small>}
          <small className="caption" style={{ display: 'block' }}>{p.done} of {p.milestones} milestones done{p.delayed ? ` · ${p.delayed} delayed` : ''}</small>
        </div>
      </div>
      <div className="inv-split has-aside even">
      <div className="inv-body">{feed ? feed(p) : <Feed dealId={dealId} first={p.feed ?? []} next={p.nextCursor ?? null} gp={gp} />}</div>
      <div className="inv-aside">
      <div className="inv-card">
        {p.phases.map((ph, i) => {
          const on = open[ph.id] ?? i === cur;
          return (
            <div key={ph.id} className="inv-phase">
              <button type="button" aria-expanded={on} onClick={() => setOpen({ ...open, [ph.id]: !on })}>
                <span>{i + 1}. {ph.name}</span><small className="caption">{ph.done}/{ph.total} {on ? '▾' : '▸'}</small>
              </button>
              {on && ph.milestones.map((m) => <Milestone key={m.id} m={m} />)}
            </div>
          );
        })}
      </div>
      <p className="caption">Progress counts finished milestones fully and those in progress as half. Delayed means past the planned date.</p>
      </div>
      </div>
    </>
  );
}

/** I04 Approvals tab: government approvals and their status; the letter opens as a view-only copy with your name on it. */
export function ApprovalsTab({ dealId }: { dealId: string }) {
  const { data, error } = useTab<{ inPlace: number; total: number; approvals: InvestorApproval[] }>(`/investor/projects/${dealId}/approvals`);
  if (!data || error) return <TabState error={error}>{null}</TabState>;
  return (
    <>
      <div className="inv-card">
        <div className="inv-row"><span>Approvals in place</span><b>{data.inPlace} of {data.total}</b></div>
        <small className="caption">Site work that needs an approval cannot start until it is approved.</small>
      </div>
      <div className="inv-card inv-list two">
        {data.approvals.map((a) => (
          <div key={a.id} className="inv-li col">
            <div className="inv-row"><b>{a.name}</b><span className={approvalBadge(a.status)}>{a.statusLabel}</span></div>
            <small className="caption">
              {a.authority ?? ''}{a.status === 'APPROVED' && a.approvedOn ? ` · approved ${day(a.approvedOn)}` : a.expectedOn ? ` · expected ${day(a.expectedOn)}` : a.appliedOn ? ` · applied ${day(a.appliedOn)}` : ''}
              {a.number ? ` · No. ${a.number}` : ''}{a.validUntil ? ` · valid to ${day(a.validUntil)}` : ''}
            </small>
            {a.remark && <small className="caption">{a.remark}</small>}
            {a.canViewLetter && <button type="button" className="link" style={{ justifySelf: 'start' }} onClick={() => openBlob(`/investor/approvals/${a.id}/letter`)}>View letter</button>}
          </div>
        ))}
        {data.approvals.length === 0 && <p className="inv-text">Approvals for this project show here as SGK applies for them.</p>}
      </div>
      <p className="caption">Letters open as a view-only copy with your name on it. Please do not share them.</p>
    </>
  );
}

function MaterialPhoto({ id, alt }: { id: string | undefined; alt: string }) {
  const url = useMediaUrl(id);
  return <span className="inv-feed-img">{url ? <PhotoViewer src={url} alt={alt} caption={alt} /> : ''}</span>;
}

/** I05 Materials tab: what arrived at the site (material, quantity, date, stamped site photo) and test results SGK shares. */
export function MaterialsTab({ dealId }: { dealId: string }) {
  const { data, error } = useTab<InvestorMaterials>(`/investor/projects/${dealId}/materials`);
  if (!data || error) return <TabState error={error}>{null}</TabState>;
  const sum = data.summary;
  return (
    <>
      {sum && (sum.thisMonth > 0 || sum.totals.length > 0) && (
        <div className="inv-tiles light inv-mat-tiles">
          <div><span>This month</span><b>{sum.thisMonth}</b><small>{sum.thisMonth === 1 ? 'delivery' : 'deliveries'}</small></div>
          {sum.totals.slice(0, 5).map((t) => (
            <div key={`${t.material}|${t.unit}`}><span>{t.material}</span><b>{qty(t.quantity, t.unit)}</b><small>so far</small></div>
          ))}
        </div>
      )}
      <div className={`inv-split${data.quality.length ? ' has-aside' : ''}`}>
      <div className="inv-body"><div className="inv-card">
        <b className="inv-h3">Materials at the site</b>
        {!data.arrivals.length && <p className="inv-text">No material arrivals shown yet. Each arrival appears here with a photo taken at the site.</p>}
        {data.arrivals.map((a) => (
          <div key={a.id} className="inv-mat">
            <MaterialPhoto id={a.photos[0]?.id} alt={`${a.material} at the site`} />
            <span className="inv-feed-body">
              <b>{a.material}</b>
              <span>{qty(a.quantity, a.unit)}</span>
              <small className="caption">Arrived {day(a.arrivedOn)}{a.milestoneName ? ` · for ${a.milestoneName}` : ''}</small>
              {a.photos[0] && <small className="caption">GPS-stamped photo · {istTime(a.photos[0].capturedAt)}</small>}
            </span>
          </div>
        ))}
      </div>
      </div>
      {data.quality.length > 0 && (
        <div className="inv-aside"><div className="inv-card inv-list">
          <b className="inv-h3">Quality tests</b>
          {data.quality.map((q) => (
            <div key={q.id} className="inv-li col">
              <div className="inv-row"><b>{q.title}</b>{q.passed !== null && <span className={`badge ${q.passed ? 'badge-ok' : 'badge-bad'}`}>{q.passed ? 'Pass' : 'Fail'}</span>}</div>
              <small className="caption">{q.kindLabel} · {q.result} · tested {day(q.testedOn)}{q.milestoneName ? ` · ${q.milestoneName}` : ''}</small>
              {q.hasReport && <button type="button" className="link" style={{ justifySelf: 'start' }} onClick={() => openBlob(`/investor/quality-records/${q.id}/report`)}>View report</button>}
            </div>
          ))}
        </div></div>
      )}
      </div>
      <p className="caption">Supplier names and prices are not shown. Every photo is taken live at the site with GPS and time stamped on it.</p>
    </>
  );
}
