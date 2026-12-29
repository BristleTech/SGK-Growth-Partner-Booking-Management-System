'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { InvestorShell } from '../../../components/InvestorShell';
import { adviceFor, openFile } from '../../../components/InvestorParts';
import { PageLoading } from '../../../components/PageLoading';
import { api } from '../../../lib/api';
import { MoneyItem, day, inr } from '../../../lib/irm';

type Filter = 'ALL' | 'PAID_IN' | 'PAID_OUT';

/** I08 Money: every payment you made and every payout SGK made to you, newest first, with receipts and advices. */
function Money() {
  const [data, setData] = useState<{ items: MoneyItem[]; totals: { paidIn: number; paidOut: number } } | null>(null);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState<Filter>('ALL');
  useEffect(() => { api<typeof data>('/investor/money').then(setData).catch(() => setError(true)); }, []);
  if (error) return <div className="banner banner-error">Could not load your money screen. Try again.</div>;
  if (!data) return <PageLoading />;
  const items = data.items.filter((x) => filter === 'ALL' || x.type === filter);
  return (
    <>
      <h1 className="inv-h2">Money</h1>
      <div className="inv-split has-aside">
      <div className="inv-aside"><div className="inv-tiles light">
        <div><span>You paid SGK</span><b>{inr(data.totals.paidIn)}</b></div>
        <div><span>SGK paid you</span><b>{inr(data.totals.paidOut)}</b><small>net after TDS</small></div>
      </div></div>
      <div className="inv-body">
      <div className="inv-pills" role="tablist">
        {([['ALL', 'All'], ['PAID_IN', 'Paid in'], ['PAID_OUT', 'Paid out']] as Array<[Filter, string]>).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={filter === k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>
        ))}
      </div>
      <div className="inv-card inv-list">
        {items.map((x) => (
          <div key={`${x.type}-${x.id}`} className="inv-li col">
            <div className="inv-row">
              <b>{x.label}</b>
              <b className={x.type === 'PAID_OUT' ? 'inv-plus' : ''}>{x.type === 'PAID_OUT' ? '+' : ''}{inr(x.amount)}</b>
            </div>
            <div className="inv-row">
              <small><Link className="link" href={`/investor/projects/${x.dealId}`}>{x.projectName}</Link> · {day(x.on, true)}{x.reference ? ` · ref …${x.reference.slice(-4)}` : ''}</small>
              {x.hasReceipt && (x.type === 'PAID_IN'
                ? <button type="button" className="link" onClick={() => openFile(`/investor/payments/${x.id}/receipt`)}>Receipt</button>
                : <button type="button" className="link" onClick={() => adviceFor(x.id)}>Advice</button>)}
            </div>
            {x.type === 'PAID_OUT' && x.tds ? <small className="caption">Gross {inr(x.gross)} · TDS {inr(x.tds)}</small> : null}
          </div>
        ))}
        {items.length === 0 && <p className="inv-text">Nothing here yet.</p>}
      </div>
      </div>
      </div>
    </>
  );
}

export default function Page() {
  return <InvestorShell>{() => <Money />}</InvestorShell>;
}
