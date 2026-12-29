'use client';
import { useEffect, useState } from 'react';
import { InvestorShell } from '../../../components/InvestorShell';
import { ProjectCard } from '../../../components/InvestorParts';
import { PageLoading } from '../../../components/PageLoading';
import { api } from '../../../lib/api';
import { HoldingCard } from '../../../lib/irm';

/** I02 Projects: every investment, one card each. */
function Projects() {
  const [items, setItems] = useState<HoldingCard[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => { api<{ items: HoldingCard[] }>('/investor/projects').then((r) => setItems(r.items)).catch(() => setError(true)); }, []);
  if (error) return <div className="banner banner-error">Could not load your projects. Try again.</div>;
  if (!items) return <PageLoading />;
  return (
    <>
      <h1 className="inv-h2">My projects</h1>
      {items.length === 0 && <p className="inv-text">Your projects show here once SGK records your first payment.</p>}
      <div className="inv-grid">{items.map((c) => <ProjectCard key={c.dealId} c={c} />)}</div>
    </>
  );
}

export default function Page() {
  return <InvestorShell>{() => <Projects />}</InvestorShell>;
}
