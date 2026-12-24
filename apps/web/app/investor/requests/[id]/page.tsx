'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { InvestorShell } from '../../../../components/InvestorShell';
import { PageLoading } from '../../../../components/PageLoading';
import { Thread } from '../../../../components/IrmThread';
import { api, ApiCallError } from '../../../../lib/api';
import { RequestRow, ThreadMessage, istTime, requestBadge, requestClosed } from '../../../../lib/irm';
import { BackLink } from '../../../../components/BackLink';

/** I09 One request: the conversation with SGK, the outcome when decided, and a reply box while it is open. */
function Request() {
  const { id } = useParams<{ id: string }>();
  const [r, setR] = useState<(RequestRow & { thread: ThreadMessage[] }) | null>(null);
  const [err, setErr] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [sendErr, setSendErr] = useState('');
  const load = useCallback(() => {
    api<RequestRow & { thread: ThreadMessage[] }>(`/investor/requests/${id}`).then(setR)
      .catch((e) => setErr(e instanceof ApiCallError && e.status === 404 ? 'This request is not in your account.' : 'Could not load it. Try again.'));
  }, [id]);
  useEffect(load, [load]);
  const [from, setFrom] = useState('');
  useEffect(() => { const d = new URLSearchParams(window.location.search).get('dealId') ?? ''; if (/^[0-9a-f-]{36}$/i.test(d)) setFrom(d); }, []);
  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setSendErr('');
    try { await api(`/investor/requests/${id}/messages`, { method: 'POST', body: { body: text } }); setText(''); load(); }
    catch (x) { setSendErr(x instanceof ApiCallError ? ((x.details?.fields as Record<string, string>)?.body ?? x.message) : 'Could not send. Try again.'); }
    finally { setBusy(false); }
  }
  if (err) return <div className="banner banner-error">{err}</div>;
  if (!r) return <PageLoading />;
  const closed = requestClosed(r.status);
  return (
    <>
      <BackLink fallback={from ? `/investor/requests?dealId=${from}` : '/investor/requests'}>Back</BackLink>
      <div className="inv-row inv-narrow"><small className="inv-type">{r.kindLabel}{r.projectName ? ` · ${r.projectName}` : ''}</small><span className={requestBadge(r.status)}>{r.statusLabel}</span></div>
      <h1 className="inv-h2">{r.subject}</h1>
      {r.outcome && (
        <div className={`inv-callout inv-narrow${r.status === 'DECLINED' ? ' inv-alert-bad' : ''}`} role="status">
          <b>Outcome{r.closedAt ? ` · ${istTime(r.closedAt)}` : ''}</b><p className="inv-text" style={{ margin: 0 }}>{r.outcome}</p>
        </div>
      )}
      <div className="inv-card inv-narrow"><Thread opening={r.body} openedAt={r.createdAt} openedBy="You" thread={r.thread} /></div>
      {!closed ? (
        <form className="form inv-card inv-narrow" onSubmit={send} noValidate>
          <div className="field">
            <label className="label" htmlFor="rq-reply">Reply to SGK</label>
            <textarea id="rq-reply" className="input" rows={3} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
            {sendErr && <span className="error" role="alert">{sendErr}</span>}
          </div>
          <button className="btn btn-primary" type="submit" disabled={busy || text.trim().length < 2}>Send</button>
        </form>
      ) : <p className="inv-text">This request is closed. <Link className="link" href="/investor/requests/new">Ask a new question</Link> if you need more help.</p>}
    </>
  );
}

export default function Page() {
  return <InvestorShell>{() => <Request />}</InvestorShell>;
}
