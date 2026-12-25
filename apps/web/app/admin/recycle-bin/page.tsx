'use client';
import { useCallback, useEffect, useState } from 'react';
import { AdminShell } from '../../../components/AdminShell';
import { TableScroll } from '../../../components/TableScroll';
import { ApiCallError, api } from '../../../lib/api';
import { fmtDate } from '../../../lib/labels';

interface Item { kind: 'partner' | 'guest'; id: string; name: string; mobile: string; gpId: string | null; deletedAt: string; deletedBy: string | null; removedAt: string }

const timeLeft = (iso: string) => {
  const hours = Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 3_600_000));
  const n = hours > 24 ? Math.ceil(hours / 24) : hours;
  return `${n} ${hours > 24 ? 'day' : 'hour'}${n === 1 ? '' : 's'} left`;
};

/** Growth Partners and guests that Admin deleted in the last 7 days, with Restore. */
function RecycleBin() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => api<{ items: Item[] }>('/admin/recycle-bin').then((r) => setItems(r.items)).catch(() => setError('Could not load the recycle bin.')), []);
  useEffect(() => { void load(); }, [load]);

  async function restore(x: Item) {
    setNotice(null);
    setError(null);
    try {
      await api(`/admin/recycle-bin/${x.kind}/${x.id}/restore`, { method: 'POST' });
      setNotice(`${x.name} is restored.`);
    } catch (e) {
      setError(e instanceof ApiCallError && e.status !== 404 ? e.message : 'This record is no longer in the recycle bin.');
    }
    void load();
  }

  return (
    <>
      <div><span className="label">Admin</span><h1 className="h1">Recycle bin</h1></div>
      <p className="body-sm">Deleted Growth Partners and guests stay here for 7 days. After that their details are erased for good.</p>
      {notice && <div className="banner banner-info" role="status">{notice}</div>}
      {error && <div className="banner banner-error" role="alert">{error}</div>}
      <section className="panel">
        <TableScroll label="Recycle bin">
          <table className="list">
            <thead><tr><th>Name</th><th>Type</th><th>Mobile</th><th>GP ID</th><th>Deleted</th><th>Erased on</th><th /></tr></thead>
            <tbody>
              {items?.map((x) => (
                <tr key={x.id}>
                  <td><b>{x.name}</b></td>
                  <td>{x.kind === 'partner' ? 'Growth Partner' : 'Guest'}</td>
                  <td>+91 {x.mobile.replace(/^\+91/, '')}</td>
                  <td>{x.gpId ?? '—'}</td>
                  <td>{fmtDate(x.deletedAt)}{x.deletedBy && <span className="help"> by {x.deletedBy}</span>}</td>
                  <td>{fmtDate(x.removedAt)} <span className="badge badge-pending">{timeLeft(x.removedAt)}</span></td>
                  <td><button type="button" className="btn btn-outline btn-sm" onClick={() => void restore(x)} aria-label={`Restore ${x.name}`}>Restore</button></td>
                </tr>
              ))}
              {items && !items.length && <tr><td colSpan={7} className="center" style={{ padding: 32 }}>The recycle bin is empty.</td></tr>}
            </tbody>
          </table>
        </TableScroll>
      </section>
    </>
  );
}

export default function Page() {
  return <AdminShell need="records.delete">{() => <RecycleBin />}</AdminShell>;
}
