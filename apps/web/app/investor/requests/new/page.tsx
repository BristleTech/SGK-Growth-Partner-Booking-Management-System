'use client';
import { FormEvent, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { InvestorShell } from '../../../../components/InvestorShell';
import { api, ApiCallError } from '../../../../lib/api';
import { HoldingCard } from '../../../../lib/irm';
import { BackLink } from '../../../../components/BackLink';

type Kind = 'QUESTION' | 'EXIT' | 'TRANSFER';
const KINDS: Array<[Kind, string, string]> = [
  ['QUESTION', 'Ask a question', 'About payments, returns, documents or the site.'],
  ['EXIT', 'Request early exit', 'SGK reviews it against your agreement and replies with the terms.'],
  ['TRANSFER', 'Transfer my share', 'To a family member or someone else. SGK replies with the steps.'],
];

/** I09 Ask SGK: a question, an early-exit request or a transfer request. */
function NewRequest() {
  const router = useRouter();
  const [kind, setKind] = useState<Kind>('QUESTION');
  const [dealId, setDealId] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [projects, setProjects] = useState<HoldingCard[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState('');
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const k = q.get('kind') as Kind | null;
    if (k && KINDS.some(([x]) => x === k)) setKind(k);
    if (q.get('dealId')) setDealId(q.get('dealId')!);
    if (/^[0-9a-f-]{36}$/i.test(q.get('dealId') ?? '')) setFrom(q.get('dealId')!);
    api<{ items: HoldingCard[] }>('/investor/projects').then((r) => setProjects(r.items)).catch(() => undefined);
  }, []);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(''); setErrors({});
    try {
      const r = await api<{ id: string }>('/investor/requests', { method: 'POST', body: { kind, dealId: dealId || undefined, subject, body } });
      router.push(`/investor/requests/${r.id}${from ? `?dealId=${from}` : ''}`);
    } catch (x) {
      if (x instanceof ApiCallError) { setErrors((x.details?.fields as Record<string, string>) ?? {}); setErr(x.details?.fields ? '' : x.message); } else setErr('Could not send. Try again.');
      setBusy(false);
    }
  }
  return (
    <>
      <BackLink fallback={from ? `/investor/requests?dealId=${from}` : '/investor/requests'}>Back</BackLink>
      <h1 className="inv-h2">Ask SGK</h1>
      <form className="form inv-card inv-narrow" onSubmit={submit} noValidate>
        <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="label">What is it about?</legend>
          {KINDS.map(([k, l, hint]) => (
            <label key={k} className="inv-check"><input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} /> <span>{l}<small>{hint}</small></span></label>
          ))}
        </fieldset>
        <div className="field">
          <label className="label" htmlFor="rq-deal">Investment{kind === 'QUESTION' ? ' (optional)' : <em aria-hidden="true">*</em>}</label>
          <select id="rq-deal" className="input" value={dealId} onChange={(e) => setDealId(e.target.value)}>
            <option value="">{kind === 'QUESTION' ? 'Not about one investment' : 'Choose the investment'}</option>
            {projects.map((p) => <option key={p.dealId} value={p.dealId}>{p.projectName}{p.dealCode ? ` (${p.dealCode})` : ''}</option>)}
          </select>
          {errors.dealId && <span className="error" role="alert">{errors.dealId}</span>}
        </div>
        <div className="field">
          <label className="label" htmlFor="rq-subject">Subject<em aria-hidden="true">*</em></label>
          <input id="rq-subject" className="input" maxLength={150} value={subject} onChange={(e) => setSubject(e.target.value)} />
          {errors.subject && <span className="error" role="alert">{errors.subject}</span>}
        </div>
        <div className="field">
          <label className="label" htmlFor="rq-body">{kind === 'QUESTION' ? 'Your question' : 'Tell us more'}<em aria-hidden="true">*</em></label>
          <textarea id="rq-body" className="input" rows={5} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} />
          {errors.body && <span className="error" role="alert">{errors.body}</span>}
        </div>
        {kind !== 'QUESTION' && <p className="inv-text">Nothing changes in your payments or returns until SGK replies with the outcome.</p>}
        {err && <div className="banner banner-error" role="alert">{err}</div>}
        <button className="btn btn-primary" type="submit" disabled={busy}>Send to SGK</button>
      </form>
    </>
  );
}

export default function Page() {
  return <InvestorShell>{() => <NewRequest />}</InvestorShell>;
}
