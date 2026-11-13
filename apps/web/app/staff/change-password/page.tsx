'use client';
import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AuthCard } from '../../../components/AuthCard';
import { api, ApiCallError } from '../../../lib/api';

/** A signed-in staff member changes their own password (current password, new password twice). */
export default function StaffChangePassword() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ actorType: string }>('/auth/me')
      .then((m) => (m.actorType === 'STAFF' ? setReady(true) : router.replace('/account')))
      .catch(() => router.replace('/staff/login'));
  }, [router]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const f: Record<string, string> = {};
    if (!current) f.currentPassword = 'Enter your current password';
    if (!next) f.newPassword = 'Enter a new password';
    else if (next !== again) f.confirm = 'The two new passwords do not match';
    setErrors(f);
    setError(null);
    if (Object.keys(f).length) return;
    setBusy(true);
    try {
      await api('/auth/staff/change-password', { method: 'POST', body: { currentPassword: current, newPassword: next } });
      setDone(true);
    } catch (err) {
      if (err instanceof ApiCallError && err.details?.fields) setErrors(err.details.fields as Record<string, string>);
      else setError(err instanceof ApiCallError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (!ready) return null;
  if (done) {
    return (
      <AuthCard>
        <div className="head">
          <span className="eyebrow">SGK staff</span>
          <h1 className="h2">Password changed</h1>
        </div>
        <div className="banner banner-info" role="status">Use your new password next time you log in. Any other devices signed in to your account have been logged out.</div>
        <Link className="btn btn-primary" href="/account">Continue</Link>
      </AuthCard>
    );
  }
  const err = (k: string) => errors[k] && <span className="error" role="alert">{errors[k]}</span>;
  return (
    <AuthCard>
      <div className="head">
        <span className="eyebrow">SGK staff</span>
        <h1 className="h2">Change password</h1>
      </div>
      <form className="form" onSubmit={submit} noValidate>
        <div className="field">
          <label className="label" htmlFor="current">Current password</label>
          <input id="current" className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          {err('currentPassword')}
        </div>
        <div className="field">
          <label className="label" htmlFor="new">New password</label>
          <input id="new" className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
          <span className="body-sm">At least 12 characters.</span>
          {err('newPassword')}
        </div>
        <div className="field">
          <label className="label" htmlFor="confirm">New password again</label>
          <input id="confirm" className="input" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
          {err('confirm')}
        </div>
        {error && <div className="banner banner-error" role="alert">{error}</div>}
        <button className="btn btn-primary" type="submit" disabled={busy}>Change password</button>
        <Link className="btn btn-outline" href="/account">Cancel</Link>
      </form>
    </AuthCard>
  );
}
