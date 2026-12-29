'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { GpShell } from '../../../components/GpShell';
import { PageLoading } from '../../../components/PageLoading';
import { PrmPartnerTabs } from '../../../components/PrmTabs';
import { ApiCallError, api } from '../../../lib/api';
import { NOMINEE_RELATIONS } from '../../../lib/partner-agreement';
import { inr } from '../../../lib/prm';
import { InvReturn, InvStage, RETURN_TONE, STAGE_TONE, errorText, fmtDay } from '../../../lib/prm-closing';

interface Bank { holderName: string; accountMasked: string; ifsc: string; bankName: string | null; updatedAt: string | null }
interface Commission { dealId: string; dealCode: string; title: string; dealType: string; lineId: string; stageNo: number | null; fromDealCode: string | null; receivedOn: string | null; base: number; ratePercent: number; gross: number; tds: number; net: number; status: 'DUE' | 'PAID'; paidOn: string | null; utr: string | null; accountLast4: string | null }
interface Inv { dealId: string; dealCode: string; title: string; status: string; amount: number | null; stages: InvStage[]; returns: InvReturn[]; coInvestors: Array<{ fullName: string; sharePercent: number }> }
interface Data { commissions: Commission[]; bank: Bank | null; investments: Inv[] }
interface Nominee { fullName: string; relation: string; mobile: string | null; holderName: string | null; accountMasked: string | null; ifsc: string | null; bankName: string | null; consentAt: string; locked: boolean }
const NO_NOM = { fullName: '', relation: '', mobile: '', holderName: '', accountNumber: '', ifsc: '', bankName: '', consent: false };

/** Payments: investment stages and returns, commission per project, and the bank account for commission. */
function Payments() {
  const [d, setD] = useState<Data | null>(null);
  const [edit, setEdit] = useState(false);
  const [form, setForm] = useState({ holderName: '', accountNumber: '', ifsc: '', bankName: '' });
  const [msg, setMsg] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  const [nominee, setNominee] = useState<Nominee | null>(null);
  const [nomEdit, setNomEdit] = useState(false);
  const [nom, setNom] = useState(NO_NOM);
  // Errors show inside the section they belong to, next to the field, not at the top of the page.
  const [bankErr, setBankErr] = useState<{ text: string; fields: Record<string, string> } | null>(null);
  const [nomErr, setNomErr] = useState<{ text: string; fields: Record<string, string> } | null>(null);
  const asErr = (e: unknown) => ({ text: errorText(e), fields: e instanceof ApiCallError && e.details?.fields ? (e.details.fields as Record<string, string>) : {} });
  const load = useCallback(() => {
    api<Data>('/prm/payments').then(setD).catch(() => setMsg({ tone: 'error', text: 'Could not load payments.' }));
    // No nominee yet comes back as an empty reply (read as {}): treat anything without a name as "none".
    api<Nominee | null>('/prm/me/nominee').then((n) => setNominee(n && n.fullName ? n : null)).catch(() => setNominee(null));
  }, []);
  useEffect(() => { load(); }, [load]);
  if (!d) return msg ? <div className="banner banner-error">{msg.text}</div> : <PageLoading />;

  async function saveBank() {
    try {
      await api('/prm/me/bank', { method: 'PUT', body: form });
      setEdit(false);
      setForm({ holderName: '', accountNumber: '', ifsc: '', bankName: '' });
      setBankErr(null);
      setMsg({ tone: 'info', text: 'Bank details saved.' });
      load();
    } catch (e) {
      setBankErr(asErr(e));
    }
  }
  async function saveNominee() {
    try {
      setNominee(await api<Nominee>('/prm/me/nominee', { method: 'PUT', body: nom }));
      setNomEdit(false);
      setNom(NO_NOM);
      setNomErr(null);
      setMsg({ tone: 'info', text: 'Nominee saved.' });
    } catch (e) {
      setNomErr(asErr(e));
    }
  }
  const fe = (er: typeof bankErr, k: string) => er?.fields[k] && <span className="error" role="alert">{er.fields[k]}</span>;
  const stages = d.investments.flatMap((x) => x.stages);
  const settled = stages.filter((s) => s.state === 'PAID').reduce((a, s) => a + (s.paidAmount ?? s.amount), 0);
  const dueNow = stages.filter((s) => s.state === 'DUE' || s.state === 'OVERDUE').reduce((a, s) => a + s.amount, 0);
  const upcoming = stages.filter((s) => s.state === 'UPCOMING').reduce((a, s) => a + s.amount, 0);
  const due = d.commissions.filter((c) => c.status === 'DUE').reduce((a, c) => a + c.net, 0);
  const paid = d.commissions.filter((c) => c.status === 'PAID').reduce((a, c) => a + c.net, 0);

  return (
    <>
      <PrmPartnerTabs />
      <h1 className="h1">Payments</h1>
      {msg && <div className={`banner banner-${msg.tone}`} role={msg.tone === 'error' ? 'alert' : 'status'}>{msg.text}</div>}

      <section className="panel">
        <h2 className="section-title">Investments</h2>
        {d.investments.length > 0 && (
          <div className="kpis">
            <div className="kpi"><span>Settled</span><b>{inr(settled)}</b></div>
            <div className="kpi"><span>Due</span><b>{inr(dueNow)}</b></div>
            <div className="kpi"><span>Upcoming</span><b>{inr(upcoming)}</b></div>
          </div>
        )}
        {d.investments.length === 0 && <p className="help">When you invest in an SGK project, its payment stages, due dates and return schedule show here.</p>}
        {d.investments.map((x) => {
          const next = x.stages.find((s) => s.state === 'OVERDUE' || s.state === 'DUE' || s.state === 'UPCOMING');
          return (
            <div key={x.dealId} className="prm-inv">
              <div className="prm-card-top"><Link className="link" href={`/projects/deal/${x.dealId}`}><b>{x.title}</b></Link><span className="idchip">{x.dealCode}</span></div>
              <span className="help">Invested {x.amount ? inr(x.amount) : '—'}{x.coInvestors.length > 1 ? ` · ${x.coInvestors.map((p) => `${p.fullName} ${p.sharePercent}%`).join(', ')}` : ''}</span>
              {next && <p className="body-sm">Next: Stage {next.stageNo} · {inr(next.amount)} · due {fmtDay(next.dueDate)}, pay by {fmtDay(next.endDate)} {next.state === 'OVERDUE' && <span className="badge badge-bad">Overdue</span>}</p>}
              <div className="chips">{x.stages.map((s) => { const [t, w] = STAGE_TONE[s.state]; return <span key={s.stageNo} className={`badge ${t}`} title={s.payment?.note ?? undefined}>Stage {s.stageNo}: {w}</span>; })}</div>
              {x.stages.filter((s) => s.state === 'HOLD' || s.state === 'FAILED').map((s) => <p key={s.stageNo} className="help">Stage {s.stageNo} {s.state === 'HOLD' ? 'on hold' : 'failed'}: {s.payment?.note}</p>)}
              {x.returns.length > 0 && (
                <ul className="checks">{x.returns.map((r) => { const [t, w] = RETURN_TONE[r.state]; return <li key={r.id}><span>Year {r.yearNo} · {fmtDay(r.dueDate)} · {inr(r.amount)} <span className={`badge ${t}`}>{w}</span></span></li>; })}</ul>
              )}
            </div>
          );
        })}
      </section>

      <section className="panel">
        <h2 className="section-title">Commission</h2>
        <div className="kpis"><div className="kpi"><span>Due</span><b>{inr(due)}</b></div><div className="kpi"><span>Settled (net)</span><b>{inr(paid)}</b></div></div>
        {d.commissions.length === 0 ? <p className="help">Commission shows here as SGK receives each investor phase payment on your projects: gross, TDS and the net amount paid to your bank account.</p> : (
          <div className="table-wrap">
            <table className="list">
              <thead><tr><th>Project</th><th>Phase</th><th>On</th><th>Rate</th><th>Gross</th><th>TDS</th><th>Net</th><th>Status</th></tr></thead>
              <tbody>{d.commissions.map((c) => (
                <tr key={c.lineId}><td><Link className="link" href={`/projects/deal/${c.dealId}`}>{c.dealCode}</Link> {c.title}</td>
                  <td>{c.stageNo ? `Phase ${c.stageNo}${c.fromDealCode ? ` · ${c.fromDealCode}` : ''}` : 'Whole deal'}{c.receivedOn && <span className="help"> · received {fmtDay(c.receivedOn)}</span>}</td><td>{inr(c.base)}</td><td>{c.ratePercent}%</td><td>{inr(c.gross)}</td><td>{inr(c.tds)}</td><td><b>{inr(c.net)}</b></td>
                  <td>{c.status === 'PAID' ? <span className="badge badge-ok" title={`UTR ${c.utr}`}>Paid {fmtDay(c.paidOn)}</span> : <span className="badge badge-pending">Due</span>}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel form">
        <h2 className="section-title">Bank account for commission</h2>
        {d.bank && !edit && <p className="body-sm">{d.bank.holderName} · A/c {d.bank.accountMasked} · {d.bank.ifsc}{d.bank.bankName ? ` · ${d.bank.bankName}` : ''}</p>}
        {!d.bank && !edit && <p className="help">Add your bank account so SGK can pay your commission.</p>}
        {!edit ? <button className="btn btn-outline btn-sm" onClick={() => setEdit(true)}>{d.bank ? 'Change bank account' : 'Add bank account'}</button> : (
          <>
            <div className="prm-two">
              <label className="field"><span className="label">Account holder name</span><input className="input" maxLength={120} value={form.holderName} onChange={(e) => setForm({ ...form, holderName: e.target.value })} />{fe(bankErr, 'holderName')}</label>
              <label className="field"><span className="label">Account number</span><input className="input" inputMode="numeric" maxLength={18} value={form.accountNumber} onChange={(e) => setForm({ ...form, accountNumber: e.target.value.replace(/[^0-9]/g, '') })} />{fe(bankErr, 'accountNumber')}</label>
              <label className="field"><span className="label">IFSC</span><input className="input" maxLength={11} value={form.ifsc} onChange={(e) => setForm({ ...form, ifsc: e.target.value.toUpperCase() })} />{fe(bankErr, 'ifsc')}</label>
              <label className="field"><span className="label">Bank name (optional)</span><input className="input" maxLength={120} value={form.bankName} onChange={(e) => setForm({ ...form, bankName: e.target.value })} /></label>
            </div>
            <p className="help">The full number is seen only by SGK staff who pay commission. A change is recorded.</p>
            {bankErr && !Object.keys(bankErr.fields).length && <p className="error" role="alert">{bankErr.text}</p>}
            <div className="row-actions"><button className="btn btn-primary btn-sm" onClick={saveBank}>Save</button><button className="btn btn-ghost btn-sm" onClick={() => { setEdit(false); setBankErr(null); }}>Cancel</button></div>
          </>
        )}
      </section>

      <section className="panel form">
        <h2 className="section-title">Nominee</h2>
        <p className="help">The person who receives your commission only if you pass away. SGK uses it only after recording the death with the certificate; until then everything is paid to you.</p>
        {nominee && !nomEdit && (
          <p className="body-sm">{nominee.fullName} ({nominee.relation}){nominee.mobile ? ` · ${nominee.mobile}` : ''}{nominee.accountMasked ? ` · A/c ${nominee.accountMasked} · ${nominee.ifsc}` : ' · no bank account given'}
            {nominee.consentAt && <span className="help"> · named {fmtDay(nominee.consentAt.slice(0, 10))}</span>}</p>
        )}
        {!nominee && !nomEdit && <p className="help">You have not named a nominee.</p>}
        {!nomEdit ? (!nominee?.locked && <button className="btn btn-outline btn-sm" onClick={() => { setNomEdit(true); setNom({ ...NO_NOM, fullName: nominee?.fullName ?? '', relation: nominee?.relation ?? '', mobile: nominee?.mobile ?? '' }); }}>{nominee ? 'Change nominee' : 'Add a nominee'}</button>) : (
          <>
            <div className="prm-two">
              <label className="field"><span className="label">Nominee name</span><input className="input" maxLength={120} value={nom.fullName} onChange={(e) => setNom({ ...nom, fullName: e.target.value })} />{fe(nomErr, 'fullName')}</label>
              <label className="field"><span className="label">Relation to you</span>
                <select className="input" value={nom.relation} onChange={(e) => setNom({ ...nom, relation: e.target.value })}>
                  <option value="">Choose</option>
                  {[...NOMINEE_RELATIONS, ...(nom.relation && !NOMINEE_RELATIONS.includes(nom.relation) ? [nom.relation] : [])].map((r) => <option key={r} value={r}>{r}</option>)}
                </select>{fe(nomErr, 'relation')}</label>
              <label className="field"><span className="label">Mobile (optional)</span><input className="input" inputMode="numeric" maxLength={10} value={nom.mobile} onChange={(e) => setNom({ ...nom, mobile: e.target.value.replace(/[^0-9]/g, '') })} />{fe(nomErr, 'mobile')}</label>
            </div>
            <span className="label">Nominee&apos;s bank account (optional; all three or none)</span>
            <div className="prm-two">
              <label className="field"><span className="label">Account holder name</span><input className="input" maxLength={120} value={nom.holderName} onChange={(e) => setNom({ ...nom, holderName: e.target.value })} />{fe(nomErr, 'holderName')}</label>
              <label className="field"><span className="label">Account number</span><input className="input" inputMode="numeric" maxLength={18} value={nom.accountNumber} onChange={(e) => setNom({ ...nom, accountNumber: e.target.value.replace(/[^0-9]/g, '') })} />{fe(nomErr, 'accountNumber')}</label>
              <label className="field"><span className="label">IFSC</span><input className="input" maxLength={11} value={nom.ifsc} onChange={(e) => setNom({ ...nom, ifsc: e.target.value.toUpperCase() })} />{fe(nomErr, 'ifsc')}</label>
              <label className="field"><span className="label">Bank name (optional)</span><input className="input" maxLength={120} value={nom.bankName} onChange={(e) => setNom({ ...nom, bankName: e.target.value })} /></label>
            </div>
            <label className="check"><input type="checkbox" checked={nom.consent} onChange={(e) => setNom({ ...nom, consent: e.target.checked })} /> I am naming this nominee myself, of my own free will.</label>
            {fe(nomErr, 'consent')}
            {nomErr && <p className="error" role="alert">{Object.keys(nomErr.fields).length ? 'Please correct the marked details.' : nomErr.text}</p>}
            <div className="row-actions"><button className="btn btn-primary btn-sm" onClick={saveNominee}>Save nominee</button><button className="btn btn-ghost btn-sm" onClick={() => setNomEdit(false)}>Cancel</button></div>
          </>
        )}
      </section>
    </>
  );
}

export default function Page() {
  return <GpShell>{() => <Payments />}</GpShell>;
}
