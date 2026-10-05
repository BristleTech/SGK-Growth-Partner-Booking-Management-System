'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { ScanOutcome, ScanResult } from '../../../components/ScanResult';
import { api, ApiCallError } from '../../../lib/api';
import { verifyPass } from '../../../lib/scan';
import { rememberScan } from '../../../lib/reception';

interface Me { actorType: string; fullName?: string; role?: string; permissions?: string[] }

/**
 * A phone camera opens this link (Q2 = A). Nothing about any booking is shown until an SGK Admin or Reception
 * account is signed in; after sign-in the staff member returns here (decision 4). The code is sent in a POST body.
 */
export default function PassLink() {
  const { code } = useParams<{ code: string }>();
  const router = useRouter();
  const [me, setMe] = useState<Me | null | 'none'>(null);
  const [result, setResult] = useState<ScanOutcome | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const m = await api<Me>('/auth/me');
      if (m.actorType !== 'STAFF' || !m.permissions?.includes('checkin.create')) return setMe('none');
      setMe(m);
      const r = await verifyPass(code);
      if (r.kind === 'VALID') rememberScan(r.booking.referenceId, code);
      setResult(r);
    } catch (e) {
      if (e instanceof ApiCallError && e.status !== 401 && e.status !== 403) setError(e.message);
      setMe('none');
    }
  }, [code]);
  useEffect(() => {
    load();
  }, [load]);

  async function signIn(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await api<{ secondFactorRequired: boolean; enrolmentRequired?: boolean }>('/auth/staff/login', { method: 'POST', body: { email, password } });
      const next = encodeURIComponent(`/p/${code}`);
      if (r.secondFactorRequired) return router.push(r.enrolmentRequired ? `/staff/second-factor?setup=1&next=${next}` : `/staff/second-factor?next=${next}`);
      setMe(null);
      load();
    } catch (err) {
      setError(err instanceof ApiCallError ? err.message : 'Something went wrong. Try again.');
    }
  }

  const header = (
    <header className="admin-bar">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/sgk-logo.png" alt="Shri Gurukeshav Projects" width={50} height={36} />
      <span style={{ fontWeight: 600 }}>{me && me !== 'none' ? 'Scan QR pass' : 'SGK QR pass'}</span>
      <span className="spacer" />
      {me && me !== 'none' && <span className="who">{me.fullName}</span>}
    </header>
  );
  if (me === null) return <div className="admin">{header}</div>;
  if (me === 'none') {
    return (
      <div className="admin">{header}
        <main className="admin-main" style={{ maxWidth: 480 }}>
          <span className="label">SGK QR pass</span>
          <h1 className="h1" style={{ fontSize: 24 }}>Staff sign-in required</h1>
          <p className="body-sm">This QR pass can only be opened by SGK Admin or Reception. No booking details are shown until you sign in.</p>
          <form className="form" onSubmit={signIn} noValidate>
            <div className="field"><label className="label" htmlFor="em">Email</label><input id="em" className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
            <div className="field"><label className="label" htmlFor="pw">Password</label><input id="pw" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
            {error && <span className="error" role="alert">{error}</span>}
            <button className="btn btn-primary" type="submit">Log in and open pass</button>
            <p className="help">After signing in you return straight to this pass.</p>
          </form>
        </main>
      </div>
    );
  }
  return (
    <div className="admin">{header}
      <main className="admin-main" style={{ maxWidth: 560 }}>
        {result && <ScanResult r={result} staffName={`${me.fullName} (${me.role === 'RECEPTION' ? 'Reception' : 'Admin'})`} onNext={() => router.push('/scan')} />}
        {error && <div className="banner banner-error">{error}</div>}
      </main>
    </div>
  );
}
