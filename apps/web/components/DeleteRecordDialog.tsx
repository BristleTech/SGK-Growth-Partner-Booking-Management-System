'use client';
import { useState } from 'react';
import { ApiCallError, api } from '../lib/api';

export interface DeleteTarget { kind: 'partner' | 'guest'; id: string; name: string; detail: string }

/** "Delete this Growth Partner / guest?" — moves the record to the recycle bin for 7 days (Admin only). */
export function DeleteRecordDialog({ target, onClose, onDeleted }: { target: DeleteTarget; onClose: () => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const partner = target.kind === 'partner';

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api(`/admin/${partner ? 'growth-partners' : 'guests'}/${target.id}`, { method: 'DELETE' });
      onDeleted();
    } catch (e) {
      setError(e instanceof ApiCallError ? e.message : 'Something went wrong.');
      setBusy(false);
    }
  }

  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="del-title">
      <div className="modal">
        <h2 id="del-title" className="section-title">{partner ? 'Delete this Growth Partner?' : 'Delete this guest?'}</h2>
        <p className="body-sm"><b>{target.name}</b> · {target.detail}</p>
        <p className="body-sm">
          {partner ? 'They are signed out at once and cannot sign in. ' : ''}
          The record moves to the recycle bin. You can restore it for 7 days; after that the details are erased for good. Past bookings are kept without the name.
        </p>
        {error && <span className="error" role="alert">{error}</span>}
        <div className="row">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void remove()}>Delete</button>
        </div>
      </div>
    </div>
  );
}
