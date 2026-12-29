'use client';
import { ReactNode, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { api } from '../lib/api';
import { InvestorMe } from '../lib/irm';
import { meCache } from '../lib/me-cache';
import { rememberPage } from '../lib/after-login';
import { NotificationBell } from './Notifications';
import { PageLoading } from './PageLoading';
import { WrongDoor } from './InvestorAuth';

const ICON: Record<string, ReactNode> = {
  home: <path d="M3 11.5 12 4l9 7.5M5.5 9.5V20h13V9.5" />,
  projects: <><path d="M4 20V9l8-5 8 5v11" /><path d="M9 20v-6h6v6M3 20h18" /></>,
  money: <><rect x="3" y="6" width="18" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /></>,
  profile: <><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" /></>,
};
const TABS: Array<[string, string, string]> = [['/investor', 'Home', 'home'], ['/investor/projects', 'Projects', 'projects'], ['/investor/money', 'Money', 'money'], ['/investor/profile', 'Profile', 'profile']];

/**
 * The investor panel: header with the bell, and the menu Home · Projects · Money · Profile (bottom bar on a phone, icon
 * rail on a tablet, side menu on a desktop; see globals.css).
 * Only investor sessions get in; a partner or staff session sees the "wrong door" card, a signed-out visitor goes to
 * the investor sign-in and comes back here afterwards.
 */
export function InvestorShell({ children }: { children: (me: InvestorMe) => ReactNode }) {
  const router = useRouter();
  const path = usePathname() ?? '';
  const [me, setMe] = useState<InvestorMe | null>(() => meCache.investor<InvestorMe>());
  const [wrong, setWrong] = useState(false);

  useEffect(() => {
    api<InvestorMe | { actorType: string }>('/auth/me')
      .then((m) => {
        if (m.actorType !== 'INVESTOR') { setWrong(true); return; }
        meCache.setInvestor(m);
        setMe(m as InvestorMe);
      })
      .catch(() => {
        meCache.clear();
        rememberPage(window.location.pathname + window.location.search);
        router.replace('/investor/login');
      });
  }, [router]);

  if (wrong) return <WrongDoor kind="OTHER" />;
  if (!me) return <PageLoading full />;
  const on = (href: string) => (href === '/investor' ? path === '/investor' : path.startsWith(href));
  return (
    <div className="inv">
      <header className="inv-bar">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/sgk-logo.png" alt="Shri Gurukeshav Projects" width={55} height={40} />
        <div className="inv-bar-who"><b>Investor Portal</b><span>{me.fullName}</span></div>
        <NotificationBell allHref="/investor/notifications" panel={false} active={path.startsWith('/investor/notifications')} />
      </header>
      <nav className="inv-tabs" aria-label="Main">
        {TABS.map(([href, label, icon]) => (
          <Link key={href} href={href} className={on(href) ? 'on' : ''} aria-current={on(href) ? 'page' : undefined}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICON[icon]}</svg>
            <span>{label}</span>
          </Link>
        ))}
      </nav>
      <main className="inv-main">{children(me)}</main>
    </div>
  );
}
