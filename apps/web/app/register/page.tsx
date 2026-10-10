'use client';
import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AuthCard } from '../../components/AuthCard';
import { OtpInput } from '../../components/OtpInput';
import { PartnerForm, PartnerFormResult } from '../../components/PartnerForm';
import { api, apiForm, ApiCallError } from '../../lib/api';
import { maskEmail, maskMobile, normaliseMobile } from '../../lib/mobile';

interface Otp { challengeId: string; expiresAt: string; resendAfter: string }
const TEST_MODE = process.env.NEXT_PUBLIC_OTP_TEST_MODE !== 'false';

/** V0.5 registration: the form, then "Enter the code" (Step 2 of 2), then the account status page. */
export default function Register() {
  const router = useRouter();
  const [step, setStep] = useState<'form' | 'otp'>('form');
  const [pending, setPending] = useState<{ result: PartnerFormResult; mobile: string; otp: Otp } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<Record<string, string> | undefined>();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  async function sendOtp(result: PartnerFormResult) {
    const mobile = normaliseMobile(result.values.mobile)!;
    const email = result.values.email.trim();
    setBusy(true);
    setFormError(null);
    try {
      // Phase 13: the code is emailed to (and bound to) the address on the form; registering verifies that address
      const otp = await api<Otp>('/growth-partners/register/request-otp', { method: 'POST', body: { mobile, email } });
      setPending({ result, mobile, otp });
      setCode('');
      setStep('otp');
    } catch (e) {
      if (e instanceof ApiCallError && e.code === 'VALIDATION_FAILED' && e.details?.fields) setServerErrors(e.details.fields as Record<string, string>);
      else setFormError(e instanceof ApiCallError ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function verify(ev: FormEvent) {
    ev.preventDefault();
    if (!pending) return;
    if (!/^\d{6}$/.test(code)) {
      setOtpError('Enter the 6-digit code');
      return;
    }
    setBusy(true);
    setOtpError(null);
    const form = pending.result.form;
    form.set('challengeId', pending.otp.challengeId);
    form.set('code', code);
    try {
      await apiForm('/growth-partners/register', form);
      router.push('/account');
    } catch (e) {
      if (e instanceof ApiCallError && e.code === 'VALIDATION_FAILED') {
        setServerErrors((e.details?.fields as Record<string, string>) ?? {});
        setStep('form');
      } else {
        setOtpError(e instanceof ApiCallError ? e.message : 'Something went wrong. Try again.');
        setCode('');
      }
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    if (!pending) return;
    setOtpError(null);
    try {
      const otp = await api<Otp>('/growth-partners/register/request-otp', { method: 'POST', body: { mobile: pending.mobile, email: pending.result.values.email.trim() } });
      setPending({ ...pending, otp });
      setCode('');
    } catch (e) {
      setOtpError(e instanceof ApiCallError ? e.message : 'Something went wrong. Try again.');
    }
  }

  let otpCard: React.ReactNode = null;
  if (step === 'otp' && pending) {
    const wait = Math.max(0, Math.ceil((new Date(pending.otp.resendAfter).getTime() - now) / 1000));
    otpCard = (
      <AuthCard>
        <div className="head">
          <span className="eyebrow">Step 2 of 2</span>
          <h1 className="h2">Enter the code</h1>
          <p className="body-sm">
            {TEST_MODE ? (
              <>We sent a 6-digit code to <b style={{ color: 'var(--text-primary)' }}>{maskMobile(pending.mobile)}</b>.{' '}</>
            ) : (
              <>We will send a 6-digit code to <b style={{ color: 'var(--text-primary)' }}>{maskEmail(pending.result.values.email.trim())}</b>.{' '}</>
            )}
            <button type="button" className="link" onClick={() => setStep('form')}>{TEST_MODE ? 'Change number' : 'Change details'}</button>
          </p>
        </div>
        <form className="form" onSubmit={verify} noValidate>
          <OtpInput value={code} onChange={setCode} label="One-time code" />
          {otpError ? (
            <span className="error center" role="alert">
              {otpError}{' '}
              {otpError.includes('log in') && <Link className="link" href="/login">Log in</Link>}
            </span>
          ) : (
            TEST_MODE
              ? <span className="caption center">Test mode: no SMS is sent. The code is in the server log.</span>
              : <span className="caption center">Emails can take a few minutes to arrive. Check your spam or junk folder. If nothing arrives, check the email address or request a new code.</span>
          )}
          <button className="btn btn-primary" type="submit" disabled={busy}>Verify &amp; submit registration</button>
          <span className="caption center">
            {wait > 0 ? (
              <>Didn&apos;t get it? Resend in {Math.floor(wait / 60)}:{String(wait % 60).padStart(2, '0')}</>
            ) : (
              <>Didn&apos;t get it? <button type="button" className="link" onClick={resend}>Resend code</button></>
            )}
          </span>
        </form>
      </AuthCard>
    );
  }

  // The form stays mounted (hidden) during step 2 so the chosen files are kept if the person goes back.
  return (
    <>
    {otpCard}
    <div hidden={step === 'otp'}>
    <AuthCard wide>
      <div className="head">
        <span className="eyebrow">Step 1 of 2</span>
        <h1 className="h2">Register as a Growth Partner</h1>
        <p className="body-sm">All fields are required. SGK reviews every registration before booking opens.</p>
      </div>
      {formError && <div className="banner banner-error" role="alert">{formError}</div>}
      <PartnerForm
        mode="register"
        initial={pending?.result.values}
        serverErrors={serverErrors}
        busy={busy}
        submitLabel="Send OTP"
        onSubmit={sendOtp}
        footer={<p className="body-sm center">Already registered? <Link className="link" href="/login">Log in</Link></p>}
      />
    </AuthCard>
    </div>
    </>
  );
}
