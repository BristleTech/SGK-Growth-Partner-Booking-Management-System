'use client';
import { meCache } from '../../lib/me-cache';
import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AuthCard } from '../../components/AuthCard';
import { api, ApiCallError } from '../../lib/api';
import { normaliseMobile } from '../../lib/mobile';
import { waitingSharedProject } from '../../lib/after-login';

interface OtpRequest { challengeId: string; expiresAt: string; resendAfter: string }
const TEST_MODE = process.env.NEXT_PUBLIC_OTP_TEST_MODE !== 'false';

/** V0.5 "Log in" screen. The answer never says whether a number is registered (P2-5). */
export default function PartnerLogin() {
  const router = useRouter();
  const [mobile, setMobile] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Readiness marker for browser tests: effects run only after React has hydrated this form and its handlers are live,
  // so data-hydrated="true" means typing now reaches the form. Changes nothing a person sees or does.
  const [hydrated, setHydrated] = useState(false);
  // Someone opened a shared project link before signing in: say why they are here.
  const [shared, setShared] = useState(false);
  useEffect(() => { setHydrated(true); setShared(waitingSharedProject()); }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const m = normaliseMobile(mobile);
    if (!m) {
      setError('Enter a 10-digit mobile number');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api<OtpRequest>('/auth/gp/request-otp', { method: 'POST', body: { mobile: m } });
      sessionStorage.setItem('sgk_otp', JSON.stringify({ ...r, mobile: m }));
      meCache.clear();
      router.push('/login/otp');
    } catch (err) {
      setError(err instanceof ApiCallError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard>
      <div className="head">
        <h1 className="h2">Log in</h1>
        <p className="body-sm">
          {TEST_MODE
            ? <>Enter your registered mobile number. We&apos;ll send a one-time code.</>
            : <>Enter your registered mobile number. If it is linked to a verified email address, we will email a one-time code to that address.</>}
        </p>
      </div>
      {shared && <div className="banner banner-info" role="status">A project was shared with you. Log in as a Growth Partner to see it.</div>}
      <form className="form" onSubmit={submit} noValidate data-hydrated={hydrated ? 'true' : 'false'}>
        <div className="field">
          <label className="label" htmlFor="mobile">
            Mobile number<em aria-hidden="true">*</em>
          </label>
          <span className={`input-group${error ? ' is-invalid' : ''}`}>
            <span className="addon">+91</span>
            <input
              id="mobile"
              className="input"
              inputMode="numeric"
              autoComplete="tel-national"
              value={mobile}
              onChange={(e) => setMobile(e.target.value)}
              aria-invalid={!!error}
              aria-describedby={error ? 'mobile-error' : undefined}
            />
          </span>
          {error && (
            <span id="mobile-error" className="error" role="alert">
              {error}
            </span>
          )}
        </div>
        <button className="btn btn-primary" type="submit" disabled={busy}>
          Send OTP
        </button>
        <p className="body-sm center">
          New here? <Link className="link" href="/register">Register as a Growth Partner</Link>
        </p>
      </form>
    </AuthCard>
  );
}
