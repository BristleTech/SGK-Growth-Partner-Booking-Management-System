'use client';
import Link from 'next/link';
import { FormEvent, Fragment, ReactNode, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { InvestorShell } from '../../../components/InvestorShell';
import { OtpInput } from '../../../components/OtpInput';
import { PageLoading } from '../../../components/PageLoading';
import { api, apiForm, ApiCallError } from '../../../lib/api';
import { checkFile } from '../../../lib/files';
import { BANK_LABEL, Bank, InvestorMe, Profile, bankBadge } from '../../../lib/irm';
import { meCache } from '../../../lib/me-cache';
import { maskEmail } from '../../../lib/mobile';

const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
const fieldErrors = (e: unknown): Record<string, string> => (e instanceof ApiCallError ? ((e.details?.fields as Record<string, string>) ?? {}) : {});

/** Add or change the bank account: a fresh code by email, the account twice, IFSC and a proof (I10). */
function BankForm({ current, holdDays, onDone, onCancel }: { current: Bank | null; holdDays: number; onDone: () => void; onCancel: () => void }) {
  const [challenge, setChallenge] = useState<string | null>(null);
  const [holder, setHolder] = useState(current?.holderName ?? '');
  const [account, setAccount] = useState('');
  const [confirm, setConfirm] = useState('');
  const [ifsc, setIfsc] = useState('');
  const [proof, setProof] = useState<File | null>(null);
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function sendCode() {
    setBusy(true); setError(null);
    try {
      const r = await api<{ challengeId: string }>('/auth/investor/step-up', { method: 'POST' });
      setChallenge(r.challengeId);
    } catch (e) {
      setError(e instanceof ApiCallError ? e.message : 'Could not send the code. Try again.');
    } finally { setBusy(false); }
  }

  async function pickProof(f: File | null) {
    setErrors((x) => ({ ...x, proof: '' }));
    if (!f) { setProof(null); return; }
    const bad = await checkFile(f, ['PDF', 'JPEG', 'PNG']);
    if (bad) { setErrors((x) => ({ ...x, proof: bad })); setProof(null); return; }
    setProof(f);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const local: Record<string, string> = {};
    if (!/^\d{6}$/.test(code)) local.code = 'Enter the 6-digit code from your email';
    if (Object.keys(local).length) { setErrors(local); return; }
    const form = new FormData();
    form.append('challengeId', challenge ?? '');
    form.append('code', code);
    form.append('holderName', holder);
    form.append('accountNumber', account);
    form.append('confirmAccountNumber', confirm);
    form.append('ifsc', ifsc);
    if (proof) form.append('proof', proof);
    setBusy(true); setError(null); setErrors({});
    try {
      await apiForm('/investor/bank', form);
      onDone();
    } catch (err) {
      const f = fieldErrors(err);
      setErrors(f);
      if (!Object.keys(f).length) setError(err instanceof ApiCallError ? err.message : 'Could not save. Try again.');
    } finally { setBusy(false); }
  }

  if (!challenge) {
    return (
      <div className="form">
        <p className="inv-text">For your safety we first email a fresh 6-digit code to your registered email.</p>
        {error && <span className="error" role="alert">{error}</span>}
        <button type="button" className="btn btn-primary" disabled={busy} onClick={sendCode}>Email me a code</button>
        <button type="button" className="btn btn-outline" onClick={onCancel}>Cancel</button>
      </div>
    );
  }
  const F = ({ id, label, children }: { id: string; label: string; children: ReactNode }) => (
    <div className="field">
      <label className="label" htmlFor={id}>{label}<em aria-hidden="true">*</em></label>
      {children}
      {errors[id] && <span className="error" role="alert">{errors[id]}</span>}
    </div>
  );
  return (
    <form className="form" onSubmit={submit} noValidate>
      <div className="field">
        <span className="label">Code from your email</span>
        <OtpInput value={code} onChange={setCode} label="Code from your email" />
        {errors.code && <span className="error" role="alert">{errors.code}</span>}
      </div>
      {F({ id: 'holderName', label: 'Account holder', children: <input id="holderName" className="input" value={holder} onChange={(e) => setHolder(e.target.value)} autoComplete="name" /> })}
      {F({ id: 'accountNumber', label: 'Account number', children: <input id="accountNumber" className="input" inputMode="numeric" value={account} onChange={(e) => setAccount(e.target.value)} autoComplete="off" /> })}
      {F({ id: 'confirmAccountNumber', label: 'Account number again', children: <input id="confirmAccountNumber" className="input" inputMode="numeric" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" onPaste={(e) => e.preventDefault()} /> })}
      {F({ id: 'ifsc', label: 'IFSC', children: <input id="ifsc" className="input" value={ifsc} onChange={(e) => setIfsc(e.target.value.toUpperCase())} autoComplete="off" placeholder="SBIN0001234" /> })}
      {F({ id: 'proof', label: 'Cancelled cheque or passbook first page', children: <input id="proof" type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => pickProof(e.target.files?.[0] ?? null)} /> })}
      {current && <p className="caption">SGK checks the new account before it is used. Payouts wait up to {holdDays} days after a change.</p>}
      {error && <span className="error" role="alert">{error}</span>}
      <button className="btn btn-primary" type="submit" disabled={busy}>Save bank account</button>
      <button type="button" className="btn btn-outline" onClick={onCancel}>Cancel</button>
    </form>
  );
}

/** I10 Profile: my details, bank for returns, updates, sign out. */
function ProfileView({ me }: { me: InvestorMe }) {
  const router = useRouter();
  const [p, setP] = useState<Profile | null>(null);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(false);
  const load = () => api<Profile>('/investor/profile').then(setP).catch(() => setError(true));
  useEffect(() => { load(); }, []);

  async function whatsapp(on: boolean) {
    setP((x) => (x ? { ...x, whatsappOptIn: on } : x));
    await api('/investor/profile/whatsapp', { method: 'PUT', body: { whatsappOptIn: on } }).catch(() => load());
  }
  async function signOut() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    meCache.clear();
    router.push('/investor/login');
  }

  if (error) return <div className="banner banner-error">Could not load your profile. Try again.</div>;
  if (!p) return <PageLoading />;
  const b = p.bank;
  return (
    <>
      <div className="inv-head">
        <span className="inv-avatar">{initials(p.fullName)}</span>
        <div><h1 className="inv-h2">{p.fullName}</h1>{p.memberSince && <small className="caption">Investor since {new Date(p.memberSince).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })}</small>}</div>
      </div>

      <div className="inv-grid">
      <section className="inv-card">
        <h2 className="inv-h3">My details</h2>
        <dl className="inv-dl">
          <dt>Mobile</dt><dd>+91 {p.mobile.replace(/^\+?91/, '')}</dd>
          <dt>Email</dt><dd>{maskEmail(p.email)}</dd>
          <dt>PAN</dt><dd>{p.panMasked}</dd>
          {p.nominees.map((n, i) => <Fragment key={i}><dt>Nominee{p.nominees.length > 1 ? ` · ${n.projectName}` : ''}</dt><dd>{n.name}{n.relation ? ` (${n.relation})` : ''}</dd></Fragment>)}
        </dl>
        <p className="caption">To change mobile or email, ask SGK{p.desk.phone ? <> on <a className="link" href={`tel:${p.desk.phone}`}>{p.desk.phone}</a></> : ''}. It is checked with a code.</p>
      </section>

      <section className="inv-card">
        <div className="inv-row"><h2 className="inv-h3">Bank for returns</h2>{b && <span className={bankBadge(b.status)}>{BANK_LABEL[b.status]}</span>}</div>
        {saved && !editing && <div className="banner banner-info" role="status">Saved. SGK will check your bank account and let you know.</div>}
        {b?.status === 'REJECTED' && !editing && <div className="banner banner-error">SGK could not verify this account: {b.rejectReason}. Please add it again.</div>}
        {editing ? (
          <BankForm current={b} holdDays={p.bankHoldDays} onCancel={() => setEditing(false)} onDone={() => { setEditing(false); setSaved(true); load(); }} />
        ) : b ? (
          <>
            <dl className="inv-dl">
              <dt>Account holder</dt><dd>{b.holderName}</dd>
              <dt>Account number</dt><dd>{b.accountMasked}</dd>
              <dt>IFSC</dt><dd>{b.ifsc}</dd>
            </dl>
            <button type="button" className="btn btn-outline" onClick={() => { setSaved(false); setEditing(true); }}>Change bank account</button>
            <p className="caption">Needs a fresh code by email. SGK verifies the new account before the next payout.</p>
          </>
        ) : (
          <>
            <p className="inv-text">Add the bank account where SGK should pay your returns.</p>
            <button type="button" className="btn btn-primary" onClick={() => { setSaved(false); setEditing(true); }}>Add bank account</button>
          </>
        )}
      </section>

      <section className="inv-card">
        <h2 className="inv-h3">Updates</h2>
        <label className="inv-check"><input type="checkbox" checked disabled /> <span>Email updates<small>Payments and returns always come by email.</small></span></label>
        <label className="inv-check"><input type="checkbox" checked={p.whatsappOptIn} onChange={(e) => whatsapp(e.target.checked)} /> <span>WhatsApp updates<small>Payment and return reminders, project news</small></span></label>
      </section>
      </div>
      <button type="button" className="btn btn-outline" onClick={signOut}>Sign out</button>
      <p className="caption center">Signed in as {me.fullName} · <Link className="link" href="/delete-account">Delete account</Link></p>
    </>
  );
}

export default function Page() {
  return <InvestorShell>{(me) => <ProfileView me={me} />}</InvestorShell>;
}
