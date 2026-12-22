'use client';
import { ReactNode, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { api, ApiCallError } from '../lib/api';
import { NotificationBell } from './Notifications';
import { PartnerMe } from '../lib/me';
import { meCache } from '../lib/me-cache';
import { rememberPage } from '../lib/after-login';
import { PageLoading } from './PageLoading';

/** V0.5 Growth Partner layout (Dashboard, My bookings, Projects, Profile). Booking and Projects are for ACTIVE partners only. */
export function GpShell({ children }: { children: (me: PartnerMe) => ReactNode }) {
  const router = useRouter();
  const path = usePathname() ?? '';
  const [me, setMe] = useState<PartnerMe | null>(() => meCache.partner<PartnerMe>());

  useEffect(() => {
    api<PartnerMe>('/growth-partners/me')
      .then((m) => {
        if (m.status !== 'ACTIVE') { meCache.clear(); return router.replace('/account'); }
        meCache.setPartner(m);
        setMe(m);
      })
      .catch((e) => {
        meCache.clear();
        if (e instanceof ApiCallError && e.status === 403) return router.replace('/account'); // signed in, but not as a partner (e.g. an investor): /account shows the right door
        rememberPage(window.location.pathname + window.location.search); router.replace('/login'); // back here after sign-in (e.g. a shared project)
      });
  }, [router]);

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    meCache.clear();
    router.push('/login');
  }

  if (!me) return <PageLoading full />;
  const nav: Array<[string, string]> = [['/dashboard', 'Dashboard'], ['/bookings', 'My bookings'], ['/projects', 'Projects'], ['/profile', 'Profile']];
  return (
    <div className="gp">
      <header className="gp-bar">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/sgk-logo.png" alt="Shri Gurukeshav Projects" width={55} height={40} />
        <nav aria-label="Main">{nav.map(([href, l]) => <Link key={href} href={href} className={path.startsWith(href) ? 'on' : ''}>{l}</Link>)}</nav>
        <span className="spacer" />
        <div className="bar-actions">
          <NotificationBell allHref="/notifications" panel={false} active={path.startsWith('/notifications')} />
          <span className="who">{me.fullName} · {me.gpId}</span>
          <button className="btn btn-outline btn-sm" onClick={logout}>Log out</button>
        </div>
      </header>
      <main className="gp-main">{children(me)}</main>
    </div>
  );
}
