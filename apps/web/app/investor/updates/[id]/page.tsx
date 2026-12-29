'use client';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { InvestorShell } from '../../../../components/InvestorShell';
import { PageLoading } from '../../../../components/PageLoading';
import { useMediaUrl } from '../../../../components/InvestorProgress';
import { api, ApiCallError } from '../../../../lib/api';
import { InvestorUpdate, istTime, mapLink, metres } from '../../../../lib/irm';
import { BackLink } from '../../../../components/BackLink';
import { PhotoViewer } from '../../../../components/PhotoViewer';

const MS_LABEL: Record<string, string> = { DONE: 'Done', IN_PROGRESS: 'In progress', NOT_STARTED: 'Not started', ON_HOLD: 'On hold', DELAYED: 'Delayed' };

function Shot({ m, label }: { m: InvestorUpdate['media'][number]; label: string }) {
  const url = useMediaUrl(m.id);
  return (
    <figure className="inv-shot">
      {!url ? <div className="inv-feed-img" style={{ width: '100%', height: 200 }}>…</div>
        : m.kind === 'PHOTO' ? <PhotoViewer src={url} alt={label} caption={`${m.source === 'GALLERY' ? 'Uploaded' : 'Taken'} ${istTime(m.capturedAt)} IST`} />
          : <video src={url} controls playsInline preload="metadata" aria-label={label} />}
      <figcaption>{m.kind === 'VIDEO' ? `Video${m.durationS ? ` · ${Math.round(m.durationS)} s` : ''} · ` : ''}{m.source === 'GALLERY' ? 'uploaded from gallery' : 'taken'} {istTime(m.capturedAt)} IST</figcaption>
    </figure>
  );
}

/** I03 Site update: the stamped photos and videos, what was done, and the checks SGK ran on them. */
function Update() {
  const { id } = useParams<{ id: string }>();
  const [u, setU] = useState<InvestorUpdate | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    api<InvestorUpdate>(`/investor/updates/${id}`).then(setU).catch((e) => setErr(e instanceof ApiCallError ? e.message : 'Could not load this update.'));
  }, [id]);
  if (!u) return err ? <><BackLink fallback="/investor">My projects</BackLink><div className="banner banner-error">{err}</div></> : <PageLoading />;
  const pr = u.proof;
  return (
    <>
      <BackLink fallback={`/investor/projects/${u.dealId}`}>{u.projectName}</BackLink>
      <div>
        <small className="caption">{u.phaseName} · {u.milestoneName}</small>
        <h1 className="inv-h2">{u.note}</h1>
        <small className="caption">Milestone now: <b>{MS_LABEL[u.milestoneStatus] ?? u.milestoneStatus}</b>{u.marksDone ? ' · this update finished it' : ''}</small>
      </div>
      {u.exception && <div className="inv-callout"><b>Outside site (allowed)</b><span>Some shots were taken away from the site boundary, for example at a yard where parts are made. SGK checked and allowed it.</span></div>}
      <div className="inv-split has-aside">
      <div className="inv-body"><div className="inv-shots">{u.media.map((m, i) => <Shot key={m.id} m={m} label={`Site ${m.kind === 'PHOTO' ? 'photo' : 'video'} ${i + 1}`} />)}</div></div>
      <div className="inv-aside">
      <div className="inv-card">
        <b className="inv-h3">Checks</b>
        <dl className="inv-checks">
          <div><dt>Taken live in the SGK app</dt><dd>{pr.liveCapture ? 'Yes' : 'No, some are from the phone’s gallery'}</dd></div>
          {pr.maxDistanceM !== null && <div><dt>{pr.liveCapture ? 'At the site' : 'Uploaded from'}</dt><dd className={pr.inside ? '' : 'warn'}>{pr.liveCapture && pr.inside ? `Yes · within ${metres(pr.maxDistanceM)} of the centre` : `Up to ${metres(pr.maxDistanceM)} from the site centre`}</dd></div>}
          <div><dt>GPS accuracy</dt><dd>±{Math.round(pr.worstAccuracyM)} m</dd></div>
          {pr.capturedAt && <div><dt>{pr.liveCapture ? 'Taken' : 'Taken or uploaded'}</dt><dd>{istTime(pr.capturedAt)} IST</dd></div>}
          <div><dt>Checked by SGK before showing</dt><dd>{pr.reviewed ? 'Yes' : 'Published directly'}</dd></div>
        </dl>
        {pr.latitude !== null && pr.longitude !== null && (
          <div className="inv-row">
            <span className="caption">{pr.latitude.toFixed(5)}, {pr.longitude.toFixed(5)}</span>
            <a className="link" href={mapLink(pr.latitude, pr.longitude)} target="_blank" rel="noopener noreferrer">Open map</a>
          </div>
        )}
      </div>
      <p className="caption">Posted by {u.postedBy} ({u.postedByRole}) · published {istTime(u.publishedAt)}. Each photo and video carries the site name, time and GPS stamped on it.</p>
      </div>
      </div>
    </>
  );
}

export default function Page() {
  return <InvestorShell>{() => <Update />}</InvestorShell>;
}
