'use client';
import { inr } from '../lib/prm';

/**
 * Return of investment on the whole project value, from the return rows SGK set: "% of the investment" rows count on
 * the project value, ₹ rows as they are. Green ▲ for a profit, red ▼ for a loss (like a share price).
 */
export function Roi({ projectValue, returns }: { projectValue: number; returns: Array<{ kind: 'PERCENT' | 'AMOUNT'; value: number | null }> }) {
  if (!returns.length || !(projectValue > 0)) return null;
  const payout = returns.reduce((t, r) => t + (r.kind === 'PERCENT' ? (projectValue * (r.value ?? 0)) / 100 : r.value ?? 0), 0);
  const profit = Math.round(payout - projectValue);
  const times = payout / projectValue;
  const pct = (profit / projectValue) * 100;
  const tone = profit > 0 ? 'is-up' : profit < 0 ? 'is-down' : '';
  const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, ''));
  return (
    <div className={`prm-roi ${tone}`} aria-label="Return of investment">
      <div><span className="prm-roi-label">ROI</span><b className="prm-roi-x">{fmt(Math.round(times * 100) / 100)}x</b></div>
      <div><span className="prm-roi-label">{profit < 0 ? 'Loss' : 'Profit'}</span><b>{profit > 0 ? '▲ ' : profit < 0 ? '▼ ' : ''}{inr(Math.abs(profit))}</b><span className="prm-roi-pct">{profit >= 0 ? '+' : '−'}{fmt(Math.round(Math.abs(pct) * 10) / 10)}%</span></div>
      <div><span className="prm-roi-label">Total paid back</span><b>{inr(Math.round(payout))}</b><span className="help">on {inr(projectValue)}</span></div>
    </div>
  );
}
