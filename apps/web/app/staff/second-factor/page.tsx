'use client';
import { FormEvent, Suspense, useEffect, useState } from 'react';
import { BackIcon } from '../../../components/BackLink';
import { useRouter, useSearchParams } from 'next/navigation';
import QRCode from 'qrcode';
import { AuthCard } from '../../../components/AuthCard';
import { OtpInput } from '../../../components/OtpInput';
import { safeNext } from '../../../lib/safe-next';
import { api, ApiCallError } from '../../../lib/api';

/**
 * Authenticator-app step for Admin, MD, CEO and BDM (C11).
 * First time: shows a QR code to add SGK to the authenticator app, then asks for a code.
 */
function SecondFactor() {
  const router = useRouter();
  const params = useSearchParams();
  const setup = params.get('setup') === '1';
  const next = safeNext(params.get('next'));
  const [qr, setQr] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!setup) return;
    api<{ otpauthUri: string; secret: string }>('/auth/staff/second-factor/setup', { method: 'POST' })
      .then(async (r) => {
        setSecret(r.secret);
        setQr(await QRCode.toDataURL(r.otpauthUri, { margin: 1, width: 200 }));
      })
      .catch((err) => setError(err instanceof ApiCallError ? err.message : 'Something went wrong. Log in again.'));
  }, [setup]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) {
      setError('Enter the 6-digit code from your authenticator app');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api('/auth/staff/second-factor', { method: 'POST', body: { code } });
      router.push(next ?? '/account');
    } catch (err) {
      setError(err instanceof ApiCallError ? err.message : 'Something went wrong. Try again.');
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard>
      <div className="head">
        <span className="eyebrow">SGK staff</span>
        <h1 className="h2">{setup ? 'Set up your authenticator app' : 'Enter your authenticator code'}</h1>
        <p className="body-sm">
          {setup
            ? 'Scan this code with an authenticator app (for example Google Authenticator or Microsoft Authenticator), then enter the 6-digit code it shows.'
            : 'Open your authenticator app and enter the 6-digit code for SGK Growth Partner.'}
        </p>
      </div>
      {setup && qr && (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="qr" src={qr} alt="QR code to add SGK Growth Partner to your authenticator app" />
          <div className="field">
            <span className="caption">Can&apos;t scan? Enter this key in the app instead:</span>
            <span className="secret">{secret}</span>
          </div>
        </>
      )}
      <form className="form" onSubmit={submit} noValidate>
        <OtpInput value={code} onChange={setCode} label="Authenticator code" />
        {error && (
          <span className="error center" role="alert">
            {error}
          </span>
        )}
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {setup ? 'Confirm and log in' : 'Log in'}
        </button>
        <span className="caption center">
          <button type="button" className="link" onClick={() => router.push('/staff/login')}>
            <BackIcon />Back to staff login
          </button>
        </span>
      </form>
    </AuthCard>
  );
}

export default function SecondFactorPage() {
  return (
    <Suspense>
      <SecondFactor />
    </Suspense>
  );
}
