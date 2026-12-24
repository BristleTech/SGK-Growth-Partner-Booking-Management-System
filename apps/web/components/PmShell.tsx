'use client';
import { ReactNode, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { api } from '../lib/api';
import { allItems, onQueueChange, startQueue } from '../lib/irm-queue';
import { meCache } from '../lib/me-cache';
import { NotificationBell } from './Notifications';
import { PageLoading } from './PageLoading';

export interface PmMe { actorType: 'STAFF'; fullName: string; role: string; permissions: string[] }

const ICON: Record<string, ReactNode> = {
  sites: <><path d="M4 20V9l8-5 8 5v11" /><path d="M9 20v-6h6v6M3 20h18" /></>,
  queue: <><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 16v4h16v-4" /></>,
  account: <><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" /></>,
};

/**
 * The Project Manager's app (/staff/irm, M01–M06): header with the bell, menu My sites · Upload queue · Log out (bottom
 * bar on a phone, icon rail on a tablet, side menu on a desktop). Staff with "Post updates" get in (a PM, or Admin trying the flow); the upload queue runs on every screen.
 */
export function PmShell({ children }: { children: (me: PmMe) => ReactNode }) {
  const router = useRouter();
  const path = usePathname() ?? '';
  const [me, setMe] = useState<PmMe | null>(() => meCache.staff<PmMe>());
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    api<PmMe | { actorType: string }>('/auth/me')
      .then((m) => {
        if (m.actorType !== 'STAFF') return router.replace('/account');
        const s = m as PmMe;
        if (!s.permissions.includes('irm.update.post')) return router.replace('/account');
        meCache.setStaff(s);
        setMe(s);
      })
      .catch(() => { meCache.clear(); router.replace('/staff/login'); });
  }, [router]);
  useEffect(() => {
    if (!me) return;
    startQueue();
    const count = () => void allItems().then((l) => setWaiting(l.filter((i) => i.status !== 'UPLOADED').length)).catch(() => undefined);
    count();
    return onQueueChange(count);
  }, [me]);
  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    meCache.clear();
    router.push('/staff/login');
  }
  if (!me) return <PageLoading full />;
  const tabs: Array<[string, string, string, boolean]> = [
    ['/staff/irm', 'My sites', 'sites', path === '/staff/irm' || path.startsWith('/staff/irm/projects') || path.startsWith('/staff/irm/updates')],
    ['/staff/irm/queue', waiting ? `Upload queue (${waiting})` : 'Upload queue', 'queue', path.startsWith('/staff/irm/queue')],
  ];
  return (
    <div className="inv pm">
      <header className="inv-bar">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/sgk-logo.png" alt="Shri Gurukeshav Projects" width={55} height={40} />
        <div className="inv-bar-who"><b>{me.fullName}</b><span>{me.role === 'PROJECT_MANAGER' ? 'Project Manager' : 'SGK staff'}</span></div>
        <NotificationBell allHref="/staff/irm/notifications" panel={false} active={path.startsWith('/staff/irm/notifications')} />
      </header>
      <nav className="inv-tabs pm-tabs" aria-label="Main">
        {tabs.map(([href, label, icon, on]) => (
          <Link key={href} href={href} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICON[icon]}</svg>
            <span>{label}</span>
          </Link>
        ))}
        <button type="button" onClick={logout}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICON.account}</svg>
          <span>Log out</span>
        </button>
      </nav>
      <main className="inv-main">{children(me)}</main>
    </div>
  );
}
