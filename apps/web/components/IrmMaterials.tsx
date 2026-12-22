'use client';
import { useEffect, useState } from 'react';
import { api, apiForm } from '../lib/api';
import { MaterialOptions, QualityRow, StaffMaterial, StaffMaterials, day, istTime, qty } from '../lib/irm';
import { Field, FormModal, errFields, errText } from './IrmStaff';

const todayYmd = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
export type MilestonePick = Array<{ id: string; name: string }>;

export function useMaterialOptions() {
  const [o, setO] = useState<MaterialOptions | null>(null);
  useEffect(() => { api<MaterialOptions>('/irm/admin/material-options').then(setO).catch(() => setO({ materials: [], units: [], qualityKinds: [] })); }, []);
  return o;
}

/** M06 Log material: the details and the invoice or challan; the site photo is taken next, with the live camera. */
export function MaterialForm({ projectId, milestones, onCancel, onSaved }: { projectId: string; milestones: MilestonePick; onCancel: () => void; onSaved: (id: string) => void }) {
  const o = useMaterialOptions();
  const [f, setF] = useState({ material: '', quantity: '', unit: '', supplier: '', arrivedOn: todayYmd(), milestoneId: '', note: '' });
  const [invoice, setInvoice] = useState<File | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  async function save() {
    setBusy(true); setFields({}); setError(null);
    const form = new FormData();
    form.append('projectId', projectId);
    Object.entries(f).forEach(([k, v]) => { if (v) form.append(k, v); });
    if (invoice) form.append('invoice', invoice);
    try { const r = await apiForm<{ id: string }>('/irm/admin/materials', form); onSaved(r.id); } catch (e) { const x = errFields(e); setFields(x); if (!Object.keys(x).length) setError(errText(e)); } finally { setBusy(false); }
  }
  return (
    <FormModal title="Log material arrival" line="Investors see the material, quantity, date and site photo. Supplier and invoice stay inside SGK." error={error} busy={busy} submitLabel="Save and take site photo" onCancel={onCancel} onSubmit={save}>
      <Field id="mat" label="Material" error={fields.material}>
        <select id="mat" className="input" value={f.material} onChange={set('material')}><option value="">Choose…</option>{o?.materials.map((m) => <option key={m}>{m}</option>)}</select>
      </Field>
      <div className="irm-two">
        <Field id="qty" label="Quantity" error={fields.quantity}><input id="qty" className="input" inputMode="decimal" value={f.quantity} onChange={set('quantity')} /></Field>
        <Field id="unit" label="Unit" error={fields.unit}><select id="unit" className="input" value={f.unit} onChange={set('unit')}><option value="">Choose…</option>{o?.units.map((u) => <option key={u}>{u}</option>)}</select></Field>
      </div>
      <Field id="sup" label="Supplier" optional error={fields.supplier}><input id="sup" className="input" maxLength={120} value={f.supplier} onChange={set('supplier')} /></Field>
      <Field id="arr" label="Arrived on" error={fields.arrivedOn}><input id="arr" type="date" className="input" max={todayYmd()} value={f.arrivedOn} onChange={set('arrivedOn')} /></Field>
      <Field id="ms" label="For milestone" optional error={fields.milestoneId}>
        <select id="ms" className="input" value={f.milestoneId} onChange={set('milestoneId')}><option value="">None</option>{milestones.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
      </Field>
      <Field id="inv" label="Invoice or delivery challan (photo or PDF)" optional error={fields.invoice}>
        <input id="inv" type="file" className="input" accept="image/jpeg,image/png,application/pdf" capture="environment" onChange={(e) => setInvoice(e.target.files?.[0] ?? null)} />
      </Field>
      <Field id="note" label="Note (SGK only)" optional error={fields.note}><input id="note" className="input" maxLength={300} value={f.note} onChange={set('note')} /></Field>
    </FormModal>
  );
}

/** A quality record: cube test, steel certificate, soil report. Shown to investors only when ticked (needs the report). */
export function QualityForm({ projectId, milestones, onCancel, onSaved }: { projectId: string; milestones: MilestonePick; onCancel: () => void; onSaved: () => void }) {
  const o = useMaterialOptions();
  const [f, setF] = useState({ kind: '', title: '', result: '', passed: '', testedOn: todayYmd(), milestoneId: '' });
  const [visible, setVisible] = useState(false);
  const [report, setReport] = useState<File | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  async function save() {
    setBusy(true); setFields({}); setError(null);
    const form = new FormData();
    form.append('projectId', projectId);
    Object.entries(f).forEach(([k, v]) => { if (v) form.append(k, v); });
    form.append('investorVisible', String(visible));
    if (report) form.append('report', report);
    try { await apiForm('/irm/admin/quality-records', form); onSaved(); } catch (e) { const x = errFields(e); setFields(x); if (!Object.keys(x).length) setError(errText(e)); } finally { setBusy(false); }
  }
  return (
    <FormModal title="Add quality record" line="Lab and site test results. Tick “Show to investors” to let them open a view-only copy of the report." error={error} busy={busy} submitLabel="Save" onCancel={onCancel} onSubmit={save}>
      <Field id="qk" label="Kind of test" error={fields.kind}>
        <select id="qk" className="input" value={f.kind} onChange={set('kind')}><option value="">Choose…</option>{o?.qualityKinds.map((k) => <option key={k.code} value={k.code}>{k.label}</option>)}</select>
      </Field>
      <Field id="qt" label="Name" error={fields.title}><input id="qt" className="input" maxLength={120} placeholder="For example: M25 cube test, 28 days" value={f.title} onChange={set('title')} /></Field>
      <Field id="qr" label="Result" error={fields.result}><input id="qr" className="input" maxLength={200} placeholder="For example: 31.4 N/mm² (needed 25)" value={f.result} onChange={set('result')} /></Field>
      <div className="irm-two">
        <Field id="qp" label="Outcome" optional error={fields.passed}><select id="qp" className="input" value={f.passed} onChange={set('passed')}><option value="">Not stated</option><option value="true">Pass</option><option value="false">Fail</option></select></Field>
        <Field id="qd" label="Tested on" error={fields.testedOn}><input id="qd" type="date" className="input" max={todayYmd()} value={f.testedOn} onChange={set('testedOn')} /></Field>
      </div>
      <Field id="qm" label="For milestone" optional error={fields.milestoneId}>
        <select id="qm" className="input" value={f.milestoneId} onChange={set('milestoneId')}><option value="">None</option>{milestones.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
      </Field>
      <Field id="qf" label="Report (PDF or photo)" optional error={fields.report}><input id="qf" type="file" className="input" accept="image/jpeg,image/png,application/pdf" onChange={(e) => setReport(e.target.files?.[0] ?? null)} /></Field>
      <label className="check"><input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} /> Show to investors</label>
    </FormModal>
  );
}

async function openLink(path: string) {
  const w = window.open('', '_blank');
  try { const r = await api<{ url: string }>(path); if (w) w.location.href = r.url; } catch (e) { w?.close(); alert(errText(e)); }
}

const photoState = (m: StaffMaterial) => {
  if (!m.photos.length) return <span className="badge badge-bad">No site photo yet</span>;
  if (m.photos.some((p) => p.processing === 'DONE')) return <span className="badge badge-ok">Shown to investors</span>;
  if (m.photos.some((p) => p.processing === 'FAILED')) return <span className="badge badge-bad">Photo failed</span>;
  return <span className="badge badge-pending">Photo processing</span>;
};

/** Staff list (A02 section and M06): arrivals with supplier and invoice, and quality records with the investor switch. */
export function StaffMaterialsList({ data, canRemove, canEdit, onRemove, onToggle, compact }: {
  data: StaffMaterials; canRemove: boolean; canEdit: boolean; compact?: boolean;
  onRemove: (m: StaffMaterial) => void; onToggle: (q: QualityRow) => void;
}) {
  return (
    <>
      {!data.arrivals.length && <p className="body-sm">No material logged yet.</p>}
      {data.arrivals.length > 0 && (
        <ul className={compact ? 'irm-mat compact' : 'irm-mat'}>
          {data.arrivals.map((m) => (
            <li key={m.id}>
              {m.photos.find((p) => p.url) ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={m.photos.find((p) => p.url)!.url!} alt={`${m.material} at the site`} /> : <span className="irm-mat-ph" />}
              <div>
                <b>{m.material} · {qty(m.quantity, m.unit)}</b>
                <small className="caption">{day(m.arrivedOn)}{m.milestoneName ? ` · ${m.milestoneName}` : ''}{m.supplier ? ` · ${m.supplier}` : ''} · by {m.loggedBy}</small>
                {m.note && <small className="caption">“{m.note}”</small>}
                <span className="irm-mat-acts">{photoState(m)}
                  {m.hasInvoice && <button type="button" className="link" onClick={() => openLink(`/irm/admin/materials/${m.id}/invoice`)}>Invoice</button>}
                  {canRemove && <button type="button" className="link" onClick={() => onRemove(m)}>Remove</button>}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      <h3 className="irm-h" style={{ marginTop: 16 }}>Quality records</h3>
      {!data.quality.length && <p className="body-sm">No test results yet.</p>}
      {data.quality.length > 0 && (
        <ul className="irm-plain">
          {data.quality.map((q) => (
            <li key={q.id}>
              <b>{q.title}</b> · {q.kindLabel} · {q.result}{q.passed === true ? ' · Pass' : q.passed === false ? ' · Fail' : ''} · {day(q.testedOn)}
              {q.hasReport && <> · <button type="button" className="link" onClick={() => openLink(`/irm/admin/quality-records/${q.id}/report`)}>Report</button></>}
              {' · '}{canEdit ? <button type="button" className="link" onClick={() => onToggle(q)}>{q.investorVisible ? 'Shown to investors (hide)' : 'Hidden (show to investors)'}</button> : (q.investorVisible ? 'Shown to investors' : 'Hidden')}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Admin removes a wrong arrival (reason is kept in the audit log). */
export function RemoveMaterialDialog({ m, onCancel, onDone }: { m: StaffMaterial; onCancel: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try { await api(`/irm/admin/materials/${m.id}/remove`, { method: 'POST', body: { reason } }); onDone(); } catch (e) { setFields(errFields(e)); } finally { setBusy(false); }
  }
  return (
    <FormModal title={`Remove ${m.material} (${qty(m.quantity, m.unit)})?`} line={`Logged ${istTime(m.createdAt)}. Investors stop seeing it.`} error={null} busy={busy} submitLabel="Remove" danger onCancel={onCancel} onSubmit={go}>
      <Field id="why" label="Reason" error={fields.reason}><input id="why" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </FormModal>
  );
}
