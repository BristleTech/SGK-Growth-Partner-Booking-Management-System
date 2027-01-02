'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AuthCard } from '../../components/AuthCard';
import { PageLoading } from '../../components/PageLoading';
import { api, ApiCallError } from '../../lib/api';

/**
 * Where the installed app (Android app and home-screen install) opens. One app serves everyone, so this sends each
 * person to their own panel: signed out → the entry page with every log in, investor → Investor Portal, Growth Partner
 * and staff → /account (which already knows each role's screen). A bad connection is never shown as "signed out".
 */
export default function Start() {
  const router = useRouter();
  const [failed, setFailed] = useState(false);

  function open() {
    setFailed(false);
    api<{ actorType: string }>('/auth/me')
      .then((w) => router.replace(w.actorType === 'INVESTOR' ? '/investor' : '/account'))
      .catch((e) => {
        if (e instanceof ApiCallError && e.status === 401) router.replace('/');
        else setFailed(true);
      });
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(open, []);

  if (!failed) return <PageLoading full />;
  return (
    <AuthCard>
      <div className="head">
        <h1 className="h2">Could not connect to SGK</h1>
        <p className="body-sm">Check your mobile data or Wi-Fi, then try again.</p>
      </div>
      <button type="button" className="btn btn-primary" onClick={open}>Try again</button>
    </AuthCard>
  );
}
