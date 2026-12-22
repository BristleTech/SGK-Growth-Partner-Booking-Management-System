'use client';
import { useState } from 'react';
import { GpInvestorPayments, day, stageBadge } from '../lib/irm';
import { ProgressTab, TabState, useTab } from './InvestorProgress';

/** G01 Investor payments: each investor's phases as statuses with dates. No amounts, PAN, bank or contact details. */
function InvestorPayments({ dealId }: { dealId: string }) {
  const { data, error } = useTab<GpInvestorPayments>(`/prm/deals/${dealId}/irm/investor-payments`);
  if (!data || error) return <TabState error={error}>{null}</TabState>;
  return (
    <div className="inv-card inv-list">
      {data.investors.map((inv, k) => (
        <div key={k} className="inv-li" style={{ display: 'grid', gap: 6 }}>
          <span><b>{inv.name}</b><small>Share {inv.sharePercent}%</small></span>
          <div className="gp-stages">
            {inv.stages.map((s) => (
              <span key={s.stageNo} className={stageBadge(s.status)} title={`Due ${day(s.dueDate)} · last date ${day(s.endDate)}`}>
                Phase {s.stageNo}: {s.statusLabel}{s.status === 'OVERDUE' && s.daysOverdue ? ` ${s.daysOverdue} d` : s.status === 'DUE' || s.status === 'UPCOMING' ? ` · ${day(s.dueDate, true)}` : ''}
              </span>
            ))}
          </div>
        </div>
      ))}
      {data.investors.length === 0 && <p className="inv-text">No investor accounts yet. They open once the Advance is recorded.</p>}
      <p className="caption">Statuses only. Amounts and bank details stay between SGK and each investor.</p>
    </div>
  );
}

/** G01 on the partner's own GPI: Project progress (the same feed investors see) and Investor payments. */
export function GpIrmPanels({ dealId }: { dealId: string }) {
  const [tab, setTab] = useState<'progress' | 'payments'>('progress');
  return (
    <section className="panel gp-irm">
      <h2 className="section-title">After the Advance</h2>
      <div className="inv-pills" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'progress'} className={tab === 'progress' ? 'on' : ''} onClick={() => setTab('progress')}>Project progress</button>
        <button type="button" role="tab" aria-selected={tab === 'payments'} className={tab === 'payments' ? 'on' : ''} onClick={() => setTab('payments')}>Investor payments</button>
      </div>
      {tab === 'progress' ? <ProgressTab dealId={dealId} gp /> : <InvestorPayments dealId={dealId} />}
    </section>
  );
}
