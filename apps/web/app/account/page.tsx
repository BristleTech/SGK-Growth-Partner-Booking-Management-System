'use client';
import { PageLoading } from '../../components/PageLoading';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AuthCard } from '../../components/AuthCard';
import { api } from '../../lib/api';
import { KYC_STATUS, PARTNER_STATUS, statusBadge } from '../../lib/labels';
import { PartnerMe } from '../../lib/me';
import { WrongDoor } from '../../components/InvestorAuth';

type Who = { actorType: 'STAFF'; fullName: string; role: string; subAdminAccess?: boolean; permissions: string[] } | { actorType: 'GROWTH_PARTNER' } | { actorType: 'INVESTOR' };
const ROLE_LABEL: Record<string, string> = { ADMIN: 'Admin', SUB_ADMIN: 'Sub Admin', RECEPTION: 'Reception', MD: 'MD', CEO: 'CEO', BDM: 'BDM', INTERNAL: 'Internal team', LEGAL: 'Legal', ACCOUNTS: 'Accounts', PROJECT_MANAGER: 'Project Manager' };

/** V0.5 account status page for partners; a simple signed-in page for staff until their screens exist. */
export default function Account() {
  const router = useRouter();
  const [who, setWho] = useState<Who | null>(null);
  const [me, setMe] = useState<PartnerMe | null>(null);
  const [signedOut, setSignedOut] = useState(false);

  useEffect(() => {
    api<Who>('/auth/me')
      .then(async (w) => {
        if (w.actorType === 'STAFF' && w.role === 'RECEPTION') return router.replace('/reception'); // R24
        if (w.actorType === 'STAFF' && (w.role === 'ADMIN' || w.role === 'SUB_ADMIN')) return router.replace('/admin'); // Phase 11: Admin (and Sub Admin) lands on the Dashboard
        if (w.actorType === 'STAFF' && ['INTERNAL', 'LEGAL', 'ACCOUNTS'].includes(w.role)) return router.replace('/admin/prm'); // GP PRM teams land on the Review queue
        if (w.actorType === 'STAFF' && w.role === 'PROJECT_MANAGER') return router.replace('/staff/irm'); // IRM Phase 3: My sites (phone)
        setWho(w);
        if (w.actorType === 'GROWTH_PARTNER') setMe(await api<PartnerMe>('/growth-partners/me'));
      })
      .catch(() => setSignedOut(true));
  }, []);

  async function logout() {
    const staff = who?.actorType === 'STAFF';
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.push(staff ? '/staff/login' : '/login');
  }

  if (signedOut) {
    return (
      <AuthCard>
        <div className="head"><h1 className="h2">You are not logged in</h1></div>
        <Link className="btn btn-primary" href="/login">Growth Partner log in</Link>
        <Link className="btn btn-outline" href="/investor/login">Investor log in</Link>
        <Link className="btn btn-outline" href="/staff/login">SGK staff log in</Link>
      </AuthCard>
    );
  }
  if (!who) return <PageLoading />;
  if (who.actorType === 'INVESTOR') return <WrongDoor kind="INVESTOR" />; // L03: an investor account opens only the Investor Portal

  if (who.actorType === 'STAFF') {
    // Phase 8 (Q4): Reception has only Scan QR pass.
    if (['RECEPTION', 'ADMIN', 'SUB_ADMIN', 'INTERNAL', 'LEGAL', 'ACCOUNTS', 'PROJECT_MANAGER'].includes(who.role)) return null; // redirected by the effect above (R24; Phase 11 Dashboard)
    return (
      <AuthCard>
        <div className="head">
          <h1 className="h2">Signed in as {who.fullName}</h1>
          <p className="body-sm">{ROLE_LABEL[who.role] ?? who.role}{who.subAdminAccess ? ' + Sub Admin' : ''}</p>
        </div>
        {['MD', 'CEO', 'BDM'].includes(who.role) ? (
          <>
            <Link className="btn btn-primary" href="/leader">Meeting requests</Link>
            {who.permissions.includes('prm.view') && <Link className="btn btn-outline" href="/admin/prm">Projects (PRM)</Link>}
            {who.permissions.includes('irm.view') && <Link className="btn btn-outline" href="/admin/irm">Investors (IRM)</Link>}
            {who.subAdminAccess && <Link className="btn btn-outline" href="/admin">Sub Admin area</Link>}
          </>
        ) : who.permissions.includes('booking.view.all') ? (
          <>
            <Link className="btn btn-primary" href="/admin/bookings">Booking requests</Link>
            <Link className="btn btn-outline" href="/admin/partners">Growth Partners</Link>
          </>
        ) : who.permissions.includes('partner.view') ? (
          <Link className="btn btn-primary" href="/admin/partners">Growth Partners</Link>
        ) : (
          <div className="banner banner-info">No screens are assigned to your role. Please contact SGK admin.</div>
        )}
        {who.permissions.includes('checkin.create') && <Link className="btn btn-outline" href="/scan">Scan QR pass</Link>}
        <Link className="btn btn-outline" href="/staff/change-password">Change password</Link>
        <button className="btn btn-outline" onClick={logout}>Log out</button>
      </AuthCard>
    );
  }
  if (!me) return <PageLoading />;

  const avatar = me.profileImageUrl ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img className="avatar lg" src={me.profileImageUrl} alt="" />
  ) : null;

  if (me.status === 'ACTIVE') {
    return (
      <AuthCard>
        <div className="center-stack">
          {avatar}
          <h1 className="h2">Your account is active</h1>
          <span className="idchip">{me.gpId}</span>
          <Link className="btn btn-primary" href="/dashboard">Go to dashboard</Link>
          <Link className="btn btn-outline" href="/profile">View your profile</Link>
          <button className="link" onClick={logout}>Log out</button>
        </div>
      </AuthCard>
    );
  }

  const pending = me.status === 'PENDING_ACTIVATION';
  return (
    <AuthCard>
      <div className="center-stack">
        {avatar}
        <h1 className="h2">{pending ? `Thank you, ${me.fullName.split(' ')[0]}. Your registration is with SGK` : 'Registration not approved'}</h1>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
          <span className={statusBadge(me.status)}>{PARTNER_STATUS[me.status]}</span>
          <span className="badge badge-neutral">KYC: {KYC_STATUS[me.kycStatus] ?? me.kycStatus}</span>
        </div>
        <p className="body-sm">
          {pending
            ? 'SGK admin is checking your details and identity documents. Cabin booking opens once your account is activated. Check this page for updates.'
            : 'SGK could not activate your account.'}
        </p>
      </div>
      {!pending && me.rejectionReason && (
        <div className="banner banner-error" role="status"><b>Reason:</b> {me.rejectionReason}</div>
      )}
      {!pending && me.canResubmit && <Link className="btn btn-primary" href="/resubmit">Update and resubmit</Link>}
      <button className="btn btn-outline" onClick={logout}>Log out</button>
      <p className="caption center"><Link className="link" href="/delete-account">Delete account</Link></p>
    </AuthCard>
  );
}
