'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { AdminShell } from '../../../components/AdminShell';
import { TableScroll } from '../../../components/TableScroll';
import { ApiCallError, api } from '../../../lib/api';
import { fmtDate } from '../../../lib/labels';

/**
 * Staff management (Admin only, permission staff.manage) on the existing API (Schema V1.2 §20.8).
 * Creates and edits MD, CEO, BDM and Reception accounts. Admin accounts are shown read-only here, so the First
 * Admin cannot be changed or locked out from this screen. Passwords live only in the form field until it is sent
 * (never logged, stored or shown again); the API applies the password policy and the authenticator rule per role.
 */
interface StaffRow {
  id: string; fullName: string; email: string; mobile: string | null; role: string; isActive: boolean;
  secondFactorRequired: boolean; secondFactorEnrolled: boolean; lastLoginAt: string | null;
}
const MANAGED = ['MD', 'CEO', 'BDM', 'RECEPTION'] as const;
const ROLE_LABEL: Record<string, string> = { ADMIN: 'Admin', MD: 'MD', CEO: 'CEO', BDM: 'BDM', RECEPTION: 'Reception' };
const blank = { fullName: '', email: '', mobile: '', role: 'MD', password: '' };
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
  const [edit, setEdit] = useState<{ id: string; fullName: string; mobile: string; role: string } | null>(null);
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
      } });
      setForm(blank); // clears the password from memory as well
      setToast(`${s.fullName} (${ROLE_LABEL[s.role]}) can now sign in at /staff/login${s.secondFactorRequired ? ' and will set up the authenticator app on first sign-in' : ''}.`);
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

  const f = formErr?.fields ?? {};
  const ef = editErr?.fields ?? {};
  return (
    <>
      <div><span className="label">Admin</span><h1 className="h1">Staff accounts</h1></div>
      <p className="body-sm">Create and manage sign-ins for MD, CEO, BDM and Reception. MD, CEO and BDM set up an authenticator app on their first sign-in. Admin accounts are not changed here.</p>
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
                  <td>{ROLE_LABEL[s.role] ?? s.role}</td>
                  <td>{s.isActive ? <span className="badge badge-ok">Active</span> : <span className="badge badge-neutral">Inactive</span>}</td>
                  <td>{authenticator(s)}</td>
                  <td>{s.lastLoginAt ? fmtDate(s.lastLoginAt) : 'Never'}</td>
                  <td>
                    {s.role === 'ADMIN' ? <span className="help">Admin</span> : (
                      <div style={{ display: 'flex', gap: 10 }}>
                        <button type="button" className="link" onClick={() => { setEditErr(null); setEdit({ id: s.id, fullName: s.fullName, mobile: tenDigits(s.mobile), role: s.role }); }} aria-label={`Edit ${s.fullName}`}>Edit</button>
                        <button type="button" className="link" disabled={busy}
                          onClick={() => {
                            if (s.isActive && !window.confirm(`Deactivate ${s.fullName}? They are signed out at once and cannot sign in until reactivated.`)) return;
                            void save({ isActive: !s.isActive }, s.id, `${s.fullName} is now ${s.isActive ? 'inactive' : 'active'}.`);
                          }}
                          aria-label={`${s.isActive ? 'Deactivate' : 'Activate'} ${s.fullName}`}>{s.isActive ? 'Deactivate' : 'Activate'}</button>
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
          <form className="form" noValidate onSubmit={(ev) => { ev.preventDefault(); void save({ fullName: edit.fullName, mobile: edit.mobile.trim(), role: edit.role }, edit.id, `${edit.fullName} updated.`); }}>
            <div className="field"><label className="label" htmlFor="e-name">Full name</label>
              <input id="e-name" className="input" value={edit.fullName} onChange={(e) => setEdit({ ...edit, fullName: e.target.value })} />{ef.fullName && <span className="error">{ef.fullName}</span>}</div>
            <div className="field"><label className="label" htmlFor="e-mobile">Mobile (optional)</label>
              <input id="e-mobile" className="input" inputMode="numeric" value={edit.mobile} onChange={(e) => setEdit({ ...edit, mobile: e.target.value })} />{ef.mobile && <span className="error">{ef.mobile}</span>}</div>
            <div className="field"><label className="label" htmlFor="e-role">Role</label>
              <select id="e-role" className="input" value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })}>
                {MANAGED.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
              <span className="help">Changing the role signs this person out so the new permissions apply.</span>{ef.role && <span className="error">{ef.role}</span>}</div>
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
          <div className="field"><label className="label" htmlFor="n-mobile">Mobile (optional)</label>
            <input id="n-mobile" className="input" inputMode="numeric" value={form.mobile} onChange={(e) => setForm({ ...form, mobile: e.target.value })} />{f.mobile && <span className="error">{f.mobile}</span>}</div>
          <div className="field"><label className="label" htmlFor="n-role">Role</label>
            <select id="n-role" className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              {MANAGED.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select>{f.role && <span className="error">{f.role}</span>}</div>
          <div className="field"><label className="label" htmlFor="n-password">Password</label>
            <input id="n-password" className="input" type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <span className="help">At least 12 characters. Best typed by the person themselves; there is no password change screen yet.</span>{f.password && <span className="error">{f.password}</span>}</div>
          <button className="btn btn-primary" type="submit" disabled={busy}>Create account</button>
        </form>
      </section>
    </>
  );
}

export default function Page() {
  return <AdminShell need="staff.manage">{() => <Staff />}</AdminShell>;
}
