'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

/** The second row under the main menu on every Projects (PRM) screen (PRM screen designs). */
function SubNav({ items, label }: { items: Array<[string, string, boolean]>; label: string }) {
  return (
    <nav className="subnav" aria-label={label}>
      {items.map(([href, text, on]) => <Link key={href} href={href} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>{text}</Link>)}
    </nav>
  );
}

/** Staff: Review queue · All deals · Investment projects · Reports · PRM settings (Admin only). */
export function PrmStaffTabs({ permissions }: { permissions: string[] }) {
  const path = usePathname() ?? '';
  const items: Array<[string, string, boolean]> = [
    ['/admin/prm', 'Review queue', path === '/admin/prm'],
    ['/admin/prm/deals', 'All deals', path.startsWith('/admin/prm/deals')],
    ['/admin/prm/investments', 'Investment projects', path.startsWith('/admin/prm/investments')],
    ['/admin/prm/reports', 'Reports', path.startsWith('/admin/prm/reports')],
  ];
  if (permissions.includes('prm.settings')) items.push(['/admin/prm/settings', 'PRM settings', path.startsWith('/admin/prm/settings')]);
  return <SubNav items={items} label="Projects (PRM)" />;
}

/** Growth Partner: Overview · Project dashboard (the partner's own projects) · Payments. */
export function PrmPartnerTabs() {
  const path = usePathname() ?? '';
  return (
    <SubNav
      label="Projects"
      items={[
        ['/projects', 'Overview', path === '/projects'],
        ['/projects/mine', 'Project dashboard', path.startsWith('/projects/mine') || path.startsWith('/projects/deal') || path.startsWith('/projects/gpl')],
        ['/projects/payments', 'Payments', path.startsWith('/projects/payments')],
      ]}
    />
  );
}

/** Shown on MD, CEO and BDM screens: PRM is view-only for them (decision 4). */
export function ViewOnlyNote({ permissions }: { permissions: string[] }) {
  if (permissions.some((p) => p.startsWith('prm.') && p !== 'prm.view')) return null;
  return <div className="banner banner-info" role="note">You have view-only access to Projects. Final approval and the go-ahead are done by Admin or a Sub Admin.</div>;
}

