'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, apiBlob, ApiCallError } from '../lib/api';
import { HoldingCard, day, inr } from '../lib/irm';

/** "Updated today", "Updated yesterday", "Updated 3 days ago" (IST calendar days). */
export function updatedAgo(at: string | null | undefined): string | null {
  if (!at) return null;
  const ist = (d: Date) => new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  const days = Math.round((Date.parse(ist(new Date())) - Date.parse(ist(new Date(at)))) / 86_400_000);
  return days <= 0 ? 'Updated today' : days === 1 ? 'Updated yesterday' : `Updated ${days} days ago`;
}

/** The newest published site photo as a thumbnail (a 5-minute link the API gives only to an investor in the project). */
export function SiteThumb({ photoId }: { photoId?: string | null }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!photoId) return;
    let live = true;
    api<{ url: string }>(`/investor/media/${photoId}/url`).then((r) => { if (live) setUrl(r.url); }).catch(() => undefined);
    return () => { live = false; };
  }, [photoId]);
  return <span className="inv-thumb" aria-hidden="true">{url ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={url} alt="" /> : null}</span>;
}

/** "Plotted · Devanahalli": project type and place, whichever are known. */
export const projectLabel = (kindLabel: string | null | undefined, location: string | null | undefined) =>
  [kindLabel, location].filter(Boolean).join(' · ') || 'SGK project';

/** A project card on Home and Projects (I01, I02). */
export function ProjectCard({ c }: { c: HoldingCard }) {
  const pct = c.totals.committed > 0 ? Math.min(100, Math.round((c.totals.paid / c.totals.committed) * 100)) : 0;
  const pl = c.pipeline;
  const now = pl ? [pl.phaseName, pl.milestoneName].filter(Boolean).join(' · ') : '';
  const ago = updatedAgo(pl?.lastUpdateAt);
  return (
    <Link href={`/investor/projects/${c.dealId}`} className="inv-card inv-project">
      <SiteThumb photoId={c.photoId} />
      <span className="inv-project-body">
        <small className="inv-type">{projectLabel(pl?.kindLabel, c.location)}</small>
        <b>{c.projectName}</b>
        <small>{c.dealCode ?? ''} · your share {c.sharePercent}%</small>
        <span className="inv-bar-track sm"><span style={{ width: `${pct}%` }} /></span>
        <small>{inr(c.totals.paid)} of {inr(c.totals.committed)} paid{c.nextPayment ? ` · next: phase ${c.nextPayment.stageNo} by ${day(c.nextPayment.endDate, true)}` : ''}</small>
        {pl && (
          <small className="inv-site">
            Site {pl.progress}%{pl.delayed ? ` · ${pl.delayed} delayed` : ''}{ago ? ` · ${ago}` : ''}
          </small>
        )}
        {now && <small className="caption">Now: {now}</small>}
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
