'use client';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { checkFile, shrinkPhoto } from '../lib/files';
import { CameraCapture } from './CameraCapture';
import { GENDER, KYC_DOCS } from '../lib/labels';
import { normaliseMobile } from '../lib/mobile';

export const CONSENT_TEXT =
  'I agree that SGK may use these details and documents to verify my identity, manage my bookings and contact me about them.';

interface Category { id: number; label: string; requiresSpecify: boolean }
interface KycRow { file?: File; name: string; status: 'Uploaded' | 'Invalid'; error?: string; existing?: boolean }

export interface PartnerFormValues {
  fullName: string;
  mobile: string;
  email: string;
  age: string;
  gender: string;
  categoryId: string;
  categoryOther: string;
}

export interface PartnerFormResult {
  values: PartnerFormValues;
  form: FormData; // fields + files, ready to send
}

/**
 * The V0.5 registration form, also used for resubmission (P3-6 = A: everything except the mobile number).
 * All fields are required (PRD §05); at least 2 KYC documents (PRD §06).
 */
export function PartnerForm(props: {
  mode: 'register' | 'resubmit';
  initial?: Partial<PartnerFormValues>;
  existingDocs?: string[];
  existingPhotoUrl?: string | null;
  serverErrors?: Record<string, string>;
  /** Phase 13: resubmission of an account whose email is verified — the address is shown but cannot be changed. */
  emailLocked?: boolean;
  busy: boolean;
  submitLabel: string;
  onSubmit: (r: PartnerFormResult) => void;
  footer?: React.ReactNode;
}) {
  const resubmit = props.mode === 'resubmit';
  const [categories, setCategories] = useState<Category[]>([]);
  const [v, setV] = useState<PartnerFormValues>({
    fullName: '', mobile: '', email: '', age: '', gender: '', categoryId: '', categoryOther: '', ...props.initial,
  });
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(props.existingPhotoUrl ?? null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  const [kyc, setKyc] = useState<Record<string, KycRow | undefined>>(
    Object.fromEntries((props.existingDocs ?? []).map((t) => [t, { name: 'On file', status: 'Uploaded' as const, existing: true }])),
  );
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Readiness marker for browser tests (as on the login form): effects run only after React has hydrated this form, so
  // data-hydrated="true" means typing now reaches the form. Changes nothing a person sees or does.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

  useEffect(() => {
    api<Category[]>('/categories').then(setCategories).catch(() => setCategories([]));
  }, []);
  useEffect(() => {
    if (props.serverErrors) setErrors((e) => ({ ...e, ...props.serverErrors }));
  }, [props.serverErrors]);

  const set = (k: keyof PartnerFormValues) => (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value }));
  const others = categories.find((c) => String(c.id) === v.categoryId)?.requiresSpecify ?? false;
  const uploaded = Object.values(kyc).filter((d) => d?.status === 'Uploaded').length;

  async function pickPhoto(f: File | undefined) {
    if (!f) return;
    const err = await checkFile(f, ['JPEG', 'PNG']);
    setPhotoError(err);
    if (err) return;
    setPhoto(f);
    setPhotoUrl(URL.createObjectURL(f));
  }

  /** Phones open their own camera app (`capture`); computers get the in-page webcam dialog. */
  function openCamera() {
    if (window.matchMedia('(pointer: coarse)').matches) cameraRef.current?.click();
    else setCameraOpen(true);
  }

  async function takePhoto(f: File | undefined) {
    if (f) await pickPhoto(await shrinkPhoto(f));
  }

  async function pickDoc(type: string, f: File | undefined) {
    if (!f) return;
    const err = await checkFile(f, ['PDF', 'JPEG', 'PNG']);
    setKyc((k) => ({ ...k, [type]: err ? { name: f.name, status: 'Invalid', error: err } : { file: f, name: f.name, status: 'Uploaded' } }));
  }

  function validate(): Record<string, string> {
    const e: Record<string, string> = {};
    if (v.fullName.trim().length < 2) e.fullName = 'Enter your full name';
    if (!resubmit && !normaliseMobile(v.mobile)) e.mobile = 'Enter a 10-digit mobile number';
    if (!/^\S+@\S+\.\S+$/.test(v.email)) e.email = 'Enter a valid email address';
    const age = Number(v.age);
    if (!/^\d{1,3}$/.test(v.age) || age < 18 || age > 100) e.age = 'Enter your age (18–100)';
    if (!GENDER[v.gender]) e.gender = 'Select your gender';
    if (!v.categoryId) e.category = 'Select your category';
    if (others && v.categoryOther.trim().length < 2) e.categoryOther = 'Please specify your category';
    if (!resubmit && !photo) e.profileImage = photoError ?? 'Add a profile picture';
    if (Object.values(kyc).some((d) => d?.status === 'Invalid')) e.kyc = 'Replace or remove the invalid document';
    else if (uploaded < 2) e.kyc = uploaded === 0 ? 'Upload any 2 identity documents' : `Upload ${2 - uploaded} more identity document — any 2 are required`;
    if (!consent) e.consent = 'Please agree so SGK can verify your identity';
    return e;
  }

  function submit(ev: FormEvent) {
    ev.preventDefault();
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length) return;
    const form = new FormData();
    form.set('fullName', v.fullName.trim());
    form.set('email', v.email.trim());
    form.set('age', v.age);
    form.set('gender', v.gender);
    form.set('categoryId', v.categoryId);
    if (others) form.set('categoryOther', v.categoryOther.trim());
    form.set('consent', 'true');
    if (photo) form.set('profileImage', photo);
    const removed: string[] = [];
    for (const [type] of KYC_DOCS) {
      const d = kyc[type];
      if (d?.file) form.set(`kyc_${type}`, d.file);
      if (!d && props.existingDocs?.includes(type)) removed.push(type);
    }
    if (removed.length) form.set('removeKycTypes', removed.join(','));
    props.onSubmit({ values: v, form });
  }

  const err = (k: string) => errors[k] && <span className="error" role="alert">{errors[k]}</span>;
  const fieldClass = (k: string) => `input${errors[k] ? ' is-invalid' : ''}`;

  return (
    <form className="form" onSubmit={submit} noValidate data-hydrated={hydrated ? 'true' : 'false'}>
      <div className="field">
        <label className="label" htmlFor="r-name">Full name<em aria-hidden="true">*</em></label>
        <input id="r-name" className={fieldClass('fullName')} autoComplete="name" value={v.fullName} onChange={set('fullName')} />
        {err('fullName')}
      </div>
      <div className="grid2">
        <div className="field">
          <label className="label" htmlFor="r-mobile">Mobile number<em aria-hidden="true">*</em></label>
          <span className={`input-group${errors.mobile ? ' is-invalid' : ''}`}>
            <span className="addon">+91</span>
            <input id="r-mobile" className="input" inputMode="numeric" autoComplete="tel-national" value={v.mobile} onChange={set('mobile')} readOnly={resubmit} aria-readonly={resubmit} />
          </span>
          {resubmit ? <span className="help">Your mobile number cannot be changed.</span> : err('mobile')}
        </div>
        <div className="field">
          <label className="label" htmlFor="r-email">Email<em aria-hidden="true">*</em></label>
          <input id="r-email" type="email" className={fieldClass('email')} autoComplete="email" value={v.email} onChange={set('email')}
            readOnly={!!props.emailLocked} aria-readonly={!!props.emailLocked} aria-describedby={props.emailLocked ? 'r-email-help' : undefined} />
          {props.emailLocked && <span id="r-email-help" className="help">This is your verified email address. To change it, contact SGK.</span>}
          {!resubmit && process.env.NEXT_PUBLIC_OTP_TEST_MODE === 'false' && (
            <span className="help">We will send your one-time codes to this email address.</span>
          )}
          {err('email')}
        </div>
        <div className="field">
          <label className="label" htmlFor="r-age">Age<em aria-hidden="true">*</em></label>
          <input id="r-age" className={fieldClass('age')} inputMode="numeric" value={v.age} onChange={set('age')} />
          {err('age')}
        </div>
        <div className="field">
          <label className="label" htmlFor="r-gender">Gender<em aria-hidden="true">*</em></label>
          <select id="r-gender" className={fieldClass('gender')} value={v.gender} onChange={set('gender')}>
            <option value="" disabled>Select</option>
            {Object.entries(GENDER).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          {err('gender')}
        </div>
      </div>
      <div className="field">
        <label className="label" htmlFor="r-cat">Category<em aria-hidden="true">*</em></label>
        <select id="r-cat" className={fieldClass('category')} value={v.categoryId} onChange={set('categoryId')}>
          <option value="" disabled>Select your category</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        {err('category')}
      </div>
      {others && (
        <div className="field">
          <label className="label" htmlFor="r-other">Please specify<em aria-hidden="true">*</em></label>
          <input id="r-other" className={fieldClass('categoryOther')} value={v.categoryOther} onChange={set('categoryOther')} />
          {err('categoryOther')}
        </div>
      )}
      <div className="field">
        <span className="label">Profile picture{!resubmit && <em aria-hidden="true">*</em>}</span>
        <div className="photo">
          {photoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="avatar" src={photoUrl} alt="Profile picture preview" />
          ) : (
            <span className="avatar" aria-hidden="true" />
          )}
          <label className="btn btn-outline btn-sm">
            {photoUrl ? 'Change picture' : 'Add picture'}
            <input type="file" accept="image/jpeg,image/png" hidden onChange={(e) => { pickPhoto(e.target.files?.[0]); e.target.value = ''; }} aria-label="Profile picture" />
          </label>
          <button type="button" className="btn btn-outline btn-sm" onClick={openCamera}>Take photo</button>
          <input ref={cameraRef} type="file" accept="image/*" capture="user" hidden tabIndex={-1} aria-hidden="true"
            onChange={(e) => { takePhoto(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
        {cameraOpen && (
          <CameraCapture onClose={() => setCameraOpen(false)} onCapture={(f) => { setCameraOpen(false); takePhoto(f); }} />
        )}
        <span className="help">JPG or PNG, up to 5 MB.</span>
        {(photoError || errors.profileImage) && <span className="error" role="alert">{photoError ?? errors.profileImage}</span>}
      </div>
      <div className="field">
        <span className="label">Identity documents (KYC)<em aria-hidden="true">*</em></span>
        <span className="help">Upload any 2 of these. PDF, JPG or PNG, up to 5 MB each. {uploaded} of 4 uploaded.</span>
        <ul className="kyc">
          {KYC_DOCS.map(([type, label]) => {
            const d = kyc[type];
            return (
              <li key={type} className={d?.status === 'Invalid' ? 'bad' : ''}>
                <div className="name">
                  <b>{label}</b>
                  {d ? <span className="file">{d.name}</span> : <span className="file">Not uploaded</span>}
                  {(d?.error || errors[`kyc_${type}`]) && <span className="error">{d?.error ?? errors[`kyc_${type}`]}</span>}
                </div>
                <div className="actions">
                  {d && <span className={d.status === 'Uploaded' ? 'badge badge-ok' : 'badge badge-bad'}>{d.status === 'Uploaded' ? 'Uploaded' : 'Invalid file'}</span>}
                  <label className="btn btn-outline btn-sm">
                    {d ? 'Replace' : 'Upload'}
                    <input type="file" accept="application/pdf,image/jpeg,image/png" hidden aria-label={`${label} document`} onChange={(e) => pickDoc(type, e.target.files?.[0])} />
                  </label>
                  {d && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setKyc((k) => ({ ...k, [type]: undefined }))}>
                      Remove
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        {err('kyc')}
      </div>
      <label className="check">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span>{CONSENT_TEXT}</span>
      </label>
      <span className="caption">How SGK handles your data: <a className="link" href="/privacy" target="_blank" rel="noopener">privacy policy</a> (opens in a new tab)</span>
      {err('consent')}
      <button className="btn btn-primary" type="submit" disabled={props.busy}>{props.submitLabel}</button>
      {props.footer}
    </form>
  );
}
