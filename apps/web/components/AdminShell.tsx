'use client';
import { ReactNode, useEffect, useState } from 'react';
import { useActiveLinkInView } from './nav-scroll';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { api } from '../lib/api';
import { NotificationBell } from './Notifications';
import { meCache } from '../lib/me-cache';
import { PageLoading } from './PageLoading';

const PRM_ROLE_LABEL: Record<string, string> = { INTERNAL: 'Internal team', LEGAL: 'Legal', ACCOUNTS: 'Accounts' };

interface Staff { actorType: 'STAFF'; fullName: string; role: string; subAdminAccess?: boolean; permissions: string[] }

/** Admin layout. Only screens that exist are in the menu; the others arrive with their phases. */
export function AdminShell({ children, need }: { children: (me: Staff) => ReactNode; need: string }) {
  const router = useRouter();
  const path = usePathname();
  const [me, setMe] = useState<Staff | null>(() => meCache.staff<Staff>());
  const [denied, setDenied] = useState(() => { const c = meCache.staff<Staff>(); return !!c && !c.permissions.includes(need); });
  const nav = useActiveLinkInView(path, !!me);

  useEffect(() => {
    api<Staff | { actorType: string }>('/auth/me')
      .then((m) => {
        if (m.actorType !== 'STAFF') { meCache.clear(); return router.replace('/account'); }
        const s = m as Staff;
        setDenied(!s.permissions.includes(need));
        meCache.setStaff(s);
        setMe(s);
      })
      .catch(() => { meCache.clear(); router.replace('/staff/login'); });
  }, [router, need]);

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    meCache.clear();
    router.push('/staff/login');
  }

  if (!me) return <PageLoading full />;
  return (
    <div className="admin">
      <header className="admin-bar">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/sgk-logo.png" alt="Shri Gurukeshav Projects" width={50} height={36} />
        <nav ref={nav} aria-label="Main">
          {/* P11-19: Admin menu order (Scan QR pass kept from Phase 8) */}
          {/* An MD, CEO or BDM with Sub Admin access keeps their own approvals screen (migration 0046–0047). */}
          {['MD', 'CEO', 'BDM'].includes(me.role) && <Link href="/leader">My meeting requests</Link>}
          {me.permissions.includes('reports.view') && <Link href="/admin" className={path === '/admin' ? 'on' : ''}>Dashboard</Link>}
          {me.permissions.includes('booking.view.all') && <Link href="/admin/bookings" className={path?.startsWith('/admin/bookings') ? 'on' : ''}>Booking requests</Link>}
          {me.permissions.includes('booking.view.all') && <Link href="/admin/calendar" className={path?.startsWith('/admin/calendar') ? 'on' : ''}>Cabin calendar</Link>}
          {me.permissions.includes('checkin.create') && <Link href="/reception" className={path?.startsWith('/reception') ? 'on' : ''}>Reception</Link>}
          {me.permissions.includes('checkin.create') && <Link href="/scan" className={path?.startsWith('/scan') ? 'on' : ''}>Scan QR pass</Link>}
          {me.permissions.includes('partner.view') && <Link href="/admin/partners" className={path?.startsWith('/admin/partners') ? 'on' : ''}>Growth Partners</Link>}
          {me.permissions.includes('guest.view.all') && <Link href="/admin/guests" className={path?.startsWith('/admin/guests') ? 'on' : ''}>Guests</Link>}
          {/* Only the Admin role deletes, so only Admin sees the bin (0073). */}
          {me.permissions.includes('records.delete') && <Link href="/admin/recycle-bin" className={path?.startsWith('/admin/recycle-bin') ? 'on' : ''}>Recycle bin</Link>}
          {/* GP PRM (Layer 2): Admin, Sub Admin, the PRM teams, and MD/CEO/BDM read-only. */}
          {me.permissions.includes('prm.view') && <Link href="/admin/prm" className={path?.startsWith('/admin/prm') ? 'on' : ''}>Projects (PRM)</Link>}
          {/* IRM (Layer 3): Admin, Sub Admin, Accounts (ticked), and MD/CEO/BDM read-only. */}
          {me.permissions.includes('irm.view') && <Link href="/admin/irm" className={path?.startsWith('/admin/irm') ? 'on' : ''}>Investors (IRM)</Link>}
          {me.permissions.includes('staff.manage') && <Link href="/admin/staff" className={path?.startsWith('/admin/staff') ? 'on' : ''}>Staff</Link>}
          {me.permissions.includes('settings.manage') && <Link href="/admin/settings" className={path?.startsWith('/admin/settings') ? 'on' : ''}>Booking settings</Link>}
          {me.permissions.includes('audit.view') && <Link href="/admin/notifications" className={path?.startsWith('/admin/notifications') ? 'on' : ''}>Notification log</Link>}
          {me.permissions.includes('reports.view') && <Link href="/admin/reports" className={path?.startsWith('/admin/reports') ? 'on' : ''}>Reports</Link>}
          {me.permissions.includes('audit.view') && <Link href="/admin/audit" className={path?.startsWith('/admin/audit') ? 'on' : ''}>Audit log</Link>}
          {me.permissions.includes('audit.view') && <Link href="/admin/system" className={path?.startsWith('/admin/system') ? 'on' : ''}>System health</Link>}
        </nav>
        <span className="spacer" />
        <div className="bar-actions">
          {/* N19: Reception has no notification bell in Phase 9 */}
          {me.role !== 'RECEPTION' && <NotificationBell allHref="/admin/inbox" panel active={path?.startsWith('/admin/inbox')} />}
          <span className="who">{me.fullName}{me.role === 'SUB_ADMIN' || me.subAdminAccess ? ' · Sub Admin' : PRM_ROLE_LABEL[me.role] ? ` · ${PRM_ROLE_LABEL[me.role]}` : ['MD', 'CEO', 'BDM'].includes(me.role) ? ` · ${me.role}` : ''}</span>
          <Link className="btn btn-sm" href="/staff/change-password">Change password</Link>
          <button className="btn btn-sm" onClick={logout}>Log out</button>
        </div>
      </header>
      <main className="admin-main">
        {denied ? <div className="banner banner-error">You do not have permission to see this page.</div> : children(me)}
      </main>
    </div>
  );
}
