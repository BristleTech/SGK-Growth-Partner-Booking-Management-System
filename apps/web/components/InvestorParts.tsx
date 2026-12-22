'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, apiBlob, ApiCallError } from '../lib/api';
import { HoldingCard, day, inr } from '../lib/irm';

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
        {c.pipeline && (
          <small className="inv-site">
            Site {c.pipeline.progress}%{c.pipeline.phaseName ? ` · ${c.pipeline.phaseName}` : ''}{c.pipeline.delayed ? ` · ${c.pipeline.delayed} delayed` : ''}
          </small>
        )}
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

/** Saves a PDF the API makes (payout advice, yearly statement). */
export async function downloadPdf(path: string, name: string) {
  try {
    const url = URL.createObjectURL(await apiBlob(path));
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    alert(e instanceof ApiCallError ? e.message : 'Could not make the PDF.');
  }
}

/** The payout advice as a PDF made by SGK (gross, TDS, net, UTR, bank). */
export async function adviceFor(id: string) {
  await downloadPdf(`/investor/payouts/${id}/pdf`, 'SGK payout advice.pdf');
}

/** Yearly statements (financial year, April to March) for this investor: payments made, returns gross / TDS / net. */
export function Statements() {
  const [years, setYears] = useState<string[] | null>(null);
  useEffect(() => { api<{ years: string[] }>('/investor/statements').then((r) => setYears(r.years)).catch(() => setYears([])); }, []);
  if (!years) return null;
  return (
    <div className="inv-card inv-list">
      <h2 className="inv-h3">Yearly statements</h2>
      {years.map((fy) => (
        <button key={fy} type="button" className="inv-li" onClick={() => downloadPdf(`/investor/statements/${fy}`, `SGK statement FY ${fy}.pdf`)}>
          <span><b>Financial year {fy}</b><small>Payments you made and returns paid to you, with TDS · PDF</small></span>
          <span aria-hidden="true">↓</span>
        </button>
      ))}
      {!years.length && <p className="inv-text">A statement appears here once a payment or payout is recorded.</p>}
    </div>
  );
}

/** Opens a file the API streams (watermarked letters, statements) in a new tab. */
export async function openBlob(path: string) {
  const w = window.open('', '_blank');
  try {
    const url = URL.createObjectURL(await apiBlob(path));
    if (w) w.location.href = url; else window.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    w?.close();
    alert(e instanceof ApiCallError ? e.message : 'Could not open the file.');
  }
}
