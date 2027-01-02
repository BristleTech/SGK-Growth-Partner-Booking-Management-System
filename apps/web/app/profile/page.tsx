'use client';
import { PageLoading } from '../../components/PageLoading';
import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AuthCard } from '../../components/AuthCard';
import { BackLink } from '../../components/BackLink';
import { api, ApiCallError } from '../../lib/api';
import { GENDER, KYC_STATUS, PARTNER_STATUS, fmtDate, statusBadge } from '../../lib/labels';
import { PartnerMe } from '../../lib/me';

/** PRD §09 profile. Only company, designation and location can be edited (D03). */
export default function Profile() {
  const router = useRouter();
  const [me, setMe] = useState<PartnerMe | null>(null);
  const [edit, setEdit] = useState(false);
  const [form, setForm] = useState({ company: '', designation: '', location: '' });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<PartnerMe>('/growth-partners/me').then(setMe).catch(() => router.replace('/login'));
  }, [router]);

  function startEdit() {
    if (!me) return;
    setForm({ company: me.company ?? '', designation: me.designation ?? '', location: me.location ?? '' });
    setEdit(true);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      setMe(await api<PartnerMe>('/growth-partners/me', { method: 'PATCH', body: form }));
      setEdit(false);
    } catch (err) {
      setError(err instanceof ApiCallError ? err.message : 'Something went wrong. Try again.');
    }
  }

  if (!me) return <PageLoading />;
  const val = (v: string | null) => v || <span className="help">Not added yet</span>;
  const dl = (label: string, value: React.ReactNode) => (
    <div><dt>{label}</dt><dd>{value}</dd></div>
  );

  return (
    <AuthCard wide>
      <div className="center-stack">
        {me.profileImageUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="avatar lg" src={me.profileImageUrl} alt="" />
        )}
        {/* Phase 12 (D-12): the partner's name is the page's single H1 — same text and look as before (bold, 20px). */}
        <h1 style={{ fontSize: 20, fontWeight: 700, lineHeight: 'inherit', margin: 0 }}>{me.fullName}</h1>
        <span className="badge badge-neutral">{me.categoryOther ? `Others · ${me.categoryOther}` : me.categoryLabel}</span>
        {me.gpId && <span className="idchip">{me.gpId}</span>}
        <span className={statusBadge(me.status)}>{PARTNER_STATUS[me.status]}</span>
      </div>
      <h2 className="section-title">Personal details</h2>
      <dl className="kvs">
        {dl('Full name', me.fullName)}
        {dl('Mobile', `+91 ${me.mobile.replace(/^\+91/, '')}`)}
        {dl('Email', me.email)}
        {dl('Age', me.age)}
        {dl('Gender', GENDER[me.gender] ?? me.gender)}
        {dl('Category', me.categoryOther ? `Others · ${me.categoryOther}` : me.categoryLabel)}
        {dl('Registration date', fmtDate(me.registeredAt))}
        {dl('KYC verification status', `${KYC_STATUS[me.kycStatus] ?? me.kycStatus} · ${me.kycDocumentCount} documents`)}
      </dl>
      <h2 className="section-title">Professional details</h2>
      {edit ? (
        <form className="form" onSubmit={save} noValidate>
          <div className="grid2">
            {([['company', 'Company / organization'], ['designation', 'Designation'], ['location', 'Location / address']] as const).map(([k, l]) => (
              <div className="field" key={k}>
                <label className="label" htmlFor={`pf-${k}`}>{l}</label>
                <input id={`pf-${k}`} className="input" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
              </div>
            ))}
          </div>
          {error && <span className="error" role="alert">{error}</span>}
          <div style={{ display: 'flex', gap: 10 }}>
            <button className="btn btn-primary btn-sm" type="submit">Save details</button>
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => setEdit(false)}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          <dl className="kvs">
            {dl('Company / organization', val(me.company))}
            {dl('Designation', val(me.designation))}
            {dl('Location / address', val(me.location))}
          </dl>
          <button className="btn btn-outline btn-sm" type="button" onClick={startEdit}>Edit professional details</button>
        </>
      )}
      <p className="caption center"><Link className="link" href="/delete-account">Delete account</Link></p>
      <div className="center"><BackLink fallback={me.status === 'ACTIVE' ? '/dashboard' : '/account'}>Back</BackLink></div>
    </AuthCard>
  );
}
