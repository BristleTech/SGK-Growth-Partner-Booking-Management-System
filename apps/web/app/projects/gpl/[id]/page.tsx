'use client';
import { CameraButton } from '../../../../components/CameraButton';
import { BackIcon } from '../../../../components/BackLink';
import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { GpShell } from '../../../../components/GpShell';
import { PrmPartnerTabs } from '../../../../components/PrmTabs';
import { FileLine, FileViewer } from '../../../../components/PrmFiles';
import { ApiCallError, api } from '../../../../lib/api';
import { shrinkPhoto } from '../../../../lib/files';
import { inr } from '../../../../lib/prm';
import {
  DealFile, FILE_LABEL, FileKind, FormOptions, GENDERS, LAND_DOC_TYPES, LandDocType, MATCH_LABEL, PartnerDeal, SIZE_UNITS, currentPosition, fmtBytes, mapsLink, rupeesInWords,
  sniff, unitLabel, uploadWithProgress,
} from '../../../../lib/prm-gpl';

const STEPS = ['Land', 'Documents', 'Owner', 'Site visit', 'Review'];
/** Which step each field (or missing file) is on, to jump there from the error list. */
const STEP_OF: Record<string, number> = {
  title: 0, projectStage: 0, sizeValue: 0, sizeUnit: 0, askingPrice: 0, govtValue: 0, dealKind: 0, latitude: 0, address: 0, surveyDetails: 0,
  'files.LAND_DOCUMENT': 1, ownerName: 2, ownerMobile: 2, ownerEmail: 2, ownerGender: 2, ownerPanNumber: 2, ownerConsent: 2, 'files.OWNER_PHOTO': 2,
  'files.OWNER_AADHAAR': 2, 'files.OWNER_PAN': 2, 'files.SITE_PHOTO': 3, 'files.SELFIE': 3, declareTrue: 4, declareVisited: 4,
};

type Form = Record<'title' | 'projectStage' | 'sizeValue' | 'sizeUnit' | 'askingPrice' | 'govtValue' | 'dealKind' | 'latitude' | 'longitude'
  | 'address' | 'surveyDetails' | 'ownerName' | 'ownerMobile' | 'ownerEmail' | 'ownerGender' | 'ownerPanNumber', string> & { ownerConsent: boolean };
const EMPTY: Form = {
  title: '', projectStage: '', sizeValue: '', sizeUnit: 'ACRES', askingPrice: '', govtValue: '', dealKind: '', latitude: '', longitude: '',
  address: '', surveyDetails: '', ownerName: '', ownerMobile: '', ownerEmail: '', ownerGender: '', ownerPanNumber: '', ownerConsent: false,
};
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));

function fromDeal(d: PartnerDeal): Form {
  return {
    title: d.title, projectStage: str(d.land.projectStage), sizeValue: str(d.land.sizeValue), sizeUnit: d.land.sizeUnit ?? 'ACRES',
    askingPrice: str(d.land.askingPrice), govtValue: str(d.land.govtValue), dealKind: str(d.land.dealKind), latitude: str(d.land.latitude),
    longitude: str(d.land.longitude), address: str(d.land.address), surveyDetails: str(d.land.surveyDetails), ownerName: str(d.owner.name),
    ownerMobile: d.owner.mobile ? d.owner.mobile.replace(/^\+91/, '') : '', ownerEmail: str(d.owner.email), ownerGender: str(d.owner.gender), ownerPanNumber: str(d.owner.panNumber),
    ownerConsent: d.owner.consent,
  };
}

/** What the API expects: numbers as numbers, empty as null. */
function toBody(f: Form) {
  const n = (s: string) => (s.trim() === '' ? null : Number(s.replace(/,/g, '')));
  const t = (s: string) => (s.trim() === '' ? null : s.trim());
  return {
    title: f.title.trim(), sizeValue: n(f.sizeValue), sizeUnit: t(f.sizeUnit), askingPrice: n(f.askingPrice),
    govtValue: n(f.govtValue), latitude: n(f.latitude), longitude: n(f.longitude), address: t(f.address),
    surveyDetails: t(f.surveyDetails), ownerName: t(f.ownerName), ownerMobile: t(f.ownerMobile), ownerEmail: t(f.ownerEmail), ownerGender: t(f.ownerGender),
    ownerPanNumber: t(f.ownerPanNumber), ownerConsent: f.ownerConsent,
  };
}

interface Pending { key: string; kind: FileKind; name: string; pct: number; error?: string; file: File; extra: Record<string, string> }

function Wizard() {
  const { id: routeId } = useParams<{ id: string }>();
  const router = useRouter();
  const [dealId, setDealId] = useState<string | null>(routeId === 'new' ? null : routeId);
  const [deal, setDeal] = useState<PartnerDeal | null>(null);
  const [opts, setOpts] = useState<FormOptions | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [step, setStep] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [aadhaarLast4, setAadhaarLast4] = useState('');
  const [declare, setDeclare] = useState({ declareTrue: false, declareVisited: false });
  const [duplicate, setDuplicate] = useState<string[] | null>(null);
  const [done, setDone] = useState<{ dealCode: string; resubmitted: boolean } | null>(null);
  const [viewing, setViewing] = useState<DealFile | null>(null);
  const [locating, setLocating] = useState(false);
  /** What the partner is typing in the one coordinates box; null = show the saved pin. */
  const [coordText, setCoordText] = useState<string | null>(null);
  const dirty = useRef(false);

  const load = useCallback(async (id: string) => {
    const d = await api<PartnerDeal>(`/prm/deals/${id}`);
    if (!d.editable) return router.replace(`/projects/deal/${id}`);
    setDeal(d);
    return d;
  }, [router]);

  useEffect(() => {
    api<FormOptions>('/prm/gpl/form-options').then(setOpts).catch(() => undefined);
    if (dealId) load(dealId).then((d) => d && setForm(fromDeal(d))).catch(() => setBanner({ tone: 'error', text: 'This project could not be opened.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    dirty.current = true;
    setForm((f) => ({ ...f, [k]: v }));
    setErrors((e) => {
      const { [k]: _gone, ...rest } = e;
      return rest;
    });
  };

  /** Saves the form; creates the draft first if needed. Returns the deal id, or null if it could not be saved. */
  async function save(quiet = false): Promise<string | null> {
    setBanner(null);
    if (!form.title.trim()) {
      setErrors((e) => ({ ...e, title: 'Enter the land or project name' }));
      setStep(0);
      return null;
    }
    if (dealId && !dirty.current) return dealId;
    setSaving(true);
    try {
      let id = dealId;
      if (!id) {
        id = (await api<{ id: string }>('/prm/gpl', { method: 'POST', body: { title: form.title.trim() } })).id;
        setDealId(id);
        window.history.replaceState(null, '', `/projects/gpl/${id}`);
      }
      const r = await api<{ savedAt: string }>(`/prm/gpl/${id}`, { method: 'PATCH', body: toBody(form) });
      dirty.current = false;
      setSavedAt(r.savedAt);
      if (!quiet) setBanner({ tone: 'info', text: 'Draft saved. You can finish it later from Project dashboard.' });
      return id;
    } catch (e) {
      if (e instanceof ApiCallError && e.details?.fields) {
        const f = e.details.fields as Record<string, string>;
        setErrors(f);
        const first = Math.min(...Object.keys(f).map((k) => STEP_OF[k] ?? step));
        if (Number.isFinite(first)) setStep(first);
        setBanner({ tone: 'error', text: 'Please correct the marked details.' });
      } else setBanner({ tone: 'error', text: e instanceof ApiCallError ? e.message : 'Could not save. Check your connection and try again.' });
      return null;
    } finally {
      setSaving(false);
    }
  }

  /** Required details still empty on one step (all but Government guidance value), with the message shown under each. */
  function missingOn(st: number): Record<string, string> {
    const fill = 'Please fill in this detail';
    const out: Record<string, string> = {};
    const empty = (k: keyof Form) => !String(form[k] ?? '').trim();
    const need = (k: keyof Form, msg = fill) => { if (empty(k)) out[k] = msg; };
    const file = (k: FileKind, msg = 'Please add this file') => { if (!of(k).length) out[`files.${k}`] = msg; };
    if (st === 0) {
      need('title'); need('sizeValue'); need('askingPrice'); need('address'); need('surveyDetails');
      if (empty('latitude') || empty('longitude')) out.latitude = 'Please fill in the map pin (latitude, longitude)';
    }
    if (st === 1) file('LAND_DOCUMENT', 'Please add at least one land document');
    if (st === 2) {
      need('ownerName'); need('ownerEmail'); need('ownerGender', 'Please choose the gender'); need('ownerPanNumber');
      if (form.ownerMobile.length !== 10) out.ownerMobile = form.ownerMobile ? 'Enter all 10 digits' : fill;
      file('OWNER_PHOTO'); file('OWNER_AADHAAR'); file('OWNER_PAN');
      if (!form.ownerConsent) out.ownerConsent = 'Please tick to confirm';
    }
    if (st === 3) { file('SITE_PHOTO', 'Please take the site photo'); file('SELFIE', 'Please take the selfie at the site'); }
    return out;
  }

  async function go(to: number) {
    if (to > step || to === 4) {
      const id = await save(true);
      if (!id) return;
      if (to === 4) await load(id);
      // Moving forward: every step being left behind must be filled in first.
      for (let st = step; st < to && st < 4; st++) {
        const miss = missingOn(st);
        if (Object.keys(miss).length) {
          setErrors((e) => ({ ...e, ...miss }));
          setStep(st);
          setBanner({ tone: 'error', text: 'Please fill in the details marked below.' });
          // Bring the first empty field into view.
          setTimeout(() => document.querySelector('.is-invalid, .error[role="alert"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
          return;
        }
      }
    }
    setStep(to);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------- uploads ----------
  const maxFor = (kind: FileKind) => (kind === 'LAND_DOCUMENT' ? opts?.landDocMaxBytes ?? 20971520 : opts?.kycMaxBytes ?? 5242880);
  const typesFor = (kind: FileKind) => (kind === 'LAND_DOCUMENT' ? ['PDF', 'JPEG', 'PNG', 'DOC', 'DOCX'] : ['SITE_PHOTO', 'SELFIE', 'OWNER_PHOTO'].includes(kind) ? ['JPEG', 'PNG'] : ['PDF', 'JPEG', 'PNG']);

  async function send(p: Pending) {
    const id = dealId ?? (await save(true));
    if (!id) return;
    setPending((all) => all.map((x) => (x.key === p.key ? { ...x, pct: 0, error: undefined } : x)));
    const fd = new FormData();
    fd.append('kind', p.kind);
    for (const [k, v] of Object.entries(p.extra)) fd.append(k, v);
    fd.append('file', p.file, p.file.name);
    try {
      await uploadWithProgress(`/prm/gpl/${id}/files`, fd, (pct) => setPending((all) => all.map((x) => (x.key === p.key ? { ...x, pct } : x))));
      // Load first, then drop the progress row, so the box never shows empty in between (the "glitch" after adding a photo).
      await load(id).catch(() => undefined);
      setPending((all) => all.filter((x) => x.key !== p.key));
      setErrors((e) => { const { [`files.${p.kind}`]: _done, ...rest } = e; return rest; }); // the file is added: clear "Please add this file"
    } catch (e) {
      const msg = e instanceof ApiCallError ? (e.details?.fields ? Object.values(e.details.fields as Record<string, string>)[0] : e.message) : 'Upload failed.';
      setPending((all) => all.map((x) => (x.key === p.key ? { ...x, error: msg } : x)));
    }
  }

  async function addFiles(kind: FileKind, list: FileList | File[], extra: Record<string, string> = {}) {
    for (const raw of Array.from(list)) {
      const file = ['SITE_PHOTO', 'SELFIE', 'OWNER_PHOTO'].includes(kind) || (raw.type.startsWith('image/') && raw.size > maxFor(kind)) ? await shrinkPhoto(raw, 1600) : raw;
      const key = `${kind}-${Date.now()}-${Math.random()}`;
      const type = await sniff(file);
      let error: string | undefined;
      if (!type || !typesFor(kind).includes(type)) error = `This file type is not accepted. Use ${typesFor(kind).join(', ')}.`;
      else if (file.size > maxFor(kind)) error = `This file is larger than ${Math.round(maxFor(kind) / 1048576)} MB.`;
      const p: Pending = { key, kind, name: raw.name, pct: 0, error, file, extra };
      setPending((all) => [...all, p]);
      if (!error) await send(p);
    }
  }

  async function removeFile(f: DealFile) {
    if (!dealId) return;
    try {
      await api(`/prm/gpl/${dealId}/files/${f.id}`, { method: 'DELETE' });
      await load(dealId);
    } catch (e) {
      setBanner({ tone: 'error', text: e instanceof ApiCallError ? e.message : 'Could not remove the file.' });
    }
  }

  /** A photo for the site visit: the time and GPS are taken now. Camera photos are "live"; a gallery photo is marked "not live". */
  async function sitePhoto(kind: 'SITE_PHOTO' | 'SELFIE', files: FileList | null, live: boolean) {
    if (!files?.[0]) return;
    const f = files[0];
    // A photo the camera just took is only seconds old; an older file came from the gallery even if picked through "Take photo".
    const fresh = live && Date.now() - f.lastModified < 3 * 60_000;
    let gps: Record<string, string> = {};
    setLocating(true);
    try {
      const p = await currentPosition();
      gps = { latitude: String(p.latitude), longitude: String(p.longitude), accuracyM: String(p.accuracyM) };
    } catch (e) {
      setBanner({ tone: 'error', text: `${(e as Error).message} The photo is saved without GPS.` });
    } finally {
      setLocating(false);
    }
    await addFiles(kind, [f], { ...gps, capturedAt: new Date(fresh ? f.lastModified : Date.now()).toISOString(), isLive: String(fresh) });
  }

  async function usePin() {
    setLocating(true);
    try {
      const p = await currentPosition();
      set('latitude', p.latitude.toFixed(6));
      set('longitude', p.longitude.toFixed(6));
      setCoordText(null);
    } catch (e) {
      setErrors((x) => ({ ...x, latitude: (e as Error).message }));
    } finally {
      setLocating(false);
    }
  }

  async function submit() {
    const id = await save(true);
    if (!id) return;
    setSaving(true);
    setBanner(null);
    try {
      const r = await api<{ dealCode: string; status: string }>(`/prm/gpl/${id}/submit`, { method: 'POST', body: declare });
      setDone({ dealCode: r.dealCode, resubmitted: r.status !== 'SUBMITTED' });
    } catch (e) {
      if (e instanceof ApiCallError && e.code === 'PRM_DUPLICATE_PROJECT') setDuplicate((e.details?.matched as string[]) ?? []);
      else if (e instanceof ApiCallError && e.details?.fields) {
        setErrors(e.details.fields as Record<string, string>);
        setBanner({ tone: 'error', text: 'Some details are still missing. They are listed below.' });
      } else setBanner({ tone: 'error', text: e instanceof ApiCallError ? e.message : 'Could not send. Try again.' });
    } finally {
      setSaving(false);
    }
  }

  async function deleteDraft() {
    if (!dealId || !window.confirm('Delete this draft and its files? This cannot be undone.')) return;
    try {
      await api(`/prm/gpl/${dealId}`, { method: 'DELETE' });
      router.push('/projects/mine');
    } catch (e) {
      setBanner({ tone: 'error', text: e instanceof ApiCallError ? e.message : 'Could not delete the draft.' });
    }
  }

  const files = deal?.files ?? [];
  const of = (k: FileKind) => files.filter((f) => f.kind === k);
  const commission = useMemo(() => {
    const amt = Number(form.askingPrice.replace(/,/g, ''));
    if (!amt || !opts) return null;
    const s = opts.slabs.find((x) => (amt > x.minAmount || x.minAmount === 0) && (x.maxAmount === null || amt <= x.maxAmount));
    return s ? { rate: s.ratePercent, amount: (amt * s.ratePercent) / 100 } : null;
  }, [form.askingPrice, opts]);

  // ---------- result screens ----------
  if (done) {
    return (
      <section className="panel center-stack prm-result">
        <span className="badge badge-ok">{done.resubmitted ? 'Changes sent' : 'Sent to SGK'}</span>
        <h1 className="h1">{done.resubmitted ? 'Your changes are with SGK' : 'Your land deal is with SGK'}</h1>
        <span className="idchip">{done.dealCode}</span>
        <ol className="prm-next">
          <li>SGK's team reviews the land details and verifies the owner's KYC.</li>
          <li>SGK Legal checks the title, encumbrance, land use and owner identity.</li>
          <li>After final approval you get the go-ahead to confirm, then the office visit is booked.</li>
        </ol>
        <p className="help">If SGK needs anything, you will see "Action needed" on this project.</p>
        <div className="row-actions">
          <Link className="btn btn-primary" href={`/projects/deal/${dealId}`}>Open the project</Link>
          <Link className="btn btn-outline" href="/projects/mine">Project dashboard</Link>
        </div>
      </section>
    );
  }
  if (duplicate) {
    return (
      <section className="panel center-stack prm-result">
        <span className="badge badge-bad">Not sent</span>
        <h1 className="h1">This project already exists</h1>
        <p className="body-sm">This land has already been sent to SGK, so it cannot be sent again.</p>
        <ul className="prm-why">{(duplicate.length ? duplicate : ['LAND_DOCUMENT']).map((m) => <li key={m}>{MATCH_LABEL[m] ?? m}</li>)}</ul>
        <p className="help">If you think this is a mistake, check the survey details and the documents, or contact SGK.</p>
        <div className="row-actions">
          <Link className="btn btn-primary" href="/projects/mine">Go to my projects</Link>
          {deal?.canDelete && <button className="btn btn-outline" onClick={deleteDraft}>Delete draft</button>}
          <button className="btn btn-ghost" onClick={() => { setDuplicate(null); setStep(0); }}><BackIcon />Back to the form</button>
        </div>
      </section>
    );
  }

  const err = (k: string) => errors[k] && <span className="error" role="alert">{errors[k]}</span>;
  const field = (k: keyof Form, label: string, input: ReactNode, help?: ReactNode) => (
    <div className="field">
      <label className="label" htmlFor={`f-${k}`}>{label}{k !== 'govtValue' && <span className="req" aria-hidden="true"> *</span>}</label>
      {input}
      {help && <span className="help">{help}</span>}
      {err(k)}
    </div>
  );
  const text = (k: keyof Form, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input id={`f-${k}`} aria-required={k !== 'govtValue'} className={`input ${errors[k] ? 'is-invalid' : ''}`} value={form[k] as string} onChange={(e) => set(k, e.target.value as never)} {...props} />
  );
  const uploads = (kind: FileKind, docType?: LandDocType) => pending.filter((p) => p.kind === kind && (!docType || (p.extra.docType ?? 'OTHER') === docType)).map((p) => (
    <li key={p.key} className={p.error ? 'bad' : ''}>
      <div className="name"><b>{p.name}</b><span className="file">{p.error ?? `${fmtBytes(p.file.size)} · uploading ${p.pct}%`}</span>
        {!p.error && <progress max={100} value={p.pct} aria-label={`Uploading ${p.name}`} />}</div>
      {p.error && <div className="actions">
        {!/type|larger/.test(p.error) && <button className="btn btn-outline btn-sm" onClick={() => send(p)}>Retry</button>}
        <button className="btn btn-ghost btn-sm" onClick={() => setPending((a) => a.filter((x) => x.key !== p.key))}>Dismiss</button>
      </div>}
    </li>
  ));
  /** One KYC document in its own box: its number (if any) first, then the file and the upload buttons. */
  const kycSlot = (kind: FileKind, label: string, note: string, extraInput?: ReactNode) => (
    <div className="prm-docbox prm-kycbox">
      <h3 className="prm-box-title">{label}<span className="req" aria-hidden="true"> *</span></h3>
      {extraInput}
      <ul className="kyc">
        {of(kind).map((f) => <FileLine key={f.id} f={f} onOpen={setViewing} extra={<button className="btn btn-ghost btn-sm" onClick={() => removeFile(f)}>Remove</button>} />)}
        {uploads(kind)}
      </ul>
      <div className="row-actions">
        <label className="btn btn-outline btn-sm">{of(kind).length ? 'Replace' : 'Add'} file
          <input type="file" hidden accept={kind === 'OWNER_PHOTO' ? 'image/jpeg,image/png' : 'application/pdf,image/jpeg,image/png'}
            onChange={(e) => { if (e.target.files) addFiles(kind, e.target.files, kind === 'OWNER_AADHAAR' ? { aadhaarLast4 } : {}); e.target.value = ''; }}
            disabled={kind === 'OWNER_AADHAAR' && !/^\d{4}$/.test(aadhaarLast4)} />
        </label>
        <CameraButton label="Take photo" fileName={`${kind.toLowerCase()}.jpg`} facing={kind === 'OWNER_PHOTO' ? 'user' : 'environment'}
          hint={kind === 'OWNER_PHOTO' ? "The owner faces the camera in good light." : 'Hold the card flat and steady, in good light.'}
          onFiles={(files) => addFiles(kind, files, kind === 'OWNER_AADHAAR' ? { aadhaarLast4 } : {})}
          disabled={kind === 'OWNER_AADHAAR' && !/^\d{4}$/.test(aadhaarLast4)} />
      </div>
      <span className="help">{note}</span>
      {err(`files.${kind}`)}
    </div>
  );

  const missing = Object.entries(errors).filter(([k]) => STEP_OF[k] !== undefined);

  return (
    <>
      <PrmPartnerTabs />
      <div className="prm-head">
        <div>{deal?.dealCode && <span className="eyebrow">{deal.dealCode} · Edit and resubmit</span>}
          {step === 0 && <h1 className="h1">{deal?.dealCode ? form.title : 'Add land deal'}</h1>}</div>
        <div className="row-actions">
          <button className="btn btn-outline btn-sm" onClick={() => save()} disabled={saving}>{saving ? 'Saving…' : deal?.dealCode ? 'Save changes' : 'Save as draft'}</button>
          {deal?.canDelete && <button className="btn btn-ghost btn-sm" onClick={deleteDraft}>Delete draft</button>}
        </div>
      </div>
      {deal?.changeRequest && (
        <div className="banner banner-warn" role="status"><b>SGK asked for changes:</b> {deal.changeRequest.comment}</div>
      )}
      <ol className="stepper" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s} className={i === step ? 'on' : i < step ? 'done' : ''}>
            <button className="link-plain" onClick={() => go(i)} aria-current={i === step ? 'step' : undefined}>{i + 1}. {s}</button>
          </li>
        ))}
      </ol>
      {banner && <div className={`banner banner-${banner.tone}`} role={banner.tone === 'error' ? 'alert' : 'status'}>{banner.text}</div>}
      {savedAt && !banner && <p className="help">Saved {new Date(savedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</p>}

      <section className="panel form">
        {step === 0 && (
          <>
            <h2 className="section-title">Land</h2>
            <p className="help">Fields marked <span className="req">*</span> are required to send the deal. You can save a draft at any time.</p>
            {field('title', 'Land or project name', text('title', { maxLength: 160, placeholder: 'e.g. Devanahalli 4 acre plot' }))}
            <div className="field">
              <label className="label" htmlFor="f-sizeValue">Land size<span className="req" aria-hidden="true"> *</span></label>
              <div className="prm-inline">
                {text('sizeValue', { inputMode: 'decimal', placeholder: 'e.g. 4' })}
                <select className="input prm-unit" aria-label="Unit" value={form.sizeUnit} onChange={(e) => set('sizeUnit', e.target.value)}>
                  {SIZE_UNITS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </div>
              {err('sizeValue')}{err('sizeUnit')}
            </div>
            <div className="grid2">
              {field('askingPrice', 'Asking price (₹)', text('askingPrice', { inputMode: 'numeric', placeholder: 'e.g. 27000000' }), rupeesInWords(Number(form.askingPrice.replace(/,/g, ''))) || 'The owner\'s asking price for the whole land')}
              {field('govtValue', 'Government guidance value (₹, optional)', text('govtValue', { inputMode: 'numeric' }), rupeesInWords(Number(form.govtValue.replace(/,/g, ''))) || ' ')}
            </div>
            <div className="field">
              <span className="label">Map pin<span className="req" aria-hidden="true"> *</span></span>
              <div className="row-actions">
                <button type="button" className="btn btn-outline btn-sm" onClick={usePin} disabled={locating}>{locating ? 'Getting location…' : 'Use my current location'}</button>
                {form.latitude && form.longitude && <a className="link" href={mapsLink(Number(form.latitude), Number(form.longitude))} target="_blank" rel="noreferrer">Check on Google Maps</a>}
              </div>
              <input id="f-coords" className={`input ${errors.latitude ? 'is-invalid' : ''}`} aria-label="Latitude, longitude" placeholder="Latitude, longitude (e.g. 13.243700, 77.717200)"
                value={coordText ?? (form.latitude && form.longitude ? `${form.latitude}, ${form.longitude}` : '')}
                onChange={(e) => {
                  // One box for both numbers, as Google Maps copies them: "13.2437, 77.7172" (a space or comma between them).
                  const v = e.target.value;
                  setCoordText(v);
                  const m = v.match(/^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/);
                  if (m) { set('latitude', m[1]); set('longitude', m[2]); }
                  else { set('latitude', ''); set('longitude', ''); }
                }}
                onBlur={() => { if (coordText?.trim() && !form.latitude) setErrors((x) => ({ ...x, latitude: 'Enter both numbers: latitude, longitude' })); }} />
              <span className="help">Stand on the land and tap "Use my current location", or paste the coordinates from Google Maps (long-press the spot), e.g. 13.243700, 77.717200.</span>
              {err('latitude')}
            </div>
            {field('address', 'Address / landmark', <textarea id="f-address" className={`input ${errors.address ? 'is-invalid' : ''}`} maxLength={400} value={form.address} onChange={(e) => set('address', e.target.value)} />)}
            {field('surveyDetails', 'Survey / khata details', text('surveyDetails', { maxLength: 400, placeholder: 'e.g. Sy. No. 45/2A, Kundana village' }), 'Used to check that the same land is not sent twice.')}
          </>
        )}

        {step === 1 && (
          <>
            <h2 className="section-title">Land documents<span className="req" aria-hidden="true"> *</span></h2>
            <p className="body-sm">At least one document is required. Add each document in its box. PDF, JPG, PNG, DOC or DOCX, up to {Math.round((opts?.landDocMaxBytes ?? 20971520) / 1048576)} MB each, {opts?.landDocMaxFiles ?? 10} files in all.</p>
            {LAND_DOC_TYPES.map(([t, label]) => {
              const mine = of('LAND_DOCUMENT').filter((f) => (f.docType ?? 'OTHER') === t);
              const full = of('LAND_DOCUMENT').length >= (opts?.landDocMaxFiles ?? 10);
              return (
                <div className="field prm-docbox" key={t}>
                  <span className="label">{t === 'OTHER' ? '+ Other documents' : label}</span>
                  <ul className="kyc">
                    {mine.map((f) => <FileLine key={f.id} f={f} onOpen={setViewing} extra={<button className="btn btn-ghost btn-sm" onClick={() => removeFile(f)}>Remove</button>} />)}
                    {uploads('LAND_DOCUMENT', t)}
                  </ul>
                  {!full && (
                    <div className="row-actions">
                      <label className="btn btn-outline btn-sm">Upload file
                        <input type="file" hidden multiple accept=".pdf,.jpg,.jpeg,.png,.doc,.docx,application/pdf,image/jpeg,image/png"
                          onChange={(e) => { if (e.target.files) addFiles('LAND_DOCUMENT', e.target.files, { docType: t }); e.target.value = ''; }} />
                      </label>
                      <CameraButton label="Take a photo" fileName={`${t.toLowerCase()}.jpg`} hint="Hold the document flat and steady, in good light."
                        onFiles={(files) => addFiles('LAND_DOCUMENT', files, { docType: t })} />
                    </div>
                  )}
                </div>
              );
            })}
            <span className="help">{of('LAND_DOCUMENT').length} of {opts?.landDocMaxFiles ?? 10} added.</span>
            {err('files.LAND_DOCUMENT')}
          </>
        )}

        {step === 2 && (
          <>
            <h2 className="section-title">Landowner</h2>
            {field('ownerName', "Owner's full name", text('ownerName', { maxLength: 120 }))}
            <div className="grid2">
              {field('ownerMobile', "Owner's mobile", <div className="input-group"><span className="addon">+91</span><input id="f-ownerMobile" className={`input ${errors.ownerMobile ? 'is-invalid' : ''}`} inputMode="numeric" maxLength={10} placeholder="10-digit mobile"
                value={form.ownerMobile} onChange={(e) => set('ownerMobile', e.target.value.replace(/\D/g, '').slice(0, 10))} /></div>)}
              {field('ownerEmail', "Owner's email (linked to their mobile)", text('ownerEmail', { type: 'email', inputMode: 'email', maxLength: 254, placeholder: 'name@gmail.com' }))}
            </div>
            <p className="help">Later, after the in-person talks, SGK enters the agreed price and the owner accepts it with a code sent to this email.</p>
            {field('ownerGender', 'Gender', (
              <select id="f-ownerGender" className={`input prm-short-select ${errors.ownerGender ? 'is-invalid' : ''}`} value={form.ownerGender} onChange={(e) => set('ownerGender', e.target.value)}>
                <option value="">Choose gender</option>
                {GENDERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>))}

            <h2 className="section-title">Owner&apos;s KYC</h2>
            {kycSlot('OWNER_PHOTO', "Owner's photo", 'JPG or PNG, up to 5 MB.')}
            {kycSlot('OWNER_AADHAAR', "Owner's Aadhaar", 'PDF, JPG or PNG, up to 5 MB. After you send the project, the Aadhaar is shown masked; only SGK staff who verify KYC can open it.',
              <div className="field"><label className="label" htmlFor="f-a4">Last 4 digits of the Aadhaar number<span className="req" aria-hidden="true"> *</span></label>
                <input id="f-a4" className="input prm-short" inputMode="numeric" maxLength={4} placeholder="1234" value={aadhaarLast4} onChange={(e) => setAadhaarLast4(e.target.value.replace(/\D/g, ''))} />
                <span className="help">Enter these first, then add the Aadhaar file.</span></div>)}
            {kycSlot('OWNER_PAN', "Owner's PAN", 'PDF, JPG or PNG, up to 5 MB.',
              field('ownerPanNumber', 'PAN number', text('ownerPanNumber', { maxLength: 10, style: { textTransform: 'uppercase' }, placeholder: 'ABCDE1234F' })))}
            <label className="check"><input type="checkbox" checked={form.ownerConsent} onChange={(e) => set('ownerConsent', e.target.checked)} />
              <span>The owner agreed to share these details and documents with SGK for this land deal.<span className="req" aria-hidden="true"> *</span></span></label>
            {err('ownerConsent')}
          </>
        )}

        {step === 3 && (
          <>
            <h2 className="section-title">Site visit</h2>
            <p className="body-sm">Take these at the land. The time and your location are saved with each photo. A photo chosen from the gallery is marked "not live".</p>
            {(['SITE_PHOTO', 'SELFIE'] as const).map((kind) => (
              <div className="field" key={kind}>
                <span className="label">{FILE_LABEL[kind]}<span className="req" aria-hidden="true"> *</span></span>
                <ul className="kyc">{of(kind).map((f) => <FileLine key={f.id} f={f} onOpen={setViewing} />)}{uploads(kind)}</ul>
                <div className="row-actions">
                  <CameraButton className="btn btn-primary btn-sm" label={locating ? 'Getting location…' : kind === 'SELFIE' ? 'Take selfie' : 'Take live photo'}
                    facing={kind === 'SELFIE' ? 'user' : 'environment'} fileName={kind === 'SELFIE' ? 'selfie.jpg' : 'site-photo.jpg'}
                    hint={kind === 'SELFIE' ? 'Take a selfie at the land, with the land behind you.' : 'Point the camera at the land.'}
                    onFiles={(files) => sitePhoto(kind, files, true)} />
                  <label className="btn btn-ghost btn-sm">Choose from gallery
                    <input type="file" hidden accept="image/jpeg,image/png" onChange={(e) => { sitePhoto(kind, e.target.files, false); e.target.value = ''; }} />
                  </label>
                </div>
                {err(`files.${kind}`)}
              </div>
            ))}
          </>
        )}

        {step === 4 && (
          <>
            <h2 className="section-title">Review and send</h2>
            {missing.length > 0 && (
              <div className="banner banner-error" role="alert"><b>Still needed:</b>
                <ul>{missing.map(([k, m]) => <li key={k}><button className="link" onClick={() => setStep(STEP_OF[k])}>{m}</button></li>)}</ul>
              </div>
            )}
            <dl className="kvs">
              <div><dt>Land</dt><dd>{form.title}</dd></div>
              <div><dt>Size</dt><dd>{form.sizeValue ? `${form.sizeValue} ${unitLabel(form.sizeUnit)}` : '—'}</dd></div>
              <div><dt>Asking price</dt><dd>{form.askingPrice ? inr(Number(form.askingPrice)) : '—'}</dd></div>
              <div><dt>Survey details</dt><dd>{form.surveyDetails || '—'}</dd></div>
              <div><dt>Map pin</dt><dd>{form.latitude ? <a className="link" href={mapsLink(Number(form.latitude), Number(form.longitude))} target="_blank" rel="noreferrer">{Number(form.latitude).toFixed(5)}, {Number(form.longitude).toFixed(5)}</a> : '—'}</dd></div>
              <div><dt>Owner</dt><dd>{form.ownerName || '—'}{form.ownerMobile ? ` · +91 ${form.ownerMobile}` : ''}</dd></div>
              <div><dt>Files</dt><dd>{of('LAND_DOCUMENT').length} land documents · owner KYC {['OWNER_PHOTO', 'OWNER_AADHAAR', 'OWNER_PAN'].filter((k) => of(k as FileKind).length).length}/3 · site visit {['SITE_PHOTO', 'SELFIE'].filter((k) => of(k as FileKind).length).length}/2</dd></div>
            </dl>
            {commission && (
              <div className="prm-preview">
                <span className="help">Your commission if the deal closes at the asking price</span>
                <b className="prm-money">{inr(commission.amount)}</b>
                <span className="help">{commission.rate}% of the final agreed land price, before TDS. The final amount depends on the agreed price.</span>
              </div>
            )}
            <label className="check"><input type="checkbox" checked={declare.declareTrue} onChange={(e) => setDeclare((d) => ({ ...d, declareTrue: e.target.checked }))} />
              <span>The details and documents are true and complete to the best of my knowledge.<span className="req" aria-hidden="true"> *</span></span></label>
            {err('declareTrue')}
            <label className="check"><input type="checkbox" checked={declare.declareVisited} onChange={(e) => setDeclare((d) => ({ ...d, declareVisited: e.target.checked }))} />
              <span>I visited this land and met the owner in person.<span className="req" aria-hidden="true"> *</span></span></label>
            {err('declareVisited')}
          </>
        )}
      </section>

      <div className="prm-wizard-nav">
        {step > 0 ? <button className="btn btn-outline" onClick={() => go(step - 1)}><BackIcon />Back</button> : <Link className="btn btn-outline" href="/projects/mine">Cancel</Link>}
        {step < 4 ? <button className="btn btn-primary" onClick={() => go(step + 1)} disabled={saving}>{saving ? 'Saving…' : 'Next'}</button>
          : <button className="btn btn-primary" onClick={submit} disabled={saving || !declare.declareTrue || !declare.declareVisited}>{saving ? 'Sending…' : deal?.dealCode ? 'Resubmit to SGK' : 'Submit to SGK'}</button>}
      </div>
      {viewing && <FileViewer file={{ id: viewing.id, name: viewing.name, label: FILE_LABEL[viewing.kind] ?? viewing.kind }} onClose={() => setViewing(null)} />}
    </>
  );
}

export default function Page() {
  return <GpShell>{() => <Wizard />}</GpShell>;
}
