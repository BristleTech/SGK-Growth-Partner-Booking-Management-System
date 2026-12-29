'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AdminShell } from '../../../../components/AdminShell';
import { Field, IrmTabs, errFields, errText } from '../../../../components/IrmStaff';
import { api } from '../../../../lib/api';

interface S {
  graceDays: number; dueSoonDays: number; atRiskDays: number; bankHoldDays: number; tdsPercent: number; bankProofMaxBytes: number; deskPhone: string; deskHours: string;
  stageRemindBeforeDueDays: number; stageRemindBeforeEndDays: number; overdueRepeatDays: number; returnRemindBeforeDueDays: number; chunkKeepHours: number;
  proofMaxAccuracyM: number; proofMaxAgeHours: number; proofClockGapMinutes: number; proofMaxVideoSeconds: number; proofMaxPhotos: number; proofMaxVideos: number;
  materialList: string[]; siteRadiusM: number;
}
interface Template { id: string; name: string; kindLabel: string; active: boolean; phases: number; milestones: number; fromProject: boolean }
type Num = Exclude<keyof S, 'deskPhone' | 'deskHours' | 'materialList'>;
const NUM: Array<[Num, string, string]> = [
  ['graceDays', 'Return grace (days)', 'A return shows Overdue this many days after its due date.'],
  ['dueSoonDays', 'Due soon (days)', 'A return shows Due soon this many days before its due date.'],
  ['atRiskDays', 'At risk (days overdue)', 'A phase payment this many days overdue is flagged on Collections.'],
  ['bankHoldDays', 'Hold after a bank change (days)', 'Payouts wait this long after an investor changes their bank account.'],
  ['tdsPercent', 'Default TDS %', 'Filled in on Record payout; can be changed per payout.'],
];
/** A10 Projects: what "Set up project" starts with. */
const PROJECT: Array<[Num, string, string]> = [
  ['siteRadiusM', 'Default site radius (metres, 50 to 5000)', 'Filled in on “Set up project”. Photos and videos are accepted from anywhere; within this distance of the project pin they are marked “inside site”. Each project can change it.'],
];
/** BR-PAY-04 / BR-RET-06: when reminders go to investors (a copy to their Growth Partner, without amounts). */
const REMIND: Array<[Num, string, string]> = [
  ['stageRemindBeforeDueDays', 'Phase payment: first reminder (days before due)', 'Then on the due date itself.'],
  ['stageRemindBeforeEndDays', 'Phase payment: last reminder (days before the last date)', 'Sent if the phase is still unpaid.'],
  ['overdueRepeatDays', 'Overdue: repeat every (days)', 'After the overdue notice, which also goes to Accounts.'],
  ['returnRemindBeforeDueDays', 'Return: reminder (days before due)', 'Tells the investor the return is coming, and to add a bank account if missing.'],
];
/** BR-PROOF: what a site photo or video must meet before it can be published. */
const PROOF: Array<[Num, string, string]> = [
  ['proofMaxAccuracyM', 'Good GPS accuracy (metres)', 'A weaker GPS fix is accepted and marked “Weak”.'],
  ['proofMaxAgeHours', 'Upload within (hours of taking it)', 'Older captures are refused.'],
  ['proofClockGapMinutes', 'Phone clock gap (minutes, at most)', 'Between the phone’s time and the server’s.'],
  ['proofMaxVideoSeconds', 'Video length (seconds, at most)', ''],
  ['proofMaxPhotos', 'Photos per update (at most)', ''],
  ['proofMaxVideos', 'Videos per update (at most)', ''],
  ['chunkKeepHours', 'Keep unfinished uploads (hours)', 'A phone that stays offline longer must upload again.'],
];

/** IRM settings: thresholds and the Investor Desk contact. Admin changes them; others see them. */
function Settings({ permissions }: { permissions: string[] }) {
  const can = permissions.includes('irm.settings');
  const [s, setS] = useState<S | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [materials, setMaterials] = useState('');
  const [templates, setTemplates] = useState<Template[] | null>(null);
  useEffect(() => { api<Template[]>('/irm/admin/templates').then(setTemplates).catch(() => setTemplates([])); }, []);
  const take = (x: S) => { setS(x); setMaterials((x.materialList ?? []).join('\n')); };
  useEffect(() => { api<S>('/irm/admin/settings').then(take).catch((e) => setErr(errText(e))); }, []);
  async function save() {
    if (!s) return;
    setBusy(true); setMsg(''); setErr(''); setFields({});
    try {
      const { bankProofMaxBytes: _b, ...rest } = s;
      take(await api<S>('/irm/admin/settings', { method: 'PUT', body: { ...rest, materialList: materials.split('\n').map((x) => x.trim()).filter(Boolean) } }));
      setMsg('Saved.');
    } catch (e) { const f = errFields(e); setFields(f); if (!Object.keys(f).length) setErr(errText(e)); } finally { setBusy(false); }
  }
  const num = (k: Num, label: string, help: string) => s && (
    <Field key={k} id={k} label={label} error={fields[k]}>
      <input id={k} className="input" inputMode="decimal" disabled={!can} value={String(s[k] ?? '')} onChange={(e) => setS({ ...s, [k]: e.target.value as unknown as number })} />
      {help && <span className="caption">{help}</span>}
    </Field>
  );
  return (
    <>
      <IrmTabs permissions={permissions} />
      <div className="prm-head"><div><span className="eyebrow">Investor RM</span><h1 className="h1">IRM settings</h1>
        <p className="body-sm">{can ? 'Changes apply at once and are recorded in the audit log.' : 'Only Admin can change these.'}</p></div></div>
      <section className="panel irm-settings">
        <div className="irm-risk">
          <span><b>Project templates</b><br /><small className="caption">The phases and milestones a new project starts from.</small></span>
          <Link className="btn btn-outline btn-sm" href="/admin/irm/settings/templates">Open templates</Link>
        </div>
        {templates && templates.length > 0 && (
          <table className="list">
            <thead><tr><th>Template</th><th>Phases</th><th>Milestones</th><th /></tr></thead>
            <tbody>
              {templates.map((t) => (
                <tr key={t.id}>
                  <td><b>{t.name}</b><br /><small className="caption">{t.kindLabel}{t.fromProject ? ' · saved from a project' : ''}{t.active ? '' : ' · not offered'}</small></td>
                  <td>{t.phases}</td><td>{t.milestones}</td>
                  <td><Link className="link" href={`/admin/irm/settings/templates?edit=${t.id}`}>{can ? 'Edit' : 'View'}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {msg && <div className="banner banner-info" role="status">{msg}</div>}
      {s && (
        <section className="panel irm-settings">
          <h2 className="section-title">Money</h2>
          {NUM.map(([k, label, help]) => num(k, label, help))}
          <p className="body-sm"><b>Late fee:</b> Off. No late fee is charged on overdue phase payments.</p>
          <h2 className="section-title">Projects</h2>
          {PROJECT.map(([k, label, help]) => num(k, label, help))}
          <h2 className="section-title">Reminder schedule</h2>
          {REMIND.map(([k, label, help]) => num(k, label, help))}
          <p className="body-sm"><b>Accounts:</b> a daily 09:00 list of overdue returns, and a Monday 09:00 list of returns due in the next 30 days (with bank not verified marked).</p>
          <h2 className="section-title">Site proof rules</h2>
          {PROOF.map(([k, label, help]) => num(k, label, help))}
          <h2 className="section-title">Materials</h2>
          <Field id="materialList" label="Material list (one per line)" error={fields.materialList}>
            <textarea id="materialList" className="input" rows={8} disabled={!can} value={materials} onChange={(e) => setMaterials(e.target.value)} />
            <span className="caption">The choices a project manager picks from when logging a material arrival.</span>
          </Field>
          <h2 className="section-title">Investor Desk</h2>
          <Field id="deskPhone" label="Investor Desk phone" optional error={fields.deskPhone}>
            <input id="deskPhone" className="input" disabled={!can} value={s.deskPhone} onChange={(e) => setS({ ...s, deskPhone: e.target.value })} />
            <span className="caption">Shown to investors on Home, Profile and each project. Leave empty to hide the Call button.</span>
          </Field>
          <Field id="deskHours" label="Investor Desk hours" optional error={fields.deskHours}>
            <input id="deskHours" className="input" disabled={!can} value={s.deskHours} onChange={(e) => setS({ ...s, deskHours: e.target.value })} />
          </Field>
          {can && <button className="btn btn-primary btn-sm" disabled={busy} onClick={save}>Save settings</button>}
        </section>
      )}
    </>
  );
}

export default function Page() {
  return <AdminShell need="irm.view">{(me) => <Settings permissions={me.permissions} />}</AdminShell>;
}
