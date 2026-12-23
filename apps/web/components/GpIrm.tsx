'use client';
import { GpInvestorPayments, day, istTime, stageBadge } from '../lib/irm';
import { ProgressTab, TabState, useTab } from './InvestorProgress';

/** The GPI statuses from which the deal page shows the IRM tabs (after the Advance). */
export const GP_IRM_STATUSES = ['ADVANCE_DONE', 'REGISTRATION_DONE', 'AGREEMENT_DONE', 'CLOSED', 'COMMISSION_PAID'];
export type GpDealTab = 'details' | 'progress' | 'payments';

/** G01 page-level tabs on the partner's own GPI: Details · Project progress · Investor payments. */
export function GpDealTabs({ tab, onTab }: { tab: GpDealTab; onTab: (t: GpDealTab) => void }) {
  const items: Array<[GpDealTab, string]> = [['details', 'Details'], ['progress', 'Project progress'], ['payments', 'Investor payments']];
  return (
    <div className="tabs" role="tablist" aria-label="This investment">
      {items.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => onTab(k)}>{l}</button>)}
    </div>
  );
}

/** G01 Project progress: the same published feed and pipeline investors see. */
export function GpProjectProgress({ dealId }: { dealId: string }) {
  return <section className="panel gp-irm"><ProgressTab dealId={dealId} gp /></section>;
}

/** G01 Investor payments: each investor's phases as statuses with dates. No amounts, PAN, bank or contact details. */
export function GpInvestorPaymentsTab({ dealId }: { dealId: string }) {
  const { data, error } = useTab<GpInvestorPayments>(`/prm/deals/${dealId}/irm/investor-payments`);
  if (!data || error) return <TabState error={error}>{null}</TabState>;
  const p = data.progress;
  return (
    <section className="panel gp-irm">
      {p && (
        <p className="body-sm">
          <b>{p.percent}% built</b>{p.phaseName ? ` · ${p.phaseName}` : ''} · {p.latest ? `Latest: ${p.latest.title}, ${istTime(p.latest.at)}` : 'No site update yet'}
        </p>
      )}
      <div className="inv-card inv-list">
        {data.investors.map((inv, k) => (
          <div key={k} className="inv-li" style={{ display: 'grid', gap: 6 }}>
            <span><b>{inv.name}</b><small>Share {inv.sharePercent}%</small></span>
            <div className="gp-stages">
              {inv.stages.map((s) => (
                <span key={s.stageNo} className={stageBadge(s.status)} title={`Due ${day(s.dueDate)} · last date ${day(s.endDate)}`}>
                  Phase {s.stageNo}: {s.statusLabel}{s.status === 'OVERDUE' && s.daysOverdue ? ` ${s.daysOverdue} day${s.daysOverdue === 1 ? '' : 's'}` : s.status === 'DUE' || s.status === 'UPCOMING' ? ` · ${day(s.dueDate, true)}` : ''}
                </span>
              ))}
            </div>
          </div>
        ))}
        {data.investors.length === 0 && <p className="inv-text">No investor accounts yet. They open once the Advance is recorded.</p>}
      </div>
      <p className="caption">Amounts, bank, PAN and contact details are not shown.</p>
    </section>
  );
}

