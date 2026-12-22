'use client';
import { useEffect, useState } from 'react';
import { AdminShell } from '../../../../components/AdminShell';
import { Field, IrmTabs, errFields, errText } from '../../../../components/IrmStaff';
import { api } from '../../../../lib/api';

interface S { graceDays: number; dueSoonDays: number; atRiskDays: number; bankHoldDays: number; tdsPercent: number; bankProofMaxBytes: number; deskPhone: string; deskHours: string }
const NUM: Array<[keyof S, string, string]> = [
  ['graceDays', 'Return grace (days)', 'A return shows Overdue this many days after its due date.'],
  ['dueSoonDays', 'Due soon (days)', 'A return shows Due soon this many days before its due date.'],
  ['atRiskDays', 'At risk (days overdue)', 'A phase payment this many days overdue is flagged on Collections.'],
  ['bankHoldDays', 'Hold after a bank change (days)', 'Payouts wait this long after an investor changes their bank account.'],
  ['tdsPercent', 'Default TDS %', 'Filled in on Record payout; can be changed per payout.'],
];

/** IRM settings: thresholds and the Investor Desk contact. Admin changes them; others see them. */
function Settings({ permissions }: { permissions: string[] }) {
  const can = permissions.includes('irm.settings');
  const [s, setS] = useState<S | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<S>('/irm/admin/settings').then(setS).catch((e) => setErr(errText(e))); }, []);
  async function save() {
    if (!s) return;
    setBusy(true); setMsg(''); setErr(''); setFields({});
    try {
      const { bankProofMaxBytes: _b, ...body } = s;
      setS(await api<S>('/irm/admin/settings', { method: 'PUT', body }));
      setMsg('Saved.');
    } catch (e) { const f = errFields(e); setFields(f); if (!Object.keys(f).length) setErr(errText(e)); } finally { setBusy(false); }
  }
  return (
    <>
      <IrmTabs permissions={permissions} />
      <div className="prm-head"><div><span className="eyebrow">Investor RM</span><h1 className="h1">IRM settings</h1>
        <p className="body-sm">{can ? 'Changes apply at once and are recorded in the audit log.' : 'Only Admin can change these.'}</p></div></div>
      {err && <div className="banner banner-error" role="alert">{err}</div>}
      {msg && <div className="banner banner-info" role="status">{msg}</div>}
      {s && (
        <section className="panel irm-settings">
          {NUM.map(([k, label, help]) => (
            <Field key={k} id={k} label={label} error={fields[k]}>
              <input id={k} className="input" inputMode="decimal" disabled={!can} value={String(s[k])} onChange={(e) => setS({ ...s, [k]: e.target.value as unknown as number })} />
              <span className="caption">{help}</span>
            </Field>
          ))}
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
