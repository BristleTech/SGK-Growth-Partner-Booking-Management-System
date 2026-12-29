'use client';
import { InvestorAccept } from '../../../../components/PrmConsent';
import { BackIcon } from '../../../../components/BackLink';
import { CameraButton } from '../../../../components/CameraButton';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { GpShell } from '../../../../components/GpShell';
import { PrmPartnerTabs } from '../../../../components/PrmTabs';
import { PaymentTerms } from '../../../../components/PrmClosing';
import { FileViewer } from '../../../../components/PrmFiles';
import { api, apiForm } from '../../../../lib/api';
import { shrinkPhoto } from '../../../../lib/files';
import { inr } from '../../../../lib/prm';
import { PartnerDealFull, rupeesInWords } from '../../../../lib/prm-gpl';
import { CO_KYC_FILE, CoInvestor, NOMINEE_KYC_FILE, errorText, fmtDay } from '../../../../lib/prm-closing';

/** Payment stages every investment commits to (they start the project). */
const ALWAYS = 2;
const STEPS = ['Amount', 'Investors', 'Review'];

/** A small picture of an uploaded photo, so the partner can see at a glance what they added. */
function KycThumb({ fileId, onOpen }: { fileId: string; onOpen: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<{ url: string; mimeType: string }>(`/prm/files/${fileId}/url`).then((r) => { if (live && r.mimeType.startsWith('image/')) setUrl(r.url); }).catch(() => undefined);
    return () => { live = false; };
  }, [fileId]);
  if (!url) return null;
  // eslint-disable-next-line @next/next/no-img-element
  return <button type="button" className="prm-kyc-thumb" onClick={onOpen} title="View the photo"><img src={url} alt="Uploaded photo" draggable={false} /></button>;
}

/** The eye button: opens what was uploaded in a view-only window. */
function EyeButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button type="button" className="btn btn-outline btn-sm prm-eye" onClick={onClick} aria-label={label} title={label}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" /><circle cx="12" cy="12" r="3" />
      </svg>
    </button>
  );
}
interface Person { id?: string; fullName: string; mobile: string; email: string; relation: string; sharePercent: string; panNumber: string; isAdult: boolean; consent: boolean;
  nomineeName: string; nomineeRelation: string; nomineeMobile: string }
const toPerson = (c: CoInvestor): Person => ({
  id: c.id, fullName: c.fullName, mobile: c.mobile ?? '', email: c.email ?? '', relation: c.relation ?? '', sharePercent: String(c.sharePercent), panNumber: c.panNumber ?? '', isAdult: c.isAdult, consent: c.consent,
  nomineeName: c.nominee?.fullName ?? '', nomineeRelation: c.nominee?.relation ?? '', nomineeMobile: c.nominee?.mobile ?? '',
});
const blank = (): Person => ({ fullName: '', mobile: '', email: '', relation: '', sharePercent: '', panNumber: '', isAdult: false, consent: false, nomineeName: '', nomineeRelation: '', nomineeMobile: '' });
/** KYC file kinds of one person: the investor's own, or their nominee's (kept on the investor's row). */
type KycSet = { files: Record<'PHOTO' | 'AADHAAR' | 'PAN', string>; key: (coId: string) => string; err: string };
const INVESTOR_KYC: KycSet = { files: CO_KYC_FILE as KycSet['files'], key: (x) => x, err: 'doc' };
const NOMINEE_KYC: KycSet = { files: NOMINEE_KYC_FILE as KycSet['files'], key: (x) => `n:${x}`, err: 'ndoc' };

/** The GPI form (PRM screen designs: Project · Amount · Co-investors · Review). Saved as a draft at every step. */
function GpiForm() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [d, setD] = useState<PartnerDealFull | null>(null);
  const [step, setStep] = useState(0);
  const [amount, setAmount] = useState('');
  const [ticked, setTicked] = useState<number[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [peopleDirty, setPeopleDirty] = useState(false);
  const [terms, setTerms] = useState(false);
  const [declare, setDeclare] = useState(false);
  const [err, setErr] = useState('');
  const [missing, setMissing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [last4, setLast4] = useState<Record<string, string>>({});
  /** An Aadhaar picked before its last 4 digits were typed: it uploads as soon as the 4 digits are in. */
  const [pendingAadhaar, setPendingAadhaar] = useState<Record<string, { personId: string; kind: string; file: File }>>({});
  const [viewing, setViewing] = useState<{ id: string; name: string; label: string } | null>(null);
  const [accepting, setAccepting] = useState<Record<number, boolean>>({});
  /** "Please fill in this detail" messages under each investor's empty fields, keyed "<row>.<field>". */
  const [pErr, setPErr] = useState<Record<string, string>>({});
  /** Messages for step 1: the amount and the payment stages. */
  const [aErr, setAErr] = useState<{ amount?: string; stages?: string }>({});

  const load = useCallback(async (reset: boolean) => {
    try {
      const r = await api<PartnerDealFull>(`/prm/deals/${id}`);
      if (!r.editable || r.dealType !== 'GPI') { router.replace(`/projects/deal/${id}`); return; }
      setD(r);
      if (reset) {
        setAmount(r.investment?.amount ? String(r.investment.amount) : '');
        setTicked(r.investment?.stages.filter((s) => s.committed || s.stageNo <= ALWAYS).map((s) => s.stageNo) ?? []);
        setPeople(r.investment?.coInvestors.length ? r.investment.coInvestors.map(toPerson) : [blank()]);
        setPeopleDirty(false);
      }
    } catch {
      setErr('This investment was not found.');
    }
  }, [id, router]);
  useEffect(() => { load(true); }, [load]);
  if (!d || !d.investment) return err ? <div className="banner banner-error" role="alert">{err}</div> : null;
  const inv = d.investment;
  const amt = Number(amount) || 0;
  const share = people.reduce((a, p) => a + (Number(p.sharePercent) || 0), 0);

  async function saveAmount() {
    setErr('');
    try {
      await api(`/prm/gpi/${id}`, { method: 'PATCH', body: { amount: amount || null, committedStages: ticked } });
      await load(false);
      return true;
    } catch (e) {
      setErr(errorText(e));
      return false;
    }
  }
  async function savePeople() {
    setErr('');
    try {
      const r = await api<{ ids: string[] }>(`/prm/gpi/${id}/co-investors`, { method: 'PUT', body: { items: people.map((p) => ({ ...p, sharePercent: Number(p.sharePercent) })) } });
      setPeople(people.map((p, i) => ({ ...p, id: r.ids[i] })));
      setPeopleDirty(false);
      await load(false);
      return true;
    } catch (e) {
      setErr(errorText(e));
      return false;
    }
  }
  const uploadAadhaar = (personId: string, kind: string, file: File, digits: string) => upload(personId, kind, file, personId, digits);
  async function upload(personId: string, kind: string, file: File, last4Key = personId, digits?: string) {
    setErr('');
    try {
      const fd = new FormData();
      fd.append('kind', kind);
      fd.append('coInvestorId', personId);
      if (kind.endsWith('_AADHAAR')) fd.append('aadhaarLast4', digits ?? last4[last4Key] ?? '');
      fd.append('file', kind.endsWith('_PHOTO') || (file.type.startsWith('image/') && file.size > 4_000_000) ? await shrinkPhoto(file) : file);
      await apiForm(`/prm/gpi/${id}/files`, fd);
      await load(false);
    } catch (e) {
      setErr(errorText(e, 'Upload failed.'));
    }
  }
  async function submit() {
    setBusy(true);
    setErr('');
    setMissing([]);
    try {
      const r = await api<{ dealCode: string }>(`/prm/gpi/${id}/submit`, { method: 'POST', body: { acceptTerms: terms, declareTrue: declare } });
      router.push(`/projects/deal/${id}?sent=${r.dealCode}`);
    } catch (e) {
      const f = (e as { details?: { fields?: Record<string, string> } }).details?.fields;
      if (f) setMissing(Object.values(f));
      setErr(errorText(e, 'Could not send.'));
    } finally {
      setBusy(false);
    }
  }
  async function discard() {
    if (!d?.canDelete) return;
    await api(`/prm/gpi/${id}`, { method: 'DELETE' }).catch(() => undefined);
    router.push('/projects/mine');
  }
  /** Every investor detail is required. withDocs: also the photo, Aadhaar, PAN card and the acceptance (before review). */
  function checkPeople(withDocs: boolean): boolean {
    const out: Record<string, string> = {};
    const fill = 'Please fill in this detail';
    people.forEach((p, i) => {
      if (!p.fullName.trim()) out[`${i}.fullName`] = fill;
      if (!(Number(p.sharePercent) > 0)) out[`${i}.sharePercent`] = fill;
      if (p.mobile.length !== 10) out[`${i}.mobile`] = p.mobile ? 'Enter all 10 digits' : fill;
      if (!p.email.trim()) out[`${i}.email`] = fill;
      else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email.trim())) out[`${i}.email`] = 'Enter a valid email address';
      if (!p.panNumber.trim()) out[`${i}.panNumber`] = fill;
      else if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(p.panNumber.trim())) out[`${i}.panNumber`] = 'Enter a valid PAN, like ABCDE1234F';
      if (!p.isAdult) out[`${i}.isAdult`] = 'Please tick to confirm';
      if (!p.consent) out[`${i}.consent`] = 'Please tick to confirm';
      if (!p.nomineeName.trim()) out[`${i}.nomineeName`] = fill;
      if (!p.nomineeRelation.trim()) out[`${i}.nomineeRelation`] = fill;
      if (p.nomineeMobile.length !== 10) out[`${i}.nomineeMobile`] = p.nomineeMobile ? 'Enter all 10 digits' : fill;
      if (withDocs) {
        const s = saved.find((x) => x.id === p.id);
        for (const k of ['PHOTO', 'AADHAAR', 'PAN'] as const) if (!s?.files.some((f) => f.kind === CO_KYC_FILE[k])) out[`${i}.doc.${k}`] = 'Please add this file';
        for (const k of ['PHOTO', 'AADHAAR', 'PAN'] as const) if (!s?.files.some((f) => f.kind === NOMINEE_KYC_FILE[k])) out[`${i}.ndoc.${k}`] = 'Please add this file';
        if (!s?.acceptedAt) out[`${i}.accepted`] = "Please get the investor's acceptance (send the code and enter it)";
      }
    });
    if (people.length && Math.abs(share - 100) > 0.01) out.share = `Shares must total exactly 100% (now ${share}%)`;
    setPErr(out);
    if (Object.keys(out).length) {
      setErr('Please fill in the details marked below.');
      setTimeout(() => document.querySelector('.is-invalid, .prm-actions .error')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
      return false;
    }
    return true;
  }
  const go = async (to: number) => {
    if (step === 0 && to > step) {
      // The amount is required, and at least one payment stage.
      const miss = { ...(!(Number(amount) > 0) ? { amount: 'Please fill in this detail' } : {}), ...(!ticked.length ? { stages: 'Please tick at least one payment stage' } : {}) };
      setAErr(miss);
      if (Object.keys(miss).length) {
        setErr('Please fill in the details marked below.');
        setTimeout(() => document.querySelector('.is-invalid, .form .error')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
        return;
      }
    }
    if (step === 0 && !(await saveAmount())) return;
    if (step === 1 && to > step) {
      if (!checkPeople(false)) return;
      if (peopleDirty && !(await savePeople())) return;
      if (!checkPeople(true)) return;
    } else if (step === 1 && peopleDirty && !(await savePeople())) return;
    setErr('');
    setStep(to);
  };
  const saved = inv.coInvestors;
  const set = (i: number, k: keyof Person, v: string | boolean) => {
    setPeople(people.map((p, j) => (j === i ? { ...p, [k]: v } : p)));
    setPeopleDirty(true);
    setPErr((e) => { const { [`${i}.${k}`]: _gone, ...rest } = e; return rest; });
  };
  /** One person's photo, Aadhaar and PAN card (the investor's own, or their nominee's). */
  const kycList = (i: number, s: CoInvestor, set_: KycSet) => (
    <ul className="kyc">
      {(['PHOTO', 'AADHAAR', 'PAN'] as const).map((k) => {
        const f = s.files.find((x) => x.kind === set_.files[k]);
        const rej = set_ === INVESTOR_KYC && s.kyc[k].status === 'REJECTED';
        return (
          <li key={k}>
            {(() => {
              const what = `${set_ === NOMINEE_KYC ? "Nominee's " : ''}${k === 'PHOTO' ? 'photo' : k === 'PAN' ? 'PAN card' : 'Aadhaar'}`;
              const view = f && f.canOpen ? () => setViewing({ id: f.id, name: f.name, label: what }) : null;
              const key4 = set_.key(s.id);
              const waiting = k === 'AADHAAR' ? pendingAadhaar[key4] : undefined;
              return (
                <div className="name prm-kyc-name">
                  {k === 'PHOTO' && f && view && <KycThumb key={f.id} fileId={f.id} onOpen={view} />}
                  <div>
                    <b>{k === 'PHOTO' ? 'Photo' : k === 'PAN' ? 'PAN card' : 'Aadhaar'}<span className="req" aria-hidden="true"> *</span></b>
                    <span className="file">{waiting ? `${waiting.file.name} · enter the last 4 digits to finish` : f ? <>✓ {f.name}</> : 'Not added'}</span>
                    {rej && <span className="error">{s.kyc[k].note}</span>}{!f && !waiting && pe(i, `${set_.err}.${k}`)}
                  </div>
                </div>
              );
            })()}
            <div className="actions">
              {(() => {
                const key4 = set_.key(s.id);
                const what = `${set_ === NOMINEE_KYC ? "Nominee's " : ''}${k === 'PHOTO' ? 'photo' : k === 'PAN' ? 'PAN card' : 'Aadhaar'}`;
                // Camera and Gallery only (no Files button, the user asked 20 Dec 2026). Aadhaar: they open at once; the file waits for the last 4 digits if they are not typed yet.
                const pick = (list: FileList | null) => {
                  const file = list?.[0];
                  if (!file) return;
                  if (k === 'AADHAAR' && !/^\d{4}$/.test(last4[key4] ?? '')) {
                    setPendingAadhaar({ ...pendingAadhaar, [key4]: { personId: s.id, kind: set_.files[k], file } });
                    return;
                  }
                  upload(s.id, set_.files[k], file, key4);
                };
                const type4 = (v: string) => {
                  const digits = v.replace(/[^0-9]/g, '');
                  setLast4({ ...last4, [key4]: digits });
                  const waiting = pendingAadhaar[key4];
                  if (waiting && digits.length === 4) {
                    const { [key4]: _done, ...rest } = pendingAadhaar;
                    setPendingAadhaar(rest);
                    uploadAadhaar(waiting.personId, waiting.kind, waiting.file, digits);
                  }
                };
                return <>
                  {k === 'AADHAAR' && <input className={`input prm-last4${pendingAadhaar[key4] ? ' is-invalid' : ''}`} aria-label={set_ === NOMINEE_KYC ? "Last 4 digits of the nominee's Aadhaar" : "Last 4 digits of Aadhaar"} placeholder="Last 4" maxLength={4} inputMode="numeric" value={last4[key4] ?? ''} onChange={(e) => type4(e.target.value)} />}
                  {f && f.canOpen && <EyeButton label={`View the ${what.toLowerCase()}`} onClick={() => setViewing({ id: f.id, name: f.name, label: what })} />}
                  <CameraButton label="Camera" facing={k === 'PHOTO' ? 'user' : 'environment'} fileName={`${set_.err === 'ndoc' ? 'nominee-' : ''}${k.toLowerCase()}.jpg`} onFiles={pick} />
                  <label className="btn btn-outline btn-sm">Gallery<input hidden type="file" accept="image/jpeg,image/png" onChange={(e) => { pick(e.target.files); e.target.value = ''; }} /></label>
                </>;
              })()}
            </div>
          </li>
        );
      })}
    </ul>
  );
  const pe = (i: number, k: string) => pErr[`${i}.${k}`] && <span className="error" role="alert">{pErr[`${i}.${k}`]}</span>;
  const bad = (i: number, k: string) => (pErr[`${i}.${k}`] ? ' is-invalid' : '');

  return (
    <>
      <PrmPartnerTabs />
      <div className="prm-head">
        <div><span className="eyebrow">Investment {d.dealCode ?? '(draft)'}</span><h1 className="h1">{inv.project.name}</h1>
          <span className="help">{inv.project.location} · {inv.project.tenureMonths} months · <PaymentTerms text={inv.project.paymentTerms} /></span></div>
        {d.canDelete && <button className="btn btn-ghost btn-sm" onClick={discard}>Delete draft</button>}
      </div>
      <ol className="stepper">{STEPS.map((s, i) => <li key={s} className={i === step ? 'on' : i < step ? 'done' : ''}>{i + 1}. {s}</li>)}</ol>
      {d.changeRequest && <div className="banner banner-info" role="status"><b>SGK asked for changes:</b> {d.changeRequest.comment}</div>}
      {err && <div className="banner banner-error" role="alert">{err}</div>}

      {step === 0 && (
        <section className="panel form">
          <label className="field"><span className="label">How much will you invest? (₹)<span className="req" aria-hidden="true"> *</span></span>
            <input className={`input${aErr.amount ? ' is-invalid' : ''}`} aria-required inputMode="numeric" value={amount}
              onChange={(e) => { setAmount(e.target.value.replace(/[^0-9]/g, '')); setAErr((x) => ({ ...x, amount: undefined })); }} />
            {aErr.amount && <span className="error" role="alert">{aErr.amount}</span>}
            {amt > 0 && <span className="help">{inr(amt)} · {rupeesInWords(amt)}</span>}
          </label>
          <h2 className="section-title">Payment stages<span className="req" aria-hidden="true"> *</span></h2>
          <p className="help">Stages 1 and 2 are always included, because they start the project. Tick more if you want to commit to them now. The other stages are also due once SGK approves the investment, and investors are reminded before each one. Each stage has a due date and an end date set by SGK.</p>
          <ul className="prm-stage-ticks">
            {inv.stages.map((s) => (
              <li key={s.stageNo}>
                <label className="check"><input type="checkbox" checked={ticked.includes(s.stageNo)} disabled={s.stageNo <= ALWAYS} onChange={(e) => { setTicked(e.target.checked ? [...ticked, s.stageNo] : ticked.filter((n) => n !== s.stageNo)); setAErr((x) => ({ ...x, stages: undefined })); }} />
                  <span><b>Stage {s.stageNo} · {s.percent}%</b> {amt > 0 && <>· {inr((amt * s.percent) / 100)}</>}</span></label>
                <span className="help">Due {fmtDay(s.dueDate)} · end date {fmtDay(s.endDate)}</span>
              </li>
            ))}
          </ul>
          {aErr.stages && <span className="error" role="alert">{aErr.stages}</span>}
          {ticked.length > 0 && (() => {
            // What the partner pays for the stages ticked now, stage by stage, and what is left for later.
            const chosen = inv.stages.filter((x) => ticked.includes(x.stageNo)).sort((x, y) => x.stageNo - y.stageNo);
            const later = inv.stages.filter((x) => !ticked.includes(x.stageNo));
            const part = (pc: number) => Math.round((amt * pc) / 100);
            const nowPct = chosen.reduce((t, x) => t + x.percent, 0);
            const nowAmt = chosen.reduce((t, x) => t + part(x.percent), 0);
            return (
              <div className="prm-paying" role="status" aria-live="polite">
                <b>You are paying now</b>
                {amt > 0 ? (
                  <>
                    <table className="prm-paying-table">
                      <tbody>
                        {chosen.map((x) => (
                          <tr key={x.stageNo}><td>Stage {x.stageNo} · {x.percent}%<span className="help"> · pay by {fmtDay(x.endDate)}</span></td><td className="num">{inr(part(x.percent))}</td></tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr><td>Total now · {nowPct}% of your investment</td><td className="num">{inr(nowAmt)}</td></tr>
                      </tfoot>
                    </table>
                    {later.length > 0 && <span className="help">Later: {inr(amt - nowAmt)} for Stage {later.map((x) => x.stageNo).join(', ')} ({100 - nowPct}%).</span>}
                  </>
                ) : <span className="help">Enter the amount above to see what you pay for each stage.</span>}
              </div>
            );
          })()}
          {ticked.length > 0 && ticked.length < 4 && (() => {
            const next = inv.stages.find((s) => !ticked.includes(s.stageNo));
            return next ? <p className="body-sm">Next payment after your ticked stages: <b>Stage {next.stageNo}</b>, due {fmtDay(next.dueDate)} — pay by {fmtDay(next.endDate)}.</p> : null;
          })()}
          <h2 className="section-title">Returns</h2>
          <ul className="checks">{inv.returns.map((r) => <li key={r.id}><span>Year {r.yearNo} · {fmtDay(r.dueDate)}</span><small>{r.kind === 'PERCENT' ? `${r.value}% of your investment${amt ? ` = ${inr((amt * r.value) / 100)}` : ''}` : inr(r.value)}{r.note ? ` · ${r.note}` : ''}</small></li>)}</ul>
          {inv.commission && <p className="help">Your commission: {inv.commission.ratePercent}% of the investment, before TDS.</p>}
        </section>
      )}

      {step === 1 && (
        <section className="panel form">
          <p className="help">Add everyone investing, including yourself if you invest. Shares must total exactly 100%. Each person needs a photo, Aadhaar and PAN, and a nominee with their own photo, Aadhaar and PAN. Fields marked <span className="req">*</span> are required.</p>
          {people.map((p, i) => {
            const s = saved.find((x) => x.id === p.id);
            return (
              <fieldset key={i} className="prm-actions">
                <legend><b>Investor {i + 1}</b></legend>
                <div className="prm-two">
                  <label className="field"><span className="label">Full name<span className="req" aria-hidden="true"> *</span></span><input className={`input${bad(i, 'fullName')}`} aria-required maxLength={120} value={p.fullName} onChange={(e) => set(i, 'fullName', e.target.value)} />{pe(i, 'fullName')}</label>
                  <label className="field"><span className="label">Share %<span className="req" aria-hidden="true"> *</span></span><input className={`input${bad(i, 'sharePercent')}`} aria-required inputMode="decimal" value={p.sharePercent} onChange={(e) => set(i, 'sharePercent', e.target.value.replace(/[^0-9.]/g, ''))} />
                    {amt > 0 && Number(p.sharePercent) > 0 && <span className="help">{inr((amt * Number(p.sharePercent)) / 100)}</span>}{pe(i, 'sharePercent')}</label>
                  <label className="field"><span className="label">Mobile<span className="req" aria-hidden="true"> *</span></span><div className="input-group"><span className="addon">+91</span><input className={`input${bad(i, 'mobile')}`} aria-required inputMode="numeric" maxLength={10} placeholder="10-digit mobile" value={p.mobile} onChange={(e) => set(i, 'mobile', e.target.value.replace(/[^0-9]/g, '').slice(0, 10))} /></div>{pe(i, 'mobile')}</label>
                  <label className="field"><span className="label">Email (linked to their mobile)<span className="req" aria-hidden="true"> *</span></span><input className={`input${bad(i, 'email')}`} aria-required type="email" inputMode="email" maxLength={254} value={p.email} onChange={(e) => set(i, 'email', e.target.value)} placeholder="name@gmail.com" />{pe(i, 'email')}</label>
                  <label className="field"><span className="label">PAN<span className="req" aria-hidden="true"> *</span></span><input className={`input${bad(i, 'panNumber')}`} aria-required maxLength={10} placeholder="ABCDE1234F" value={p.panNumber} onChange={(e) => set(i, 'panNumber', e.target.value.toUpperCase())} />{pe(i, 'panNumber')}</label>
                </div>
                <label className="check"><input type="checkbox" checked={p.isAdult} onChange={(e) => set(i, 'isAdult', e.target.checked)} /> This person is 18 or older<span className="req" aria-hidden="true"> *</span></label>
                {pe(i, 'isAdult')}
                <label className="check"><input type="checkbox" checked={p.consent} onChange={(e) => set(i, 'consent', e.target.checked)} /> This person agreed to invest and to share their KYC with SGK<span className="req" aria-hidden="true"> *</span></label>
                {pe(i, 'consent')}
                <label className="check"><input type="checkbox" checked={!!s?.acceptedAt || !!accepting[i]} disabled={!!s?.acceptedAt}
                  onChange={(e) => setAccepting({ ...accepting, [i]: e.target.checked })} /> Investor&apos;s acceptance (code by email)<span className="req" aria-hidden="true"> *</span></label>
                {pe(i, 'accepted')}
                {(s?.acceptedAt || accepting[i]) && (peopleDirty && !s?.acceptedAt
                  ? <span className="help">Save the investors first.</span>
                  : <InvestorAccept dealId={id} co={{ id: s?.id, email: p.email, acceptedAt: s?.acceptedAt, savedEmail: s?.email }} onDone={() => load(false)} />)}
                {s ? kycList(i, s, INVESTOR_KYC) : <p className="help">Save the investors to add their documents.</p>}
                <h3 className="prm-nominee-title">Nominee<span className="req" aria-hidden="true"> *</span></h3>
                <p className="help">The person who receives this investor&apos;s share if something happens to them.</p>
                <div className="prm-two">
                  <label className="field"><span className="label">Nominee&apos;s full name<span className="req" aria-hidden="true"> *</span></span><input className={`input${bad(i, 'nomineeName')}`} aria-required maxLength={120} value={p.nomineeName} onChange={(e) => set(i, 'nomineeName', e.target.value)} />{pe(i, 'nomineeName')}</label>
                  <label className="field"><span className="label">Relation to the investor<span className="req" aria-hidden="true"> *</span></span><input className={`input${bad(i, 'nomineeRelation')}`} aria-required maxLength={60} placeholder="e.g. Wife, Son, Mother" value={p.nomineeRelation} onChange={(e) => set(i, 'nomineeRelation', e.target.value)} />{pe(i, 'nomineeRelation')}</label>
                  <label className="field"><span className="label">Nominee&apos;s mobile<span className="req" aria-hidden="true"> *</span></span><div className="input-group"><span className="addon">+91</span><input className={`input${bad(i, 'nomineeMobile')}`} aria-required inputMode="numeric" maxLength={10} placeholder="10-digit mobile" value={p.nomineeMobile} onChange={(e) => set(i, 'nomineeMobile', e.target.value.replace(/[^0-9]/g, '').slice(0, 10))} /></div>{pe(i, 'nomineeMobile')}</label>
                </div>
                {s ? kycList(i, s, NOMINEE_KYC) : <p className="help">Save the investors to add the nominee&apos;s documents.</p>}
                {people.length > 1 && <button className="link" onClick={() => { setPeople(people.filter((_, j) => j !== i)); setPeopleDirty(true); }}>Remove this investor</button>}
              </fieldset>
            );
          })}
          <span className={Math.abs(share - 100) < 0.01 ? 'help' : 'error'}>Shares total {share}%{pErr.share ? ' — must be exactly 100%' : ''}</span>
          <div className="row-actions">
            <button className="btn btn-ghost btn-sm" disabled={people.length >= 10} onClick={() => { setPeople([...people, blank()]); setPeopleDirty(true); }}>Add co-investor</button>
            <button className="btn btn-outline btn-sm" disabled={!peopleDirty} onClick={() => { if (checkPeople(false)) void savePeople(); }}>Save investors</button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section className="panel form">
          <dl className="kvs">
            <div><dt>Amount</dt><dd><b>{inv.amount ? inr(inv.amount) : '—'}</b></dd></div>
            <div><dt>Stages committed now</dt><dd>{inv.stages.filter((s) => s.committed).map((s) => `Stage ${s.stageNo}`).join(', ') || '—'}</dd></div>
            <div><dt>Investors</dt><dd>{saved.map((p) => `${p.fullName} (${p.sharePercent}%)${p.acceptedAt ? ' ✓ accepted' : ' · not accepted yet'}`).join(', ') || '—'}</dd></div>
            <div><dt>Nominees</dt><dd>{saved.map((p) => `${p.fullName}: ${p.nominee?.fullName ? `${p.nominee.fullName} (${p.nominee.relation ?? '—'})` : 'not added'}`).join(', ') || '—'}</dd></div>
            <div><dt>Commission</dt><dd>{inv.commission ? `${inv.commission.ratePercent}% · ${inr(inv.commission.amount)}` : '—'}</dd></div>
          </dl>
          <label className="check"><input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} /> I have read and accept the <PaymentTerms text={inv.project.paymentTerms} /></label>
          <label className="check"><input type="checkbox" checked={declare} onChange={(e) => setDeclare(e.target.checked)} /> The details and documents are true; every investor agreed</label>
          {missing.length > 0 && <ul className="error">{missing.map((m) => <li key={m}>{m}</li>)}</ul>}
          <button className="btn btn-primary" disabled={busy || !terms || !declare} onClick={submit}>{busy ? 'Sending…' : d.status === 'CHANGES_REQUESTED' ? 'Resubmit to SGK' : 'Send to SGK'}</button>
        </section>
      )}

      <div className="prm-wizard-nav">
        {step > 0 ? <button className="btn btn-ghost" onClick={() => go(step - 1)}><BackIcon />Back</button> : <Link className="btn btn-ghost" href="/projects/mine">Save and exit</Link>}
        {step < 2 && <button className="btn btn-primary" onClick={() => go(step + 1)}>Save and continue</button>}
      </div>
      {viewing && <FileViewer file={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

export default function Page() {
  return <GpShell>{() => <GpiForm />}</GpShell>;
}
