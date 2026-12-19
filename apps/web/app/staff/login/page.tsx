'use client';
import { meCache } from '../../../lib/me-cache';
import { FormEvent, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { safeNext } from '../../../lib/safe-next';
import { AuthCard } from '../../../components/AuthCard';
import { PasswordInput } from '../../../components/PasswordInput';
import { api, ApiCallError } from '../../../lib/api';

interface LoginResult { secondFactorRequired: boolean; enrolmentRequired?: boolean }

/**
 * Staff login (P2-6): a simple V0.5-style screen — email or mobile number, password, Log in.
 * Sub Admins: mobile number and no password, then the authenticator code (after their first login, which needs the password).
 */
export default function StaffLoginPage() {
  return <Suspense><StaffLogin /></Suspense>;
}

function StaffLogin() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get('next'));
  const q = next ? `next=${encodeURIComponent(next)}` : '';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const isMobile = !!email.trim() && !email.includes('@');
    if (!email.trim() || (!password && !isMobile)) {
      setError('Enter your email or mobile number, and your password');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api<LoginResult>('/auth/staff/login', { method: 'POST', body: password ? { login: email, password } : { login: email } });
      meCache.clear();
      if (r.secondFactorRequired) router.push(r.enrolmentRequired ? `/staff/second-factor?setup=1${q ? `&${q}` : ''}` : `/staff/second-factor${q ? `?${q}` : ''}`);
      else router.push(next ?? '/account');
    } catch (err) {
      setError(err instanceof ApiCallError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard>
      <div className="head">
        <span className="eyebrow">SGK staff</span>
        <h1 className="h2">Log in</h1>
      </div>
      <form className="form" onSubmit={submit} noValidate>
        <div className="field">
          <label className="label" htmlFor="email">Email or mobile number</label>
          <input id="email" className="input" type="text" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="field">
          <label className="label" htmlFor="password">Password</label>
          <PasswordInput id="password" autoComplete="current-password" value={password} onChange={setPassword} />
          <span className="help">Sub Admins: enter only your mobile number and leave this empty. You will be asked for your authenticator code. The very first time, enter the password Admin gave you.</span>
        </div>
        {error && (
          <div className="banner banner-error" role="alert">
            {error}
          </div>
        )}
        <button className="btn btn-primary" type="submit" disabled={busy}>
          Log in
        </button>
        <Link className="link" href="/staff/forgot-password">Forgot password?</Link>
      </form>
    </AuthCard>
  );
}
