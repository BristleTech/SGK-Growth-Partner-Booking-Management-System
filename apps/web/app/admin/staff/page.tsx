'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { AdminShell } from '../../../components/AdminShell';
import { TableScroll } from '../../../components/TableScroll';
import { ApiCallError, api } from '../../../lib/api';
import { fmtDate } from '../../../lib/labels';
import { IRM_ACTIONS, PRM_ACTIONS, PRM_ROLES, PRM_SUGGESTED } from '../../../lib/prm';

/**
 * Staff management (Admin only, permission staff.manage) on the existing API (Schema V1.2 §20.8).
 * Creates and edits Sub Admin, MD, CEO, BDM, Reception and the GP PRM teams (Internal team, Legal, Accounts). A PRM team
 * member gets only the PRM actions Admin ticks for them (migration 0051). Sub Admin = Admin's day-to-day access without
 * staff management, settings or the audit log (migration 0046–0047); an MD, CEO or BDM can also be given it as an add-on. Admin accounts are shown read-only here, so the First
 * Admin cannot be changed or locked out from this screen. Passwords live only in the form field until it is sent
 * (never logged, stored or shown again); the API applies the password policy and the authenticator rule per role.
 */
interface StaffRow {
  id: string; fullName: string; email: string; mobile: string | null; role: string; subAdminAccess: boolean; isActive: boolean;
  secondFactorRequired: boolean; secondFactorEnrolled: boolean; lastLoginAt: string | null; prmPermissions: string[];
}
const MANAGED = ['SUB_ADMIN', 'MD', 'CEO', 'BDM', 'RECEPTION', 'INTERNAL', 'LEGAL', 'ACCOUNTS', 'PROJECT_MANAGER'] as const;
const LEADERS = ['MD', 'CEO', 'BDM'];
const ROLE_LABEL: Record<string, string> = { ADMIN: 'Admin', SUB_ADMIN: 'Sub Admin', MD: 'MD', CEO: 'CEO', BDM: 'BDM', RECEPTION: 'Reception', INTERNAL: 'Internal team (PRM)', LEGAL: 'Legal (PRM)', ACCOUNTS: 'Accounts (PRM)', PROJECT_MANAGER: 'Project Manager (IRM)' };
const blank = { fullName: '', email: '', mobile: '', role: 'MD', subAdminAccess: false, password: '', prmPermissions: [] as string[] };
const needsMobile = (role: string, access: boolean) => role === 'SUB_ADMIN' || role === 'PROJECT_MANAGER' || (access && LEADERS.includes(role));
const roleText = (s: { role: string; subAdminAccess: boolean }) => `${ROLE_LABEL[s.role] ?? s.role}${s.subAdminAccess ? ' + Sub Admin' : ''}`;

function SubAdminTick({ id, role, checked, onChange }: { id: string; role: string; checked: boolean; onChange: (v: boolean) => void }) {
  if (!LEADERS.includes(role)) return null;
  return (
    <div className="field">
      <label className="label" htmlFor={id} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> Also give Sub Admin access
      </label>
      <span className="help">They keep deciding their own {role} requests and also get the Sub Admin tools. After their first login they sign in with their mobile number and authenticator code, no password.</span>
    </div>
  );
}

/** GP PRM: the actions this Internal team / Legal / Accounts member may do. Final approval stays with Admin and Sub Admin. */
function PrmActions({ id, role, value, onChange, error }: { id: string; role: string; value: string[]; onChange: (v: string[]) => void; error?: string }) {
  if (!PRM_ROLES.includes(role)) return null;
  return (
    <fieldset className="field prm-actions">
      <legend className="label">Projects (PRM) actions this person can do</legend>
      <span className="help">Tick only what they are fit for. They can always see Projects; final approval and the go-ahead stay with Admin and Sub Admin.</span>
      {PRM_ACTIONS.map(([code, label]) => (
        <label key={code} htmlFor={`${id}-${code}`} className="check">
          <input id={`${id}-${code}`} type="checkbox" checked={value.includes(code)}
            onChange={(e) => onChange(e.target.checked ? [...value, code] : value.filter((c) => c !== code))} /> {label}
        </label>
      ))}
      <span className="label" style={{ marginTop: 8 }}>Investors (IRM) actions</span>
      {IRM_ACTIONS.map(([code, label]) => (
        <label key={code} htmlFor={`${id}-${code}`} className="check">
          <input id={`${id}-${code}`} type="checkbox" checked={value.includes(code)}
            onChange={(e) => {
              if (e.target.checked) onChange([...new Set([...value, code, 'irm.view'])]); // every IRM action needs the IRM screens
              else onChange(value.filter((c) => (code === 'irm.view' ? !c.startsWith('irm.') : c !== code)));
            }} /> {label}
        </label>
      ))}
      {error && <span className="error">{error}</span>}
    </fieldset>
  );
}

function RoleHelp({ role }: { role: string }) {
  if (PRM_ROLES.includes(role)) return <span className="help">For GP PRM (Projects) only: no cabin booking screens. They set up an authenticator app on their first sign-in.</span>;
  if (role === 'PROJECT_MANAGER') return <span className="help">Posts site photos and videos from their phone for the projects you assign (Investors (IRM) › Projects board › project › Project managers). They sign in with their mobile number and authenticator app code (the password is needed only for their first login).</span>;
  if (role !== 'SUB_ADMIN') return null;
  return <span className="help">Sub Admin can do everything Admin does except manage staff, change settings and see the audit log. They log in with their mobile number and authenticator app code (the password is needed only for their first login).</span>;
}
const tenDigits = (m: string | null) => (m ?? '').replace(/^\+91/, '');

function errorOf(e: unknown): { message: string; fields: Record<string, string> } {
  if (e instanceof ApiCallError) {
    const fields = ((e.details as { fields?: Record<string, string> } | undefined)?.fields) ?? {};
    return { message: e.message, fields };
  }
  return { message: 'Something went wrong.', fields: {} };
}

function authenticator(s: StaffRow) {
  if (!s.secondFactorRequired) return <span className="badge badge-neutral">Not required</span>;
  return s.secondFactorEnrolled ? <span className="badge badge-ok">Set up</span> : <span className="badge badge-pending">Not set up yet</span>;
}

function Staff() {
  const [rows, setRows] = useState<StaffRow[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [form, setForm] = useState(blank);
  const [formErr, setFormErr] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [edit, setEdit] = useState<{ id: string; fullName: string; mobile: string; role: string; subAdminAccess: boolean; prmPermissions: string[] } | null>(null);
  const [editErr, setEditErr] = useState<{ message: string; fields: Record<string, string> } | null>(null);

  const load = useCallback(() => {
    api<{ items: StaffRow[] }>('/admin/staff').then((r) => { setRows(r.items); setLoadError(''); }).catch((e) => setLoadError(errorOf(e).message));
  }, []);
  useEffect(load, [load]);

  async function create(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true); setFormErr(null); setToast('');
    try {
      const s = await api<StaffRow>('/admin/staff', { method: 'POST', body: {
        fullName: form.fullName, email: form.email, role: form.role, password: form.password, ...(form.mobile.trim() ? { mobile: form.mobile } : {}),
        ...(LEADERS.includes(form.role) && form.subAdminAccess ? { subAdminAccess: true } : {}),
        ...(PRM_ROLES.includes(form.role) ? { prmPermissions: form.prmPermissions } : {}),
      } });
      setForm(blank); // clears the password from memory as well
      const how = s.subAdminAccess || s.role === 'SUB_ADMIN' ? ` with mobile ${s.mobile}` : '';
      setToast(`${s.fullName} (${roleText(s)}) can now sign in at /staff/login${how}${s.secondFactorRequired ? ' and will set up the authenticator app on first sign-in' : ''}.`);
      load();
    } catch (e) {
      setFormErr(errorOf(e));
      setForm((f) => ({ ...f, password: '' }));
    } finally {
      setBusy(false);
    }
  }

  async function save(body: Record<string, unknown>, id: string, done: string) {
    setBusy(true); setEditErr(null); setToast('');
    try {
      await api<StaffRow>(`/admin/staff/${id}`, { method: 'PATCH', body });
      setEdit(null); setToast(done); load();
    } catch (e) {
      setEditErr(errorOf(e));
    } finally {
      setBusy(false);
    }
  }

  /** Admin only. The account disappears from this list; its bookings and history stay. */
  async function remove(s: StaffRow) {
    if (!window.confirm(`Delete ${s.fullName}? They are signed out at once and can never sign in again. Their past bookings, decisions and history are kept. Their email and mobile number can be used for a new account. This cannot be undone.`)) return;
    setBusy(true); setEditErr(null); setToast('');
    try {
      await api(`/admin/staff/${s.id}`, { method: 'DELETE' });
      if (edit?.id === s.id) setEdit(null);
      setToast(`${s.fullName} was deleted.`); load();
    } catch (e) {
      setToast(''); setLoadError(errorOf(e).message);
    } finally {
      setBusy(false);
    }
  }

  /** Lost or changed phone: the next sign-in with the password shows a new QR code. */
  async function resetAuthenticator(s: StaffRow) {
    if (!window.confirm(`Reset the authenticator app for ${s.fullName}? Do this only if they asked for it, for example after changing phones. They are signed out at once, and codes from the old phone stop working. To sign in again they need their password, and then scan a new QR code.`)) return;
    setBusy(true); setEditErr(null); setLoadError(''); setToast('');
    try {
      await api(`/admin/staff/${s.id}/reset-authenticator`, { method: 'POST' });
      setToast(`Authenticator reset for ${s.fullName}. They must now log in at /staff/login with their email or mobile number AND their password (not the mobile number alone), then scan the new QR code. If they do not remember the password, they can use Forgot password first.`);
      load();
    } catch (e) {
      setLoadError(errorOf(e).message);
    } finally {
      setBusy(false);
    }
  }

  const f = formErr?.fields ?? {};
  const ef = editErr?.fields ?? {};
  return (
    <>
      <div><span className="label">Admin</span><h1 className="h1">Staff accounts</h1></div>
      <p className="body-sm">Create and manage sign-ins for Sub Admins, MD, CEO, BDM, Reception and the Projects (PRM) teams. Everyone except Reception sets up an authenticator app on their first sign-in. Admin accounts are not changed here. Only an Admin can see this page.</p>
      {toast && <div className="banner banner-info" role="status">{toast}</div>}

      <section className="panel">
        <h2 className="section-title">Staff</h2>
        {loadError && <div className="banner banner-error" role="alert">{loadError}</div>}
        <TableScroll label="Staff accounts">
          <table className="list">
            <thead><tr><th>Name</th><th>Email</th><th>Mobile</th><th>Role</th><th>Status</th><th>Authenticator</th><th>Last sign-in</th><th /></tr></thead>
            <tbody>
              {(rows ?? []).map((s) => (
                <tr key={s.id}>
                  <td><b>{s.fullName}</b></td>
                  <td>{s.email}</td>
                  <td style={{ fontFamily: 'var(--font-mono)' }}>{s.mobile ?? '—'}</td>
                  <td>{roleText(s)}{PRM_ROLES.includes(s.role) && <><br /><span className="help">{s.prmPermissions.length} PRM / IRM action{s.prmPermissions.length === 1 ? '' : 's'}</span></>}</td>
                  <td>{s.isActive ? <span className="badge badge-ok">Active</span> : <span className="badge badge-neutral">Inactive</span>}</td>
                  <td>{authenticator(s)}</td>
                  <td>{s.lastLoginAt ? fmtDate(s.lastLoginAt) : 'Never'}</td>
                  <td>
                    {s.role === 'ADMIN' ? <span className="help">Admin</span> : (
                      <div style={{ display: 'flex', gap: 10 }}>
                        <button type="button" className="link" onClick={() => { setEditErr(null); setEdit({ id: s.id, fullName: s.fullName, mobile: tenDigits(s.mobile), role: s.role, subAdminAccess: s.subAdminAccess, prmPermissions: s.prmPermissions }); }} aria-label={`Edit ${s.fullName}`}>Edit</button>
                        <button type="button" className="link" disabled={busy}
                          onClick={() => {
                            if (s.isActive && !window.confirm(`Deactivate ${s.fullName}? They are signed out at once and cannot sign in until reactivated.`)) return;
                            void save({ isActive: !s.isActive }, s.id, `${s.fullName} is now ${s.isActive ? 'inactive' : 'active'}.`);
                          }}
                          aria-label={`${s.isActive ? 'Deactivate' : 'Activate'} ${s.fullName}`}>{s.isActive ? 'Deactivate' : 'Activate'}</button>
                        {s.secondFactorRequired && s.secondFactorEnrolled && (
                          <button type="button" className="link" disabled={busy}
                            onClick={() => void resetAuthenticator(s)} aria-label={`Reset authenticator for ${s.fullName}`}>Reset authenticator</button>
                        )}
                        <button type="button" className="link" disabled={busy} style={{ color: 'var(--danger, #b42318)' }}
                          onClick={() => void remove(s)} aria-label={`Delete ${s.fullName}`}>Delete</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {rows && !rows.length && <tr><td colSpan={8} className="center" style={{ padding: 24 }}>No staff accounts.</td></tr>}
            </tbody>
          </table>
        </TableScroll>
      </section>

      {edit && (
        <section className="panel" aria-labelledby="edit-title">
          <h2 className="section-title" id="edit-title">Edit {edit.fullName}</h2>
          {editErr && !Object.keys(ef).length && <div className="banner banner-error" role="alert">{editErr.message}</div>}
          <form className="form" noValidate onSubmit={(ev) => { ev.preventDefault(); void save({ fullName: edit.fullName, mobile: edit.mobile.trim(), role: edit.role, subAdminAccess: LEADERS.includes(edit.role) && edit.subAdminAccess, ...(PRM_ROLES.includes(edit.role) ? { prmPermissions: edit.prmPermissions } : {}) }, edit.id, `${edit.fullName} updated.`); }}>
            <div className="field"><label className="label" htmlFor="e-name">Full name</label>
              <input id="e-name" className="input" value={edit.fullName} onChange={(e) => setEdit({ ...edit, fullName: e.target.value })} />{ef.fullName && <span className="error">{ef.fullName}</span>}</div>
            <div className="field"><label className="label" htmlFor="e-mobile">Mobile{needsMobile(edit.role, edit.subAdminAccess) ? ' (used to sign in)' : ' (optional)'}</label>
              <input id="e-mobile" className="input" inputMode="numeric" value={edit.mobile} onChange={(e) => setEdit({ ...edit, mobile: e.target.value })} />{ef.mobile && <span className="error">{ef.mobile}</span>}</div>
            <div className="field"><label className="label" htmlFor="e-role">Role</label>
              <select id="e-role" className="input" value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value, prmPermissions: PRM_ROLES.includes(e.target.value) && !PRM_ROLES.includes(edit.role) ? PRM_SUGGESTED[e.target.value] : edit.prmPermissions })}>
                {MANAGED.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
              <RoleHelp role={edit.role} />
              <span className="help">Changing the role, Sub Admin access or PRM actions signs this person out so the new permissions apply.</span>{ef.role && <span className="error">{ef.role}</span>}</div>
            <SubAdminTick id="e-subadmin" role={edit.role} checked={edit.subAdminAccess} onChange={(v) => setEdit({ ...edit, subAdminAccess: v })} />
            <PrmActions id="e-prm" role={edit.role} value={edit.prmPermissions} onChange={(v) => setEdit({ ...edit, prmPermissions: v })} error={ef.prmPermissions} />
            {ef.subAdminAccess && <span className="error">{ef.subAdminAccess}</span>}
            <div style={{ display: 'flex', gap: 10 }}>
              <button className="btn btn-primary" type="submit" disabled={busy}>Save changes</button>
              <button className="btn btn-outline" type="button" onClick={() => setEdit(null)}>Cancel</button>
            </div>
          </form>
        </section>
      )}

      <section className="panel" aria-labelledby="new-title">
        <h2 className="section-title" id="new-title">Add a staff account</h2>
        {formErr && !Object.keys(f).length && <div className="banner banner-error" role="alert">{formErr.message}</div>}
        <form className="form" noValidate onSubmit={create} autoComplete="off">
          <div className="field"><label className="label" htmlFor="n-name">Full name</label>
            <input id="n-name" className="input" value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} />{f.fullName && <span className="error">{f.fullName}</span>}</div>
          <div className="field"><label className="label" htmlFor="n-email">Work email (used to sign in)</label>
            <input id="n-email" className="input" type="email" autoComplete="off" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />{f.email && <span className="error">{f.email}</span>}</div>
          <div className="field"><label className="label" htmlFor="n-mobile">Mobile{needsMobile(form.role, form.subAdminAccess) ? ' (used to sign in)' : ' (optional)'}</label>
            <input id="n-mobile" className="input" inputMode="numeric" value={form.mobile} onChange={(e) => setForm({ ...form, mobile: e.target.value })} />{f.mobile && <span className="error">{f.mobile}</span>}</div>
          <div className="field"><label className="label" htmlFor="n-role">Role</label>
            <select id="n-role" className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value, prmPermissions: PRM_SUGGESTED[e.target.value] ?? [] })}>
              {MANAGED.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select><RoleHelp role={form.role} />{f.role && <span className="error">{f.role}</span>}</div>
          <SubAdminTick id="n-subadmin" role={form.role} checked={form.subAdminAccess} onChange={(v) => setForm({ ...form, subAdminAccess: v })} />
          <PrmActions id="n-prm" role={form.role} value={form.prmPermissions} onChange={(v) => setForm({ ...form, prmPermissions: v })} error={f.prmPermissions} />
          {f.subAdminAccess && <span className="error">{f.subAdminAccess}</span>}
          <div className="field"><label className="label" htmlFor="n-password">Password</label>
            <input id="n-password" className="input" type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <span className="help">At least 12 characters. Best typed by the person themselves; they can change it later with Change password.</span>{f.password && <span className="error">{f.password}</span>}</div>
          <button className="btn btn-primary" type="submit" disabled={busy}>Create account</button>
        </form>
      </section>
    </>
  );
}

export default function Page() {
  return <AdminShell need="staff.manage">{() => <Staff />}</AdminShell>;
}
