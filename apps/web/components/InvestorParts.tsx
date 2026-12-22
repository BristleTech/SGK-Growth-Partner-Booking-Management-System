'use client';
import Link from 'next/link';
import { api, ApiCallError } from '../lib/api';
import { Advice, HoldingCard, day, downloadAdvice, inr } from '../lib/irm';

/** A project card on Home and Projects (I01, I02). */
export function ProjectCard({ c }: { c: HoldingCard }) {
  const pct = c.totals.committed > 0 ? Math.min(100, Math.round((c.totals.paid / c.totals.committed) * 100)) : 0;
  return (
    <Link href={`/investor/projects/${c.dealId}`} className="inv-card inv-project">
      <span className="inv-thumb" aria-hidden="true" />
      <span className="inv-project-body">
        <small className="inv-type">{c.location ?? 'SGK project'}</small>
        <b>{c.projectName}</b>
        <small>{c.dealCode ?? ''} · your share {c.sharePercent}%</small>
        <span className="inv-bar-track sm"><span style={{ width: `${pct}%` }} /></span>
        <small>{inr(c.totals.paid)} of {inr(c.totals.committed)} paid{c.nextPayment ? ` · next: phase ${c.nextPayment.stageNo} by ${day(c.nextPayment.endDate, true)}` : ''}</small>
      </span>
    </Link>
  );
}

/** Opens a file through a short-lived link (receipts and documents). */
export async function openFile(path: string) {
  const w = window.open('', '_blank');
  try {
    const r = await api<{ url: string }>(path);
    if (w) w.location.href = r.url; else window.location.href = r.url;
  } catch (e) {
    w?.close();
    alert(e instanceof ApiCallError ? e.message : 'Could not open the file.');
  }
}

export async function adviceFor(id: string) {
  try { await downloadAdvice(await api<Advice>(`/investor/payouts/${id}`)); } catch (e) { alert(e instanceof ApiCallError ? e.message : 'Could not make the payout advice.'); }
}
