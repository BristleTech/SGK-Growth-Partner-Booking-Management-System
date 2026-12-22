'use client';
import { FormEvent, useState } from 'react';
import { BackIcon } from '../../../components/BackLink';
import Link from 'next/link';
import { AuthCard } from '../../../components/AuthCard';
import { PasswordInput } from '../../../components/PasswordInput';
import { OtpInput } from '../../../components/OtpInput';
import { api, ApiCallError } from '../../../lib/api';

type Step = 'email' | 'code' | 'done';

/** Staff "Forgot password": email → 6-digit code from the email + new password twice → done. */
export default function StaffForgotPassword() {
  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fail = (err: unknown) => {
    if (err instanceof ApiCallError && err.details?.fields) setErrors(err.details.fields as Record<string, string>);
    else setError(err instanceof ApiCallError ? err.message : 'Something went wrong. Try again.');
  };

  async function sendCode(e?: FormEvent) {
    e?.preventDefault();
    setErrors({});
    setError(null);
    setInfo(null);
    if (!email.trim()) return setErrors({ email: 'Enter your email' });
    setBusy(true);
    try {
      await api('/auth/staff/forgot-password', { method: 'POST', body: { email: email.trim() } });
      if (step === 'code') setInfo('If a new code was due, it is on its way. Codes can be requested once a minute.');
      setStep('code');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function reset(e: FormEvent) {
    e.preventDefault();
    const f: Record<string, string> = {};
    if (code.length !== 6) f.code = 'Enter the 6-digit code from the email';
    if (!next) f.newPassword = 'Enter a new password';
    else if (next !== again) f.confirm = 'The two new passwords do not match';
    setErrors(f);
    setError(null);
    setInfo(null);
    if (Object.keys(f).length) return;
    setBusy(true);
    try {
      await api('/auth/staff/reset-password', { method: 'POST', body: { email: email.trim(), code, newPassword: next } });
      setStep('done');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  const err = (k: string) => errors[k] && <span className="error" role="alert">{errors[k]}</span>;
  const head = (title: string) => (
    <div className="head">
      <span className="eyebrow">SGK staff</span>
      <h1 className="h2">{title}</h1>
    </div>
  );

  if (step === 'done') {
    return (
      <AuthCard>
        {head('Password reset')}
        <div className="banner banner-info" role="status">Your new password is set. Log in with it now. If your account uses an authenticator app, you will still be asked for its code.</div>
        <Link className="btn btn-primary" href="/staff/login">Log in</Link>
      </AuthCard>
    );
  }

  if (step === 'code') {
    return (
      <AuthCard>
        {head('Check your email')}
        <p className="body-sm">If <b>{email.trim()}</b> belongs to an SGK staff account, we have sent it a 6-digit code. The code expires in 15 minutes.</p>
        <form className="form" onSubmit={reset} noValidate>
          <div className="field">
            <OtpInput value={code} onChange={setCode} label="Code from the email" />
            {err('code')}
          </div>
          <div className="field">
            <label className="label" htmlFor="new">New password</label>
            <PasswordInput id="new" autoComplete="new-password" value={next} onChange={setNext} />
            <span className="body-sm">At least 12 characters.</span>
            {err('newPassword')}
          </div>
          <div className="field">
            <label className="label" htmlFor="confirm">New password again</label>
            <PasswordInput id="confirm" autoComplete="new-password" value={again} onChange={setAgain} />
            {err('confirm')}
          </div>
          {error && <div className="banner banner-error" role="alert">{error}</div>}
          {info && <div className="banner banner-info" role="status">{info}</div>}
          <button className="btn btn-primary" type="submit" disabled={busy}>Set new password</button>
          <button className="link" type="button" onClick={() => void sendCode()} disabled={busy}>Send a new code</button>
        </form>
      </AuthCard>
    );
  }

  return (
    <AuthCard>
      {head('Forgot password')}
      <p className="body-sm">Enter the email you use to log in. We will email you a code to set a new password.</p>
      <form className="form" onSubmit={sendCode} noValidate>
        <div className="field">
          <label className="label" htmlFor="email">Email</label>
          <input id="email" className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          {err('email')}
        </div>
        {error && <div className="banner banner-error" role="alert">{error}</div>}
        <button className="btn btn-primary" type="submit" disabled={busy}>Email me a code</button>
        <Link className="btn btn-outline" href="/staff/login"><BackIcon />Back to log in</Link>
      </form>
    </AuthCard>
  );
}
