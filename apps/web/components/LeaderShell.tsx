'use client';
import { ReactNode, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api } from '../lib/api';
import { NotificationBell } from './Notifications';

interface Staff { actorType: 'STAFF'; fullName: string; role: string; subAdminAccess?: boolean; permissions: string[] }

/** V0.5 leadership layout for MD, CEO and BDM. */
export function LeaderShell({ children }: { children: (me: Staff) => ReactNode }) {
  const router = useRouter();
  const [me, setMe] = useState<Staff | null>(null);
  useEffect(() => {
    api<Staff>('/auth/me')
      .then((m) => (m.actorType === 'STAFF' && ['MD', 'CEO', 'BDM'].includes(m.role) ? setMe(m) : router.replace('/account')))
      .catch(() => router.replace('/staff/login'));
  }, [router]);
  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.push('/staff/login');
  }
  if (!me) return null;
  return (
    <div className="admin">
      <header className="admin-bar">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/sgk-logo.png" alt="Shri Gurukeshav Projects" width={50} height={36} />
        <nav aria-label="Main">
          <Link href="/leader" className="on">Meeting requests</Link>
          {/* GP PRM: view only for MD, CEO and BDM (decision 4). */}
          {me.permissions.includes('prm.view') && <Link href="/admin/prm">Projects (PRM)</Link>}
          {me.permissions.includes('irm.view') && <Link href="/admin/irm">Investors (IRM)</Link>}
          {/* An MD, CEO or BDM with Sub Admin access (migration 0046–0047) can switch to the admin screens. */}
          {me.subAdminAccess && <Link href="/admin">Sub Admin area</Link>}
        </nav>
        <span className="spacer" />
        <div className="bar-actions">
          <NotificationBell allHref="/leader/notifications" panel />
          <span className="who">{me.fullName} · {me.role}</span>
          <Link className="btn btn-sm" href="/staff/change-password">Change password</Link>
          <button className="btn btn-sm" onClick={logout}>Log out</button>
        </div>
      </header>
      <main className="admin-main">{children(me)}</main>
    </div>
  );
}
