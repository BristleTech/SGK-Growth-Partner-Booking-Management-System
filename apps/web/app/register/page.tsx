'use client';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { BackIcon } from '../../components/BackLink';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AuthCard } from '../../components/AuthCard';
import { CameraCapture } from '../../components/CameraCapture';
import { OtpInput } from '../../components/OtpInput';
import { api, apiForm, ApiCallError } from '../../lib/api';
import { checkFile, shrinkPhoto } from '../../lib/files';
import { maskEmail, maskMobile, normaliseMobile } from '../../lib/mobile';
import { DECLARATIONS, NDA, NOMINEE_RELATIONS, TERMS_OF_ENGAGEMENT } from '../../lib/partner-agreement';
import s from './register.module.css';

interface Otp { challengeId: string; expiresAt: string; resendAfter: string }
interface Category { id: number; label: string; requiresSpecify: boolean }
const TEST_MODE = process.env.NEXT_PUBLIC_OTP_TEST_MODE !== 'false';

/** Text fields of the form, by the names the API uses. */
const TEXT_FIELDS = [
  'fullName', 'fatherName', 'dateOfBirth', 'mobile', 'altMobile', 'email', 'gender', 'categoryId', 'categoryOther', 'address', 'city', 'district',
  'state', 'pinCode', 'linkedin', 'website', 'qualification', 'organisation', 'designation', 'industry', 'experience', 'reference', 'panNumber',
  'aadhaarLast4', 'nomineeName', 'nomineeRelation', 'nomineeMobile',
] as const;
type TextField = (typeof TEXT_FIELDS)[number];
const OPTIONAL: TextField[] = ['altMobile', 'linkedin', 'website', 'categoryOther', 'reference'];
const FILES = ['profileImage', 'kyc_PAN', 'kyc_AADHAAR', 'kyc_BANK_PROOF', 'kyc_SIGNATURE'] as const;
type FileField = (typeof FILES)[number];
type Tick = keyof typeof DECLARATIONS;
/** Which step shows each field — server errors send the person back to the right step. */
const STEP2 = new Set<string>(['termsAccepted', 'ndaAccepted', 'kyc_SIGNATURE', 'declaration']);

const REQUIRED = 'This field is required.';
const FORMAT = 'Check the format of this entry.';
const empty = () => Object.fromEntries(TEXT_FIELDS.map((k) => [k, ''])) as Record<TextField, string>;

function today(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

/**
 * Registration form V2 (Bhargav's design, 2026-12-08): Step 1 details and documents, Step 2 Terms, NDA and signature,
 * then the 6-digit code emailed to the address on the form (unchanged since Phase 13), then the account status page.
 */
export default function Register() {
  const router = useRouter();
  const [phase, setPhase] = useState<1 | 2 | 'otp'>(1);
  const [v, setV] = useState(empty);
  const [files, setFiles] = useState<Partial<Record<FileField, File>>>({});
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const uploadRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const [ticks, setTicks] = useState<Record<Tick, boolean>>({ bankDeclaration: false, termsAccepted: false, ndaAccepted: false, declaration: false });
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Bumped only when the person presses Next / Submit or the server rejects the form — not on every error change,
  // so picking a file (which also updates errors) does not jump the page up to an earlier field.
  const [jump, setJump] = useState(0);
  const [categories, setCategories] = useState<Category[]>([]);
  const [otp, setOtp] = useState<Otp | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Readiness marker for browser tests: true once React has hydrated the form, so typing reaches it.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  useEffect(() => {
    api<Category[]>('/categories').then(setCategories).catch(() => setCategories([]));
  }, []);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (jump) document.querySelector('[data-bad="true"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [jump]);

  const others = categories.find((c) => String(c.id) === v.categoryId)?.requiresSpecify ?? false;
  const set = (k: TextField) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));

  async function pick(k: FileField, f: File | undefined) {
    if (!f) return;
    const err = await checkFile(f, k === 'profileImage' ? ['JPEG', 'PNG'] : ['PDF', 'JPEG', 'PNG']);
    setErrors((e) => {
      const n = { ...e };
      if (err) n[k] = err;
      else delete n[k];
      return n;
    });
    if (err) return;
    setFiles((x) => ({ ...x, [k]: f }));
    if (k === 'profileImage') setPhotoUrl(URL.createObjectURL(f));
  }

  /** Phones open their own camera app (`capture`); computers get the in-page webcam dialog. */
  function openCamera() {
    if (window.matchMedia('(pointer: coarse)').matches) cameraRef.current?.click();
    else setCameraOpen(true);
  }

  async function takePhoto(f: File | undefined) {
    if (f) await pick('profileImage', await shrinkPhoto(f));
  }

  function check1(): Record<string, string> {
    const e: Record<string, string> = {};
    for (const k of TEXT_FIELDS) if (!OPTIONAL.includes(k) && !v[k].trim()) e[k] = REQUIRED;
    if (others && !v.categoryOther.trim()) e.categoryOther = REQUIRED;
    if (v.fullName.trim() && v.fullName.trim().length < 2) e.fullName = FORMAT;
    if (v.email && !/^\S+@\S+\.\S+$/.test(v.email.trim())) e.email = FORMAT;
    for (const k of ['mobile', 'nomineeMobile', 'altMobile'] as const) if (v[k].trim() && !normaliseMobile(v[k])) e[k] = FORMAT;
    if (v.pinCode && !/^[1-9]\d{5}$/.test(v.pinCode.trim())) e.pinCode = FORMAT;
    if (v.panNumber && !/^[A-Z]{5}\d{4}[A-Z]$/.test(v.panNumber.trim().toUpperCase())) e.panNumber = FORMAT;
    if (v.aadhaarLast4 && !/^\d{4}$/.test(v.aadhaarLast4.trim())) e.aadhaarLast4 = FORMAT;
    if (v.dateOfBirth && v.dateOfBirth > today()) e.dateOfBirth = FORMAT;
    for (const k of ['profileImage', 'kyc_PAN', 'kyc_AADHAAR', 'kyc_BANK_PROOF'] as const) if (!files[k]) e[k] = errors[k] ?? 'Please upload this file.';
    if (!ticks.bankDeclaration) e.bankDeclaration = 'Please tick to continue.';
    return e;
  }

  function check2(): Record<string, string> {
    const e: Record<string, string> = {};
    if (!files.kyc_SIGNATURE) e.kyc_SIGNATURE = errors.kyc_SIGNATURE ?? 'Please upload this file.';
    for (const k of ['termsAccepted', 'ndaAccepted', 'declaration'] as const) if (!ticks[k]) e[k] = 'Please tick to continue.';
    return e;
  }

  function go(p: 1 | 2) {
    setPhase(p);
    window.scrollTo({ top: 0 });
  }

  function next() {
    const e = check1();
    setErrors(e);
    if (Object.keys(e).length) setJump((j) => j + 1);
    else go(2);
  }

  function clear() {
    setV(empty());
    setFiles({});
    setPhotoUrl(null);
    setTicks({ bankDeclaration: false, termsAccepted: false, ndaAccepted: false, declaration: false });
    setErrors({});
    setFormError(null);
  }

  /** Server field errors: show them, on the step that has the first one. */
  function showServerErrors(fields: Record<string, string>) {
    setErrors(fields);
    setJump((j) => j + 1);
    go(Object.keys(fields).every((k) => STEP2.has(k)) ? 2 : 1);
  }

  async function requestCode(): Promise<Otp | null> {
    const mobile = normaliseMobile(v.mobile)!;
    try {
      // Phase 13: the code is emailed to (and bound to) the address on the form; registering verifies that address
      return await api<Otp>('/growth-partners/register/request-otp', { method: 'POST', body: { mobile, email: v.email.trim() } });
    } catch (e) {
      if (e instanceof ApiCallError && e.code === 'VALIDATION_FAILED' && e.details?.fields) showServerErrors(e.details.fields as Record<string, string>);
      else setFormError(e instanceof ApiCallError ? e.message : 'Could not submit. Check your connection and try again.');
      return null;
    }
  }

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    const e = check2();
    setErrors(e);
    if (Object.keys(e).length) {
      setJump((j) => j + 1);
      return;
    }
    setBusy(true);
    setFormError(null);
    const o = await requestCode();
    setBusy(false);
    if (!o) return;
    setOtp(o);
    setCode('');
    setOtpError(null);
    setPhase('otp');
  }

  function buildForm(): FormData {
    const form = new FormData();
    for (const k of TEXT_FIELDS) {
      if (k === 'mobile' || (k === 'categoryOther' && !others)) continue;
      const val = v[k].trim();
      form.set(k, k === 'panNumber' ? val.toUpperCase() : val);
    }
    for (const k of Object.keys(ticks) as Tick[]) form.set(k, ticks[k] ? 'Yes' : '');
    for (const k of FILES) if (files[k]) form.set(k, files[k]!);
    return form;
  }

  async function verify(ev: FormEvent) {
    ev.preventDefault();
    if (!otp) return;
    if (!/^\d{6}$/.test(code)) {
      setOtpError('Enter the 6-digit code');
      return;
    }
    setBusy(true);
    setOtpError(null);
    const form = buildForm();
    form.set('challengeId', otp.challengeId);
    form.set('code', code);
    try {
      await apiForm('/growth-partners/register', form);
      router.push('/account');
    } catch (e) {
      if (e instanceof ApiCallError && e.code === 'VALIDATION_FAILED') showServerErrors((e.details?.fields as Record<string, string>) ?? {});
      else if (e instanceof ApiCallError) {
        setOtpError(e.message);
        setCode('');
      } else {
        // No answer at all (connection dropped while the files were uploading): the code is still good, keep it.
        setOtpError('Could not send your form. Check your connection and tap Verify again.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setOtpError(null);
    const o = await requestCode();
    if (o) {
      setOtp(o);
      setCode('');
    }
  }

  if (phase === 'otp' && otp) {
    const wait = Math.max(0, Math.ceil((new Date(otp.resendAfter).getTime() - now) / 1000));
    return (
      <AuthCard>
        <div className="head">
          <span className="eyebrow">Last step</span>
          <h1 className="h2">Enter the code</h1>
          <p className="body-sm">
            {TEST_MODE ? (
              <>We sent a 6-digit code to <b style={{ color: 'var(--text-primary)' }}>{maskMobile(normaliseMobile(v.mobile)!)}</b>.{' '}</>
            ) : (
              <>We sent a 6-digit code to <b style={{ color: 'var(--text-primary)' }}>{maskEmail(v.email.trim())}</b>.{' '}</>
            )}
            <button type="button" className="link" onClick={() => go(1)}>Change details</button>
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

  const msg = (k: string) => errors[k] && <div className={s.msg} role="alert">{errors[k]}</div>;
  const bad = (k: string) => (errors[k] ? ` ${s.bad}` : '');
  const star = <i aria-hidden="true">*</i>;

  const input = (k: TextField, label: string, o: { type?: string; full?: boolean; extra?: Record<string, string | number> } = {}) => (
    <div className={`${s.f}${o.full ? ` ${s.full}` : ''}`} data-bad={errors[k] ? 'true' : undefined}>
      <label className={s.l} htmlFor={`r-${k}`}>{label} {!OPTIONAL.includes(k) && star}</label>
      <input id={`r-${k}`} type={o.type ?? 'text'} className={bad(k).trim() || undefined} value={v[k]} onChange={set(k)}
        aria-invalid={!!errors[k]} {...o.extra} />
      {msg(k)}
    </div>
  );
  const phone = (k: 'mobile' | 'altMobile' | 'nomineeMobile', label: string) => (
    <div className={s.f} data-bad={errors[k] ? 'true' : undefined}>
      <label className={s.l} htmlFor={`r-${k}`}>{label} {!OPTIONAL.includes(k) && star}</label>
      <div className={`${s.phone}${bad(k)}`}>
        <span>+91</span>
        <input id={`r-${k}`} type="tel" inputMode="numeric" maxLength={10} autoComplete={k === 'mobile' ? 'tel-national' : 'off'}
          value={v[k]} onChange={(e) => setV((x) => ({ ...x, [k]: e.target.value.replace(/\D/g, '') }))} aria-invalid={!!errors[k]} />
      </div>
      {msg(k)}
    </div>
  );
  const select = (k: TextField, label: string, options: Array<[string, string]>) => (
    <div className={s.f} data-bad={errors[k] ? 'true' : undefined}>
      <label className={s.l} htmlFor={`r-${k}`}>{label} {star}</label>
      <select id={`r-${k}`} className={bad(k).trim() || undefined} value={v[k]} onChange={set(k)} aria-invalid={!!errors[k]}>
        <option value="">Select</option>
        {options.map(([val, l]) => <option key={val} value={val}>{l}</option>)}
      </select>
      {msg(k)}
    </div>
  );
  const upload = (k: FileField, label: string, num?: [TextField, string, Record<string, string | number>]) => (
    <div className={`${s.f} ${s.full}`} data-bad={errors[k] || (num && errors[num[0]]) ? 'true' : undefined}>
      <div className={`${s.up}${bad(k)}`}>
        <div className={s.ut}>
          <b>{label} {star}</b>
          <span className={`${s.st}${files[k] ? ` ${s.ok}` : ''}`}>{files[k]?.name ?? 'Not uploaded'}</span>
        </div>
        <label className={s.ub}>
          {files[k] ? 'Replace' : 'Upload'}
          <input type="file" accept="application/pdf,image/jpeg,image/png" aria-label={label} onChange={(e) => pick(k, e.target.files?.[0])} />
        </label>
        {num && (
          <input type="text" className={`${s.un}${bad(num[0])}${num[0] === 'panNumber' ? ` ${s.upper}` : ''}`} id={`r-${num[0]}`}
            placeholder={num[1]} aria-label={num[1]} value={v[num[0]]} onChange={set(num[0])} aria-invalid={!!errors[num[0]]} {...num[2]} />
        )}
      </div>
      {msg(k)}
      {num && msg(num[0])}
    </div>
  );
  const tick = (k: Tick) => (
    <>
      <div className={`${s.ck}${bad(k)}`} data-bad={errors[k] ? 'true' : undefined}>
        <input type="checkbox" id={`r-${k}`} checked={ticks[k]} onChange={(e) => setTicks((t) => ({ ...t, [k]: e.target.checked }))} />
        <label htmlFor={`r-${k}`}>{DECLARATIONS[k]} {star}</label>
      </div>
      {msg(k)}
    </>
  );
  const group = (label: string, note?: string) => (
    <div className={`${s.f} ${s.full}`} style={{ marginBottom: 8 }}>
      <span className={s.l}>{label} {star}</span>
      {note && <p className={s.hint}>{note}</p>}
    </div>
  );
  const terms = (rows: Array<[string, string]>, label: string) => (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <div className={s.terms} tabIndex={0} role="region" aria-label={label}>
      {rows.map(([h, b]) => <p key={h}><b>{h}.</b> {b}</p>)}
    </div>
  );

  return (
    <main className={s.page}>
      <div className={s.card}>
        {phase === 1 && (
          <div className={s.top}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className={s.logo} src="/sgk-mark.webp" alt="Shri Gurukeshav Projects logo mark" width={172} height={64} />
            <div className={s.co}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className={s.name} src="/sgk-name.webp" alt="Shri Gurukeshav Projects" width={210} height={27} />
            </div>
            <div className={s.phw} data-bad={errors.profileImage ? 'true' : undefined}>
              <label className={`${s.phbox}${photoUrl ? ` ${s.has}` : ''}${bad('profileImage')}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {photoUrl && <img src={photoUrl} alt="" />}
                {!photoUrl && <span>Passport size photo {star}</span>}
                <input ref={uploadRef} type="file" accept="image/jpeg,image/png" aria-label="Passport size photo" onChange={(e) => { pick('profileImage', e.target.files?.[0]); e.target.value = ''; }} />
              </label>
              <div className={s.phact}>
                <button type="button" onClick={() => uploadRef.current?.click()}>Upload</button>
                <button type="button" onClick={openCamera}>Camera</button>
              </div>
              <input ref={cameraRef} type="file" accept="image/*" capture="user" hidden tabIndex={-1} aria-hidden="true"
                onChange={(e) => { takePhoto(e.target.files?.[0]); e.target.value = ''; }} />
              {cameraOpen && (
                <CameraCapture onClose={() => setCameraOpen(false)} onCapture={(f) => { setCameraOpen(false); takePhoto(f); }} />
              )}
              {msg('profileImage')}
            </div>
          </div>
        )}
        <p className={s.stp}>Step {phase} of 2</p>
        <h1>Register as a Growth Partner</h1>
        <p className={s.req}>All fields marked * are required. Fill in your details as per your Aadhaar card.</p>
        {formError && <div className={s.banner} role="alert">{formError}</div>}

        <form onSubmit={submit} noValidate data-hydrated={hydrated ? 'true' : 'false'}>
          {phase === 1 && (
            <div className={s.step}>
              {input('fullName', 'Full name (as per Aadhaar)', { full: true, extra: { autoComplete: 'name', maxLength: 120 } })}
              {input('fatherName', "Father's name", { extra: { maxLength: 120 } })}
              {input('dateOfBirth', 'Date of birth', { type: 'date', extra: { max: today() } })}
              {phone('mobile', 'Mobile number (WhatsApp)')}
              {phone('altMobile', 'Alternate mobile number')}
              {input('email', 'Email ID', { type: 'email', extra: { autoComplete: 'email', maxLength: 254 } })}
              {select('gender', 'Gender', [['MALE', 'Male'], ['FEMALE', 'Female'], ['OTHER', 'Other']])}
              {!TEST_MODE && (
                <p className={`${s.hint} ${s.full}`} style={{ margin: '-8px 0 14px' }}>We will send your one-time codes to this email address.</p>
              )}
              <div className={s.full}>
                {select('categoryId', 'Category', categories.map((c) => [String(c.id), c.label]))}
              </div>
              {others && input('categoryOther', 'Please specify your category', { full: true, extra: { maxLength: 120 } })}
              {input('address', 'Current address: house no., street, area', { full: true, extra: { autoComplete: 'street-address', maxLength: 300 } })}
              {input('city', 'City', { extra: { maxLength: 80 } })}
              {input('district', 'District', { extra: { maxLength: 80 } })}
              {input('state', 'State', { extra: { maxLength: 80 } })}
              {input('pinCode', 'PIN code', { extra: { inputMode: 'numeric', maxLength: 6, autoComplete: 'postal-code' } })}
              {input('linkedin', 'LinkedIn', { extra: { maxLength: 300 } })}
              {input('website', 'Website', { extra: { maxLength: 300 } })}
              {input('qualification', 'Qualification', { extra: { maxLength: 120 } })}
              {input('organisation', 'Organisation or business name', { extra: { maxLength: 120 } })}
              {input('designation', 'Designation', { extra: { maxLength: 120 } })}
              {input('industry', 'Industry', { extra: { maxLength: 120 } })}
              {input('experience', 'Total professional experience', { extra: { maxLength: 120 } })}
              {input('reference', 'Referred by', { extra: { maxLength: 120 } })}
              {group('Identity documents (KYC)', 'Upload self-attested copies. PDF, JPG or PNG, up to 5 MB each.')}
              {upload('kyc_PAN', 'PAN card', ['panNumber', 'PAN number', { maxLength: 10 }])}
              {upload('kyc_AADHAAR', 'Aadhaar card', ['aadhaarLast4', 'Aadhaar: last 4 digits', { maxLength: 4, inputMode: 'numeric' }])}
              {group('Bank details for commission payout', 'Cancelled cheque with name printed, or passbook first page / bank statement.')}
              {upload('kyc_BANK_PROOF', 'Cancelled cheque / passbook / bank statement')}
              {input('nomineeName', 'Nominee name', { full: true, extra: { maxLength: 120 } })}
              {select('nomineeRelation', 'Nominee relation', NOMINEE_RELATIONS.map((r) => [r, r]))}
              {phone('nomineeMobile', 'Nominee mobile number')}
              <div className={s.full}>{tick('bankDeclaration')}</div>
              <div className={s.full}>
                <button type="button" className={s.pri} onClick={next}>Next</button>
                <p className={s.alt}>Need to start again? <button type="button" className={s.link} onClick={clear}>Clear form</button></p>
                <p className={s.alt}>Already registered? <Link className={s.link} href="/login">Log in</Link></p>
              </div>
            </div>
          )}
          {phase === 2 && (
            <div className={s.step}>
              {group('Terms and conditions of engagement', 'A summary is shown here; the full signed text is held by SGK and available on request.')}
              <div className={s.full}>
                {terms(TERMS_OF_ENGAGEMENT, 'Terms and conditions of engagement')}
                {tick('termsAccepted')}
              </div>
              {group('Non-disclosure agreement')}
              <div className={s.full}>
                {terms(NDA, 'Non-disclosure agreement')}
                {tick('ndaAccepted')}
              </div>
              {upload('kyc_SIGNATURE', 'Signature')}
              <div className={`${s.f} ${s.full}`}>
                <label className={s.l} htmlFor="r-signDate">Date {star}</label>
                <input id="r-signDate" type="date" readOnly value={today()} />
              </div>
              <div className={`${s.full} ${s.decl}`}>{tick('declaration')}</div>
              <div className={s.full}>
                <button type="submit" className={s.pri} disabled={busy}>{busy ? 'Submitting…' : 'Submit form'}</button>
                <p className={s.alt}><button type="button" className={s.link} onClick={() => { setErrors({}); go(1); }}><BackIcon />Back to step 1</button></p>
              </div>
            </div>
          )}
        </form>
      </div>
    </main>
  );
}
