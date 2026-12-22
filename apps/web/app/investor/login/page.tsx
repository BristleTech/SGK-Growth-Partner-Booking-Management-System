'use client';
import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { InvestorAuth } from '../../../components/InvestorAuth';
import { LockIcon } from '../../../components/LockIcon';
import { api, ApiCallError } from '../../../lib/api';
import { meCache } from '../../../lib/me-cache';
import { normaliseMobile } from '../../../lib/mobile';

interface OtpRequest { challengeId: string; expiresAt: string; resendAfter: string }

/** L01 Investor sign-in. The answer is the same for every number, so it never says who is an investor. */
export default function InvestorLogin() {
  const router = useRouter();
  const [mobile, setMobile] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const m = normaliseMobile(mobile);
    if (!m) { setError('Enter a 10-digit mobile number'); return; }
    setBusy(true);
    setError(null);
    try {
      const r = await api<OtpRequest>('/auth/investor/request-otp', { method: 'POST', body: { mobile: m } });
      sessionStorage.setItem('sgk_inv_otp', JSON.stringify({ ...r, mobile: m }));
      meCache.clear();
      router.push('/investor/login/code');
    } catch (err) {
      setError(err instanceof ApiCallError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <InvestorAuth>
      <h2 className="inv-h2">Sign in</h2>
      <form className="form" onSubmit={submit} noValidate data-hydrated={hydrated ? 'true' : 'false'}>
        <div className="field">
          <label className="label" htmlFor="mobile">Mobile number</label>
          <span className={`input-group${error ? ' is-invalid' : ''}`}>
            <span className="addon">+91</span>
            <input id="mobile" className="input" inputMode="numeric" autoComplete="tel-national" value={mobile} onChange={(e) => setMobile(e.target.value)}
              aria-invalid={!!error} aria-describedby={error ? 'mobile-error' : 'mobile-help'} />
          </span>
          {error
            ? <span id="mobile-error" className="error" role="alert">{error}</span>
            : <span id="mobile-help" className="caption">The number SGK has for your investment. We email a 6-digit code to your registered email.</span>}
        </div>
        <button className="btn btn-primary" type="submit" disabled={busy}>Send code</button>
      </form>
      <div className="inv-note"><LockIcon /> <span><b>Investors only.</b> This sign-in opens the Investor Portal, not cabin booking or the Growth Partner panel.</span></div>
      <p className="caption">
        Not an investor yet? Your account opens automatically once SGK records your first payment.{' '}
        Growth Partner? <Link className="link" href="/login">Sign in to the partner panel</Link>
      </p>
    </InvestorAuth>
  );
}
