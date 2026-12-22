'use client';
import { useEffect, useRef, useState } from 'react';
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

/**
 * The site photo slot of the PM's M06 form: the photo is taken inside the form with the live camera (onTake) and held on
 * the phone until "Save arrival"; then it goes up through the upload queue. Admin's form has no slot (no camera there).
 */
export interface MaterialPhotoSlot {
  /** Preview of the captured photo, or null before it is taken. */
  url: string | null;
  /** Stamp lines shown under the preview: site · time, then coordinates · ±m · who. */
  stamp: string[];
  /** Opens the camera; the chip shows the material name. */
  onTake: (material: string) => void;
  /** Why the camera cannot open (for example: no site pin). */
  blocked?: string | null;
}

/**
 * M06 Log material arrival: material, quantity, supplier and the invoice or challan (both required, SGK only). On the PM
 * phone the site photo is taken in the same form (photo prop) and the form will not save without it.
 */
export function MaterialForm({ projectId, milestones, onCancel, onSaved, photo }: {
  projectId: string; milestones: MilestonePick; onCancel: () => void; onSaved: (id: string, material: string) => void | Promise<void>; photo?: MaterialPhotoSlot;
}) {
  const o = useMaterialOptions();
  const [f, setF] = useState({ material: '', quantity: '', unit: '', supplier: '', arrivedOn: todayYmd(), milestoneId: '', note: '' });
  const [invoice, setInvoice] = useState<File | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const invoiceInput = useRef<HTMLInputElement>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  function take() {
    if (!photo) return;
    if (photo.blocked) { setFields((x) => ({ ...x, photo: photo.blocked! })); return; }
    setFields((x) => { const rest = { ...x }; delete rest.photo; return rest; });
    photo.onTake(f.material);
  }
  async function save() {
    setFields({}); setError(null);
    const local: Record<string, string> = {};
    if (!f.supplier.trim()) local.supplier = 'Enter the supplier';
    if (!invoice) local.invoice = 'Attach the invoice or delivery challan';
    if (photo && !photo.url) local.photo = photo.blocked ?? 'Take a photo of the material at the site';
    if (Object.keys(local).length) { setFields(local); return; }
    setBusy(true);
    const form = new FormData();
    form.append('projectId', projectId);
    Object.entries(f).forEach(([k, v]) => { if (v) form.append(k, v); });
    form.append('invoice', invoice!);
    try { const r = await apiForm<{ id: string }>('/irm/admin/materials', form); await onSaved(r.id, f.material); } catch (e) { const x = errFields(e); setFields(x); if (!Object.keys(x).length) setError(errText(e)); } finally { setBusy(false); }
  }
  return (
    <FormModal title="Log material arrival" line={photo ? undefined : 'Investors see the material, quantity, date and site photo. Supplier and invoice stay inside SGK.'} error={error} busy={busy} submitLabel={photo ? 'Save arrival' : 'Save'} onCancel={onCancel} onSubmit={save}>
      <Field id="mat" label="Material" error={fields.material}>
        <select id="mat" className="input" value={f.material} onChange={set('material')}><option value="">Choose…</option>{o?.materials.map((m) => <option key={m}>{m}</option>)}</select>
      </Field>
      <div className="irm-two">
        <Field id="qty" label="Quantity" error={fields.quantity}><input id="qty" className="input" inputMode="decimal" value={f.quantity} onChange={set('quantity')} /></Field>
        <Field id="unit" label="Unit" error={fields.unit}><select id="unit" className="input" value={f.unit} onChange={set('unit')}><option value="">Choose…</option>{o?.units.map((u) => <option key={u}>{u}</option>)}</select></Field>
      </div>
      <Field id="sup" label="Supplier" error={fields.supplier}><input id="sup" className="input" maxLength={120} value={f.supplier} onChange={set('supplier')} /></Field>
      <small className="caption" style={{ marginTop: -10 }}>Staff only. Not shown to investors.</small>
      <Field id="inv" label="Invoice or delivery challan" error={fields.invoice}>
        <input ref={invoiceInput} id="inv" type="file" className={invoice ? 'sr-only' : 'input'} accept="image/jpeg,image/png,application/pdf" capture="environment" onChange={(e) => { const x = e.target.files?.[0]; if (x) setInvoice(x); }} />
        {invoice && <span className="inv-row"><small>{invoice.name}</small><button type="button" className="link" onClick={() => invoiceInput.current?.click()}>Replace</button></span>}
      </Field>
      {photo && (
        <div className="field">
          <span className="label">Photo at site<em aria-hidden="true">*</em></span>
          {photo.url ? (
            <div style={{ display: 'grid', gap: 6 }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.url} alt="Material at the site" style={{ width: '100%', maxHeight: 240, objectFit: 'cover', borderRadius: 8 }} />
              <small className="caption">{photo.stamp.map((l) => <span key={l} style={{ display: 'block' }}>{l}</span>)}</small>
              <button type="button" className="link" style={{ justifySelf: 'start' }} onClick={take}>Replace</button>
            </div>
          ) : (
            <button type="button" className="btn btn-outline btn-sm" style={{ justifySelf: 'start' }} onClick={take}>Take photo at site</button>
          )}
          {fields.photo && <span className="error" role="alert">{fields.photo}</span>}
        </div>
      )}
      <Field id="arr" label="Arrived on" error={fields.arrivedOn}><input id="arr" type="date" className="input" max={todayYmd()} value={f.arrivedOn} onChange={set('arrivedOn')} /></Field>
      <Field id="ms" label="For milestone" optional error={fields.milestoneId}>
        <select id="ms" className="input" value={f.milestoneId} onChange={set('milestoneId')}><option value="">None</option>{milestones.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
      </Field>
      <Field id="note" label="Note (SGK only)" optional error={fields.note}><input id="note" className="input" maxLength={300} value={f.note} onChange={set('note')} /></Field>
      {photo && <small className="caption">Investors see the material, quantity, date and site photo. Supplier and invoice stay inside SGK.</small>}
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
