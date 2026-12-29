'use client';
import { FormEvent, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AuthCard } from '../../../components/AuthCard';
import { OtpInput } from '../../../components/OtpInput';
import { takeRememberedPage } from '../../../lib/after-login';
import { api, ApiCallError } from '../../../lib/api';
import { maskMobile } from '../../../lib/mobile';

interface Pending { challengeId: string; expiresAt: string; resendAfter: string; mobile: string }

const TEST_MODE = process.env.NEXT_PUBLIC_OTP_TEST_MODE !== 'false';

/** V0.5 "Enter the code" screen. Resend becomes available after 60 seconds (P2-3). */
export default function PartnerOtp() {
  const router = useRouter();
  const [pending, setPending] = useState<Pending | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const raw = sessionStorage.getItem('sgk_otp');
    if (!raw) {
      router.replace('/login');
      return;
    }
    setPending(JSON.parse(raw));
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [router]);

  if (!pending) return null;
  const wait = Math.max(0, Math.ceil((new Date(pending.resendAfter).getTime() - now) / 1000));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) {
      setError('Enter the 6-digit code');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api('/auth/gp/verify-otp', { method: 'POST', body: { challengeId: pending!.challengeId, code } });
      sessionStorage.removeItem('sgk_otp');
      router.push(takeRememberedPage() ?? '/account'); // e.g. the shared project they opened before signing in
    } catch (err) {
      setError(err instanceof ApiCallError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setError(null);
    try {
      const r = await api<Omit<Pending, 'mobile'>>('/auth/gp/request-otp', { method: 'POST', body: { mobile: pending!.mobile } });
      const next = { ...r, mobile: pending!.mobile };
      sessionStorage.setItem('sgk_otp', JSON.stringify(next));
      setPending(next);
      setCode('');
    } catch (err) {
      setError(err instanceof ApiCallError ? err.message : 'Something went wrong. Try again.');
    }
  }

  return (
    <AuthCard>
      <div className="head">
        <span className="eyebrow">Login</span>
        <h1 className="h2">Enter the code</h1>
        <p className="body-sm">
          {TEST_MODE ? (
            <>If <b style={{ color: 'var(--text-primary)' }}>{maskMobile(pending.mobile)}</b> is registered, we sent it a 6-digit code.{' '}</>
          ) : (
            // Phase 13: the code goes only to the verified email address on the account (same text for every number)
            <>If <b style={{ color: 'var(--text-primary)' }}>{maskMobile(pending.mobile)}</b> is registered and has a verified email address, we will send a 6-digit code to that address.{' '}</>
          )}
          <button type="button" className="link" onClick={() => router.push('/login')}>
            Change number
          </button>
        </p>
      </div>
      <form className="form" onSubmit={submit} noValidate>
        <OtpInput value={code} onChange={setCode} label="One-time code" />
        {error ? (
          <span className="error center" role="alert">
            {error}
          </span>
        ) : (
          TEST_MODE
            ? <span className="caption center">Test mode: no SMS is sent. The code is in the server log.</span>
            : <span className="caption center">Emails can take a few minutes to arrive. Check your spam or junk folder. If nothing arrives, request a new code, or contact SGK.</span>
        )}
        <button className="btn btn-primary" type="submit" disabled={busy}>
          Log in
        </button>
        <span className="caption center">
          {wait > 0 ? (
            <>Didn&apos;t get it? Resend in {Math.floor(wait / 60)}:{String(wait % 60).padStart(2, '0')}</>
          ) : (
            <>
              Didn&apos;t get it?{' '}
              <button type="button" className="link" onClick={resend}>
                Resend code
              </button>
            </>
          )}
        </span>
      </form>
    </AuthCard>
  );
}
