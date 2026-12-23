'use client';
import { FormEvent, ReactNode, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ApiCallError, api } from '../lib/api';

/**
 * The second row under the main menu on every Investors (IRM) screen (design order): Projects board · Updates to publish ·
 * Approvals · Collections · Payouts · Investors · Bank checks · Requests · IRM settings. Later phases add their tabs here.
 */
export function IrmTabs({ permissions }: { permissions: string[] }) {
  const path = usePathname() ?? '';
  // How many site updates wait for review, shown on the tab. A failure just leaves the count off.
  const [waiting, setWaiting] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    api<{ counts?: { waiting?: number } }>('/irm/admin/updates?status=WAITING').then((r) => { if (live) setWaiting(r.counts?.waiting ?? null); }).catch(() => undefined);
    return () => { live = false; };
  }, [path]);
  const items: Array<[string, string, boolean]> = [
    ['/admin/irm', 'Projects board', path === '/admin/irm' || path.startsWith('/admin/irm/projects')],
    ['/admin/irm/updates', waiting ? `Updates to publish (${waiting})` : 'Updates to publish', path.startsWith('/admin/irm/updates')],
    ['/admin/irm/approvals', 'Approvals', path.startsWith('/admin/irm/approvals')],
    ['/admin/irm/collections', 'Collections', path.startsWith('/admin/irm/collections')],
    ['/admin/irm/payouts', 'Payouts', path.startsWith('/admin/irm/payouts')],
    ['/admin/irm/investors', 'Investors', path.startsWith('/admin/irm/investors')],
  ];
  if (permissions.includes('irm.bank.verify')) items.push(['/admin/irm/bank', 'Bank checks', path.startsWith('/admin/irm/bank')]);
  items.push(['/admin/irm/requests', 'Requests', path.startsWith('/admin/irm/requests')]);
  items.push(['/admin/irm/settings', 'IRM settings', path.startsWith('/admin/irm/settings')]);
  return (
    <nav className="subnav" aria-label="Investors (IRM)">
      {items.map(([href, text, on]) => <Link key={href} href={href} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>{text}</Link>)}
    </nav>
  );
}

/** MD, CEO and BDM (and anyone with only irm.view) see the IRM screens without the action buttons. */
export function IrmViewOnly({ permissions }: { permissions: string[] }) {
  if (permissions.some((p) => p.startsWith('irm.') && p !== 'irm.view')) return null;
  return <div className="banner banner-info" role="note">You have view-only access to Investors (IRM). Payments, payouts and bank checks are done by Accounts or Admin.</div>;
}

export const MODES = ['NEFT', 'RTGS', 'IMPS', 'UPI', 'CHEQUE', 'DD', 'CASH', 'OTHER'];
export const todayYmd = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
export const errText = (e: unknown) => (e instanceof ApiCallError ? e.message : 'Something went wrong. Try again.');
export const errFields = (e: unknown): Record<string, string> => (e instanceof ApiCallError ? ((e.details?.fields as Record<string, string>) ?? {}) : {});

/** A dialog with a form: title, a line of context, the fields, an error, Cancel and the main button. */
export function FormModal({ title, line, children, error, busy, submitLabel, danger, noSubmit, onCancel, onSubmit }: {
  title: string; line?: ReactNode; children: ReactNode; error: string | null; busy: boolean; submitLabel: string; danger?: boolean;
  /** Nothing to submit (e.g. nothing to choose from): only a Close button. */
  noSubmit?: boolean;
  onCancel: () => void; onSubmit: () => void;
}) {
  function submit(e: FormEvent) { e.preventDefault(); if (!noSubmit) onSubmit(); }
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="irm-modal-title">
      <form className="modal irm-modal" onSubmit={submit} noValidate>
        <h2 id="irm-modal-title" className="section-title">{title}</h2>
        {line && <p className="body-sm">{line}</p>}
        {children}
        {error && <span className="error" role="alert">{error}</span>}
        <div className="row">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>{noSubmit ? 'Close' : 'Cancel'}</button>
          {!noSubmit && <button type="submit" className={`btn btn-sm ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy}>{submitLabel}</button>}
        </div>
      </form>
    </div>
  );
}

/** One labelled field with its error under it. */
export function Field({ id, label, error, children, optional }: { id: string; label: string; error?: string; children: ReactNode; optional?: boolean }) {
  return (
    <div className="field">
      <label className="label" htmlFor={id}>{label}{optional ? ' (optional)' : <em aria-hidden="true">*</em>}</label>
      {children}
      {error && <span className="error" role="alert">{error}</span>}
    </div>
  );
}
