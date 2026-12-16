'use client';
import { ReactNode, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { api } from '../lib/api';
import { NotificationBell } from './Notifications';
import { PartnerMe } from '../lib/me';

/** V0.5 Growth Partner layout (Dashboard, My bookings, Projects (GP PRM), Profile). Booking is for ACTIVE partners only. */
export function GpShell({ children }: { children: (me: PartnerMe) => ReactNode }) {
  const router = useRouter();
  const path = usePathname() ?? '';
  const [me, setMe] = useState<PartnerMe | null>(null);

  useEffect(() => {
    api<PartnerMe>('/growth-partners/me')
      .then((m) => (m.status === 'ACTIVE' ? setMe(m) : router.replace('/account')))
      .catch(() => router.replace('/login'));
  }, [router]);

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.push('/login');
  }

  if (!me) return null;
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
