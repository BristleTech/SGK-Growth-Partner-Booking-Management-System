'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { InvestorShell } from '../../../components/InvestorShell';
import { PageLoading } from '../../../components/PageLoading';
import { api } from '../../../lib/api';
import { RequestRow, day, requestBadge } from '../../../lib/irm';

/** I09 My questions and requests: everything the investor asked SGK, newest first. */
function Requests() {
  const [items, setItems] = useState<RequestRow[] | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => { api<{ items: RequestRow[] }>('/investor/requests').then((r) => setItems(r.items)).catch(() => setErr(true)); }, []);
  if (err) return <div className="banner banner-error">Could not load your requests. Try again.</div>;
  if (!items) return <PageLoading />;
  return (
    <>
      <Link className="inv-back link" href="/investor/projects">‹ Back</Link>
      <div className="inv-row"><h1 className="inv-h2">My questions</h1><Link className="btn btn-primary btn-sm" href="/investor/requests/new">Ask SGK</Link></div>
      <p className="inv-text">SGK answers here and by email. Exit and transfer requests are also tracked here.</p>
      <div className="inv-card inv-list">
        {items.map((r) => (
          <Link key={r.id} className="inv-li" href={`/investor/requests/${r.id}`}>
            <span><b>{r.subject}</b><small>{r.kindLabel}{r.projectName ? ` · ${r.projectName}` : ''} · {day(r.createdAt.slice(0, 10), true)}{r.lastFrom === 'STAFF' && !r.closedAt ? ' · SGK replied' : ''}</small></span>
            <span className={requestBadge(r.status)}>{r.statusLabel}</span>
          </Link>
        ))}
        {items.length === 0 && <p className="inv-text" style={{ padding: '12px 0' }}>No questions yet. Tap Ask SGK to send one.</p>}
      </div>
    </>
  );
}

export default function Page() {
  return <InvestorShell>{() => <Requests />}</InvestorShell>;
}
