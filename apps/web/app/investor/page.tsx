'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { InvestorShell } from '../../components/InvestorShell';
import { PageLoading } from '../../components/PageLoading';
import { api } from '../../lib/api';
import { ProjectCard } from '../../components/InvestorParts';
import { HoldingCard, Home, day, inr, returnBadge, returnTitle, stageBadge } from '../../lib/irm';

function greeting(): string {
  const h = Number(new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

const ATTENTION_TONE: Record<string, string> = { STAGE_OVERDUE: 'bad', BANK_REJECTED: 'bad', RETURN_OVERDUE: 'bad', STAGE_DUE: 'warn', RETURN_ON_HOLD: 'warn', BANK_MISSING: 'warn' };
/** Where an attention row opens. */
function attentionHref(a: Home['attention'][number]): string {
  if (a.kind.startsWith('BANK')) return '/investor/profile';
  if (!a.dealId) return '/investor';
  const tab = a.kind.startsWith('STAGE') ? 'payments' : a.kind.startsWith('RETURN') ? 'returns' : '';
  return `/investor/projects/${a.dealId}${tab ? `?tab=${tab}` : ''}`;
}

/** I01 Home: what you put in, what came back, what needs you, your projects and what is coming up. */
function HomeView() {
  const [home, setHome] = useState<Home | null>(null);
  const [cards, setCards] = useState<HoldingCard[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    Promise.all([api<Home>('/investor/home'), api<{ items: HoldingCard[] }>('/investor/projects')])
      .then(([h, p]) => { setHome(h); setCards(p.items); })
      .catch(() => setError(true));
  }, []);
  if (error) return <div className="banner banner-error">Could not load your home screen. Try again.</div>;
  if (!home) return <PageLoading />;
  const t = home.totals;
  const pct = t.invested > 0 ? Math.min(100, Math.round((t.paid / t.invested) * 100)) : 0;
  const side = home.attention.length > 0 || !!home.nextPayment || !!home.nextReturn;
  return (
    <div className={`inv-home${side ? ' has-side' : ''}`}>
      <section className="inv-hero-card">
        <h1 className="inv-greet">{greeting()}, {home.name?.split(' ')[0]}</h1>
        <span className="inv-k">Total invested</span>
        <span className="inv-big">{inr(t.paid)}</span>
        <span className="inv-sub">of {inr(t.invested)} committed · {home.projects} {home.projects === 1 ? 'project' : 'projects'}</span>
        <span className="inv-bar-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Paid so far"><span style={{ width: `${pct}%` }} /></span>
        <div className="inv-tiles">
          <div><span>Returns paid to you</span><b>{inr(t.returnsReceived)}</b></div>
          <div>
            <span>Expected returns</span><b>{inr(t.expectedReturns ?? t.stillToCome)}</b><small className="inv-tile-note">all projects</small>
            {(t.principalToCome ?? 0) > 0 && <small className="inv-tile-note">+ principal {inr(t.principalToCome)}</small>}
          </div>
        </div>
      </section>

      {home.attention.length > 0 && (
        <section className="inv-section">
          <h2 className="inv-h3">Needs attention</h2>
          {home.attention.map((a, i) => {
            return (
              <Link key={i} href={attentionHref(a)} className={`inv-alert inv-alert-${ATTENTION_TONE[a.kind] ?? 'warn'}`}>
                <span>{a.text}</span>
                <span className="inv-alert-end">{a.pill && <span className={`inv-alert-pill ${ATTENTION_TONE[a.kind] ?? 'warn'}`}>{a.pill}</span>}<span aria-hidden="true">›</span></span>
              </Link>
            );
          })}
        </section>
      )}

      <section className="inv-section projects">
        <h2 className="inv-h3">My projects</h2>
        {cards.length === 0 && <p className="inv-text">Your projects show here once SGK records your first payment.</p>}
        <div className="inv-project-list">{cards.map((c) => <ProjectCard key={c.dealId} c={c} />)}</div>
      </section>

      {(home.nextPayment || home.nextReturn) && (
        <section className="inv-section">
          <h2 className="inv-h3">Coming up</h2>
          <div className="inv-card inv-list">
            {home.nextPayment && (
              <Link href={`/investor/projects/${home.nextPayment.dealId}?tab=payments`} className="inv-li">
                <span><b>Phase {home.nextPayment.stageNo} payment · {inr(home.nextPayment.amount)}</b><small>{home.nextPayment.projectName} · last date {day(home.nextPayment.endDate, true)}</small></span>
                <span className={stageBadge(home.nextPayment.status)}>{home.nextPayment.statusLabel}</span>
              </Link>
            )}
            {home.nextReturn && (
              <Link href={`/investor/projects/${home.nextReturn.dealId}?tab=returns`} className="inv-li">
                <span><b>{returnTitle(home.nextReturn)} · {inr(home.nextReturn.amount)}</b><small>{home.nextReturn.projectName} · due {day(home.nextReturn.dueDate, true)}</small></span>
                <span className={returnBadge(home.nextReturn.status)}>{home.nextReturn.statusLabel}</span>
              </Link>
            )}
          </div>
        </section>
      )}
      {(home.desk.phone || home.desk.hours) && (
        <p className="caption center">SGK Investor Desk{home.desk.phone ? <> · <a className="link" href={`tel:${home.desk.phone}`}>{home.desk.phone}</a></> : null}{home.desk.hours ? ` · ${home.desk.hours}` : ''}</p>
      )}
    </div>
  );
}

export default function Page() {
  return <InvestorShell>{() => <HomeView />}</InvestorShell>;
}
