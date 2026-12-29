'use client';
import { useState } from 'react';
import { api, apiForm } from '../lib/api';
import { APPROVAL_STATUSES, StaffApproval } from '../lib/irm';
import { Field, FormModal, errFields, errText } from './IrmStaff';

type Board = { projects: Array<{ projectId: string; name: string }> };

/** Add or edit an approval: status, dates, number, validity, letter, and what investors see. */
export function ApprovalDialog({ a, projects, projectId: pid, canApprove, onClose, onDone }: {
  a?: StaffApproval; projects: Board['projects']; projectId: string; canApprove: boolean; onClose: () => void; onDone: () => void;
}) {
  const [f, setF] = useState({
    projectId: a?.projectId ?? pid ?? projects[0]?.projectId ?? '', name: a?.name ?? '', authority: a?.authority ?? '', status: a?.status ?? 'NOT_APPLIED',
    appliedOn: a?.appliedOn ?? '', expectedOn: a?.expectedOn ?? '', approvedOn: a?.approvedOn ?? '', number: a?.number ?? '', validUntil: a?.validUntil ?? '',
    investorVisible: a?.investorVisible ?? true, investorRemark: a?.investorRemark ?? '', internalNote: a?.internalNote ?? '',
  });
  const [file, setFile] = useState<File | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const statuses = APPROVAL_STATUSES.filter(([k]) => canApprove || (k !== 'APPROVED' && k !== 'NOT_REQUIRED') || k === a?.status);
  async function submit() {
    setBusy(true); setError(null); setFields({});
    try {
      const { projectId, ...rest } = f;
      const body = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, v === '' ? null : v]));
      const id = a ? (await api(`/irm/admin/approvals/${a.id}`, { method: 'PATCH', body }), a.id)
        : (await api<{ id: string }>(`/irm/admin/projects/${projectId}/approvals`, { method: 'POST', body })).id;
      if (file) { const fd = new FormData(); fd.append('file', file); await apiForm(`/irm/admin/approvals/${id}/letter`, fd); }
      onDone();
    } catch (e) { const x = errFields(e); setFields(x); if (!Object.keys(x).length) setError(errText(e)); } finally { setBusy(false); }
  }
  return (
    <FormModal title={a ? 'Edit approval' : 'Add approval'} line={a ? a.projectName : undefined} error={error} busy={busy} submitLabel="Save" onCancel={onClose} onSubmit={submit}>
      {!a && (
        <Field id="projectId" label="Project" error={fields.projectId}>
          <select id="projectId" className="input" value={f.projectId} onChange={set('projectId')}>{projects.map((p) => <option key={p.projectId} value={p.projectId}>{p.name}</option>)}</select>
        </Field>
      )}
      <Field id="name" label="Approval" error={fields.name}><input id="name" className="input" maxLength={160} placeholder="e.g. RERA registration" value={f.name} onChange={set('name')} /></Field>
      <Field id="authority" label="Authority" optional error={fields.authority}><input id="authority" className="input" maxLength={160} placeholder="e.g. BMRDA" value={f.authority} onChange={set('authority')} /></Field>
      <Field id="status" label="Status" error={fields.status}>
        <select id="status" className="input" value={f.status} onChange={set('status')}>{statuses.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        {!canApprove && <span className="caption">Admin marks an approval Approved after checking the letter; it then unlocks the milestones that wait for it.</span>}
      </Field>
      <div className="irm-grid2">
        <Field id="appliedOn" label="Applied on" optional error={fields.appliedOn}><input id="appliedOn" type="date" className="input" value={f.appliedOn} onChange={set('appliedOn')} /></Field>
        <Field id="expectedOn" label="Expected by" optional error={fields.expectedOn}><input id="expectedOn" type="date" className="input" value={f.expectedOn} onChange={set('expectedOn')} /></Field>
        {(f.status === 'APPROVED' || f.approvedOn) && <Field id="approvedOn" label="Approved on" error={fields.approvedOn}><input id="approvedOn" type="date" className="input" value={f.approvedOn} onChange={set('approvedOn')} /></Field>}
        {(f.status === 'APPROVED' || f.validUntil) && <Field id="validUntil" label="Valid until" optional error={fields.validUntil}><input id="validUntil" type="date" className="input" value={f.validUntil} onChange={set('validUntil')} /></Field>}
      </div>
      <Field id="number" label="Approval number" optional error={fields.number}><input id="number" className="input" maxLength={80} value={f.number} onChange={set('number')} /></Field>
      <Field id="file" label={a?.hasLetter ? 'Replace the letter' : 'Approval letter (PDF or photo)'} optional error={fields.file}>
        <input id="file" type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <span className="caption">Investors see it as a view-only copy with their name stamped on it, once Approved.</span>
      </Field>
      <label className="check"><input type="checkbox" checked={f.investorVisible} onChange={(e) => setF({ ...f, investorVisible: e.target.checked })} /> Investors can see this approval</label>
      {f.investorVisible && <Field id="investorRemark" label="A line for investors" optional error={fields.investorRemark}><input id="investorRemark" className="input" maxLength={200} value={f.investorRemark} onChange={set('investorRemark')} /></Field>}
      <Field id="internalNote" label="Internal note (staff only)" optional error={fields.internalNote}><textarea id="internalNote" className="input" maxLength={1000} value={f.internalNote} onChange={set('internalNote')} /></Field>
    </FormModal>
  );
}

