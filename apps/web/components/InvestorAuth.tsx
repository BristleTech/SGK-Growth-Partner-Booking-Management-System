'use client';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api } from '../lib/api';
import { meCache } from '../lib/me-cache';

/** L01–L03: the dark green Investor Portal hero with a white sheet below it. */
export function InvestorAuth({ children }: { children: ReactNode }) {
  return (
    <main className="inv-auth">
      <header className="inv-hero">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/sgk-logo.png" alt="Shri Gurukeshav Projects" className="inv-hero-logo" width={100} height={72} />
        <span className="inv-eyebrow">Investor Portal</span>
        <h1>Watch your investment grow, brick by brick.</h1>
        <p>Live site proof, payments and returns for every SGK project you invest in.</p>
      </header>
      <section className="inv-sheet">{children}</section>
    </main>
  );
}

function ShieldIcon() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3 4 6v6c0 5 3.4 8.3 8 9 4.6-.7 8-4 8-9V6l-8-3Z" /><path d="m9 12 2 2 4-4" />
    </svg>
  );
}

/**
 * L03 "wrong door": an investor opened a partner or staff screen, or a partner/staff member opened /investor.
 * Each kind of account opens only its own panel.
 */
export function WrongDoor({ kind }: { kind: 'INVESTOR' | 'OTHER' }) {
  const router = useRouter();
  async function signOut() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    meCache.clear();
    router.push(kind === 'INVESTOR' ? '/investor/login' : '/login');
  }
  const investor = kind === 'INVESTOR';
  return (
    <InvestorAuth>
      <span className="inv-round-icon"><ShieldIcon /></span>
      <h2 className="inv-h2">{investor ? 'This is an investor account' : 'This is the Investor Portal'}</h2>
      <p className="inv-text">
        {investor
          ? 'You signed in as an SGK investor. Investor accounts open only the Investor Portal, not cabin booking or the Growth Partner panel.'
          : 'You are signed in as a Growth Partner or SGK staff. The Investor Portal opens only for investor accounts. Sign out first to sign in as an investor.'}
      </p>
      <Link className="btn btn-primary" href={investor ? '/investor' : '/account'}>{investor ? 'Go to Investor Portal' : 'Go to my panel'}</Link>
      <button type="button" className="btn btn-outline" onClick={signOut}>Sign out</button>
    </InvestorAuth>
  );
}
