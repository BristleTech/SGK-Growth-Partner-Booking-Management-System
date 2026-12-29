'use client';
import { FormEvent, useEffect, useState } from 'react';
import { BackIcon } from '../../../../components/BackLink';
import { useRouter } from 'next/navigation';
import { InvestorAuth } from '../../../../components/InvestorAuth';
import { OtpInput } from '../../../../components/OtpInput';
import { takeRememberedPage } from '../../../../lib/after-login';
import { api, ApiCallError } from '../../../../lib/api';
import { maskMobile } from '../../../../lib/mobile';

interface Pending { challengeId: string; expiresAt: string; resendAfter: string; mobile: string }

/**
 * L02 "Enter the 6-digit code". The design shows the masked email; this screen names the mobile instead, because the
 * same answer goes to every number typed in (showing an email would tell anyone which numbers are investors).
 */
export default function InvestorCode() {
  const router = useRouter();
  const [pending, setPending] = useState<Pending | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const raw = sessionStorage.getItem('sgk_inv_otp');
    if (!raw) { router.replace('/investor/login'); return; }
    setPending(JSON.parse(raw));
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [router]);

  if (!pending) return null;
  const wait = Math.max(0, Math.ceil((new Date(pending.resendAfter).getTime() - now) / 1000));
  const until = new Date(pending.expiresAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) { setError('Enter the 6-digit code'); return; }
    setBusy(true);
    setError(null);
    try {
      await api('/auth/investor/verify-otp', { method: 'POST', body: { challengeId: pending!.challengeId, code } });
      sessionStorage.removeItem('sgk_inv_otp');
      const back = takeRememberedPage();
      router.push(back?.startsWith('/investor') ? back : '/investor');
    } catch (err) {
      setError(err instanceof ApiCallError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setError(null);
    try {
      const r = await api<Omit<Pending, 'mobile'>>('/auth/investor/request-otp', { method: 'POST', body: { mobile: pending!.mobile } });
      const next = { ...r, mobile: pending!.mobile };
      sessionStorage.setItem('sgk_inv_otp', JSON.stringify(next));
      setPending(next);
      setCode('');
    } catch (err) {
      setError(err instanceof ApiCallError ? err.message : 'Something went wrong. Try again.');
    }
  }

  return (
    <InvestorAuth>
      <button type="button" className="backlink inv-back" onClick={() => router.push('/investor/login')}><BackIcon className="backlink-icon" /><span className="backlink-text">Change number</span></button>
      <h2 className="inv-h2">Enter the 6-digit code</h2>
      <p className="inv-text">
        If <b>{maskMobile(pending.mobile)}</b> belongs to an SGK investor, we sent a code to the registered email. It works until {until}.
      </p>
      <form className="form" onSubmit={submit} noValidate>
        <OtpInput value={code} onChange={setCode} label="One-time code" />
        {error && <span className="error center" role="alert">{error}</span>}
        <button className="btn btn-primary" type="submit" disabled={busy}>Sign in</button>
        <div className="inv-row caption">
          <span>Didn&apos;t get it?</span>
          {wait > 0
            ? <span>Resend in {Math.floor(wait / 60)}:{String(wait % 60).padStart(2, '0')}</span>
            : <button type="button" className="link" onClick={resend}>Resend code</button>}
        </div>
        <span className="caption">Emails can take a few minutes. Check your spam or junk folder too.</span>
      </form>
      <div className="banner banner-info">You stay signed in on this device for 7 days. Signing in on another device signs you out here.</div>
    </InvestorAuth>
  );
}
