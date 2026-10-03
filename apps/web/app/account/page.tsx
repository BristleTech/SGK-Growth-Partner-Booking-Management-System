'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AuthCard } from '../../components/AuthCard';
import { api } from '../../lib/api';

type Me =
  | { actorType: 'STAFF'; fullName: string; role: string }
  | { actorType: 'GROWTH_PARTNER'; fullName: string; gpId: string | null; status: string };

const ROLE_LABEL: Record<string, string> = { ADMIN: 'Admin', RECEPTION: 'Reception', MD: 'MD', CEO: 'CEO', BDM: 'BDM' };
const STATUS_LABEL: Record<string, string> = { PENDING_ACTIVATION: 'Pending activation', ACTIVE: 'Active', REJECTED: 'Rejected' };

/** Phase 2 placeholder after login. The real dashboards come in later phases. */
export default function Account() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [signedOut, setSignedOut] = useState(false);

  useEffect(() => {
    api<Me>('/auth/me').then(setMe).catch(() => setSignedOut(true));
  }, []);

  async function logout() {
    const staff = me?.actorType === 'STAFF';
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    router.push(staff ? '/staff/login' : '/login');
  }

  if (signedOut) {
    return (
      <AuthCard>
        <div className="head">
          <h1 className="h2">You are not logged in</h1>
        </div>
        <button className="btn btn-primary" onClick={() => router.push('/login')}>Growth Partner log in</button>
        <button className="btn btn-outline" onClick={() => router.push('/staff/login')}>SGK staff log in</button>
      </AuthCard>
    );
  }
  if (!me) return null;

  const role = me.actorType === 'STAFF' ? ROLE_LABEL[me.role] ?? me.role : 'Growth Partner';
  return (
    <AuthCard>
      <div className="head">
        <h1 className="h2">Signed in as {me.fullName}</h1>
        <p className="body-sm">
          {role}
          {me.actorType === 'GROWTH_PARTNER' && ` · ${me.gpId ?? STATUS_LABEL[me.status] ?? me.status}`}
        </p>
      </div>
      <div className="banner banner-info">Your screens are not built yet. They arrive in the next phases.</div>
      <button className="btn btn-outline" onClick={logout}>Log out</button>
    </AuthCard>
  );
}
