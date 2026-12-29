'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../../components/AdminShell';
import { Field, FormModal, IrmTabs, IrmViewOnly, errFields, errText } from '../../../../components/IrmStaff';
import { api } from '../../../../lib/api';
import { ProofChecks, StaffUpdate, istTime, mapLink, metres } from '../../../../lib/irm';
import { PhotoViewer } from '../../../../components/PhotoViewer';

interface Row {
  id: string; projectId: string; projectName: string; milestoneName: string; caption: string | null; marksDone: boolean; status: string; statusLabel: string;
  postedBy: string; submittedAt: string | null; publishedAt: string | null; reviewedAt: string | null; reviewNote: string | null; exceptionGranted: string | null;
  exceptionAsked: { reason: string; at: string | null; distanceM: number | null } | null; photos: number; videos: number; checks: ProofChecks;
}
interface Queue { items: Row[]; counts: { waiting: number; exceptions: number }; oldestDays: number }
const TABS: Array<[string, string]> = [['WAITING', 'Waiting'], ['PUBLISHED', 'Published'], ['SENT_BACK', 'Sent back'], ['REJECTED', 'Rejected']];
type Act = 'publish' | 'send-back' | 'reject' | 'exception';
const ACT: Record<Act, { title: string; line: string; field: string; label: string; button: string; danger?: boolean }> = {
  publish: { title: 'Publish to investors', line: 'Investors in this project and their Growth Partners see it at once and get a notice.', field: '', label: '', button: 'Publish' },
  'send-back': { title: 'Send back to the Project Manager', line: 'Tell them what to re-shoot or fix. Investors see nothing.', field: 'note', label: 'What should they change?', button: 'Send back' },
  reject: { title: 'Reject this update', line: 'It is closed and never shown to investors.', field: 'reason', label: 'Reason', button: 'Reject', danger: true },
  exception: { title: 'Allow capture outside the boundary', line: 'Only for this update. Investors see an “Outside site (allowed)” badge.', field: 'reason', label: 'Why is this allowed?', button: 'Allow' },
};

/** One proof-check line: Pass, or what to look at. */
function CheckList({ c }: { c: ProofChecks }) {
  const rows: Array<[string, string, boolean]> = [
    ['Live capture in app', c.liveCapture ? 'Pass' : 'From gallery', c.liveCapture],
    [c.maxDistanceM === null ? 'Distance from site' : `Distance from site (inside is ${metres(c.radius)})`, c.maxDistanceM === null ? 'No site pin' : metres(c.maxDistanceM), c.inside],
    [`GPS accuracy (worst ±${Math.round(c.worstAccuracyM)} m)`, c.accuracyOk ? 'Pass' : 'Weak', c.accuracyOk],
    ['Phone clock vs server', c.maxClockGapS < 60 ? 'Same' : `${Math.round(c.maxClockGapS / 60)} min`, !c.clockFlag],
    ['Duplicate files', c.duplicates ? String(c.duplicates) : 'None', !c.duplicates],
    ['Virus scan', c.scanned ? 'Clean' : 'Not scanned', c.scanned],
    ['Stamped', c.processing ? `${c.processing} in progress` : c.failed ? `${c.failed} failed` : c.notStamped ? `${c.notStamped} not stamped` : 'All', !c.processing && !c.failed && !c.notStamped],
  ];
  return (
    <dl className="irm-checks">
      {rows.map(([k, v, ok]) => <div key={k}><dt>{k}</dt><dd className={ok ? 'ok' : 'bad'}>{v}</dd></div>)}
      {c.offline && <div><dt>Uploaded later (no signal at site)</dt><dd>Yes</dd></div>}
    </dl>
  );
}

/** A03 Updates to publish: what the Project Managers sent, with the proof checks, before investors see it. */
function Updates({ permissions }: { permissions: string[] }) {
  const [status, setStatus] = useState('WAITING');
  const [q, setQ] = useState<Queue | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [u, setU] = useState<StaffUpdate | null>(null);
  const [act, setAct] = useState<Act | null>(null);
  const [text, setText] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const canPublish = permissions.includes('irm.update.publish');
  // "Publish to N investors": active investors holding each project (from the Projects board).
  const [reach, setReach] = useState<Record<string, number>>({});
  useEffect(() => {
    api<{ projects: Array<{ projectId: string; investors: number }> }>('/irm/admin/projects')
      .then((b) => setReach(Object.fromEntries(b.projects.map((p) => [p.projectId, p.investors])))).catch(() => undefined);
  }, []);
  const reachText = (projectId: string) => (reach[projectId] === undefined ? 'Publish to investors' : `Publish to ${reach[projectId]} investor${reach[projectId] === 1 ? '' : 's'}`);
  useEffect(() => { const id = new URLSearchParams(window.location.search).get('id'); if (id) setOpenId(id); }, []);
  const load = useCallback(() => {
    api<Queue>(`/irm/admin/updates?status=${status}`).then((x) => { setQ(x); setOpenId((o) => o ?? x.items[0]?.id ?? null); }).catch((e) => setErr(errText(e)));
  }, [status]);
  useEffect(load, [load]);
  useEffect(() => {
    setU(null);
    if (openId) api<StaffUpdate>(`/irm/admin/updates/${openId}`).then(setU).catch((e) => setErr(errText(e)));
  }, [openId]);
  async function run() {
    if (!u || !act) return;
    const a = ACT[act];
    setBusy(true); setFields({});
    try {
      await api(`/irm/admin/updates/${u.id}/${act}`, { method: 'POST', body: a.field ? { [a.field]: text } : {} });
      setMsg(act === 'publish' ? 'Published. Investors were told.' : act === 'exception' ? 'Exception allowed. The Project Manager can capture now.' : act === 'reject' ? 'Rejected.' : 'Sent back to the Project Manager.');
      setAct(null); setText('');
      if (act === 'exception') { setU(await api<StaffUpdate>(`/irm/admin/updates/${u.id}`)); load(); } else { setOpenId(null); load(); }
    } catch (e) { const f = errFields(e); setFields(f); if (!Object.keys(f).length) { setAct(null); setErr(errText(e)); } } finally { setBusy(false); }
  }
  const row = q?.items.find((i) => i.id === openId);
  const others = q?.items.filter((i) => i.id !== openId) ?? [];
  const stamp = u?.media.find((m) => m.kind === 'PHOTO') ?? u?.media[0];
  return (
    <>
      <IrmTabs permissions={permissions} />
      <div className="prm-head">
        <div>
          <span className="eyebrow">Investor RM</span>
          <h1 className="h1">Updates to publish</h1>
          <p className="body-sm">Project Managers&apos; site updates. Investors see an update only after you publish it.</p>
        </div>
      </div>
      <IrmViewOnly permissions={permissions} />
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {msg && <div className="banner banner-info" role="status">{msg}</div>}
      <div className="tabs" role="tablist">
        {TABS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={status === k} className={status === k ? 'on' : ''} onClick={() => { setStatus(k); setOpenId(null); setMsg(''); }}>{l}{k === 'WAITING' && q && status === 'WAITING' ? ` (${q.counts.waiting})` : ''}</button>)}
      </div>
      {q && status === 'WAITING' && q.oldestDays >= 2 && <div className="banner banner-warn">The oldest update has waited {q.oldestDays} days.</div>}
      {q && !q.items.length && <section className="panel center" style={{ padding: 32 }}>Nothing here.</section>}
      {q && q.items.length > 0 && (
        <div className="irm-review">
          <section className="panel">
            {!u || !row ? <p className="caption">Loading…</p> : (
              <>
                <div className="inv-row">
                  <div><small className="caption"><Link className="link" href={`/admin/irm/projects/${u.projectId}`}>{u.projectName}</Link> · {u.milestoneName}</small>
                    <h2 className="irm-title">{u.caption || <span className="caption">No caption yet</span>}</h2>
                    <small className="caption">{u.postedBy} · {u.submittedAt ? `sent ${istTime(u.submittedAt)}` : 'not sent yet'} · marks milestone done: {u.marksDone ? 'Yes' : 'No'}</small></div>
                  <span className={`badge ${u.status === 'PUBLISHED' ? 'badge-ok' : u.status === 'REJECTED' ? 'badge-bad' : 'badge-pending'}`}>{u.statusLabel}</span>
                </div>
                {row.exceptionAsked && (
                  <div className="banner banner-warn" style={{ marginTop: 12 }}>
                    <b>Exception asked</b> — {row.exceptionAsked.distanceM !== null ? `${metres(row.exceptionAsked.distanceM)} from the site. ` : ''}“{row.exceptionAsked.reason}”
                    {canPublish && <> <button type="button" className="btn btn-outline btn-sm" onClick={() => { setAct('exception'); setText(''); }}>Allow</button></>}
                  </div>
                )}
                {u.exception.granted && <div className="banner banner-info" style={{ marginTop: 12 }}>Outside the boundary, allowed: {u.exception.granted}</div>}
                {u.reviewNote && <p className="body-sm"><b>{u.status === 'REJECTED' ? 'Reason' : 'Note to PM'}:</b> {u.reviewNote}</p>}
                <div className="irm-media">
                  {u.media.map((m) => (
                    <figure key={m.id}>
                      {m.processing !== 'DONE' ? <div className="irm-media-wait">{m.processing === 'FAILED' ? m.failureReason : 'Stamping…'}</div>
                        : m.kind === 'PHOTO' ? <PhotoViewer src={m.url ?? ''} alt={`Site photo, ${istTime(m.capturedAt)}`} caption={`${u.projectName} · ${istTime(m.capturedAt)} · ±${Math.round(m.accuracyM)} m`} originalUrl={m.originalUrl} />
                          : <video src={m.url ?? ''} controls preload="metadata" />}
                      <figcaption>{istTime(m.capturedAt)} · ±{Math.round(m.accuracyM)} m · {m.distanceM === null ? 'no site pin' : m.inside ? `${metres(m.distanceM)} from centre` : <b className="bad">{metres(m.distanceM)} away</b>}{m.source === 'GALLERY' && <b> · from gallery, GPS and time of upload</b>}{m.clockFlag && <b className="bad"> · clock gap {Math.round(Math.abs(m.timeGapS) / 60)} min</b>}
                        {m.originalUrl && <> · <a className="link" href={m.originalUrl} target="_blank" rel="noopener noreferrer">Original</a></>}</figcaption>
                    </figure>
                  ))}
                </div>
                {stamp && <p className="irm-stamp">{u.projectName} · {istTime(stamp.capturedAt)} IST<br />{stamp.latitude.toFixed(4)}° N, {stamp.longitude.toFixed(4)}° E · ±{Math.round(stamp.accuracyM)} m · {u.postedBy} · <a className="link" href={mapLink(stamp.latitude, stamp.longitude)} target="_blank" rel="noopener noreferrer">Open map</a></p>}
                {canPublish && u.status === 'WAITING' && (
                  <div className="irm-review-actions">
                    <button className="btn btn-primary" disabled={u.checks.processing > 0 || u.checks.failed > 0} onClick={() => setAct('publish')}>{reachText(u.projectId)}</button>
                    <button className="btn btn-outline" onClick={() => { setAct('send-back'); setText(''); }}>Send back to PM</button>
                    <button className="btn btn-ghost" onClick={() => { setAct('reject'); setText(''); }}>Reject</button>
                  </div>
                )}
              </>
            )}
          </section>
          <aside className="irm-side">
            {u && <section className="panel"><h3 className="irm-h">Proof checks</h3><CheckList c={u.checks} />
              <small className="caption">{u.media.filter((m) => m.kind === 'PHOTO').length} photos · {u.media.filter((m) => m.kind === 'VIDEO').length} video{u.media.filter((m) => m.kind === 'VIDEO').length === 1 ? '' : 's'}</small></section>}
            {others.length > 0 && (
              <section className="panel">
                <h3 className="irm-h">{status === 'WAITING' ? 'Also waiting' : 'Others'}</h3>
                {others.map((i) => (
                  <button key={i.id} type="button" className="irm-other" onClick={() => { setOpenId(i.id); setMsg(''); }}>
                    <b>{i.projectName} · {i.milestoneName}</b>
                    <small>{i.exceptionAsked ? 'Exception asked' : i.checks.clockFlag ? `Clock gap ${Math.round(i.checks.maxClockGapS / 60)} min` : !i.checks.liveCapture ? 'From gallery' : !i.checks.inside ? (i.checks.maxDistanceM === null ? 'No site pin' : `${metres(i.checks.maxDistanceM)} from site`) : 'All checks pass'} · {istTime(i.submittedAt ?? i.publishedAt ?? i.reviewedAt)}</small>
                  </button>
                ))}
              </section>
            )}
          </aside>
        </div>
      )}
      {act && u && (
        <FormModal title={ACT[act].title} line={ACT[act].line} error={null} busy={busy} submitLabel={act === 'publish' ? reachText(u.projectId) : ACT[act].button} danger={ACT[act].danger} onCancel={() => setAct(null)} onSubmit={run}>
          {ACT[act].field ? <Field id="why" label={ACT[act].label} error={fields[ACT[act].field]}><textarea id="why" className="input" rows={3} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} /></Field> : null}
        </FormModal>
      )}
    </>
  );
}

export default function Page() {
  return <AdminShell need="irm.view">{(me) => <Updates permissions={me.permissions} />}</AdminShell>;
}
