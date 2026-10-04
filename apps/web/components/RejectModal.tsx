'use client';
import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Reason } from '../lib/workflow';

/** V0.5 "Reject this request?": one of the 4 approved reasons (P6-2); "Other" needs a message. */
export function RejectModal({ line, error, onCancel, onConfirm }: { line: string; error: string | null; onCancel: () => void; onConfirm: (code: string, message: string) => void }) {
  const [reasons, setReasons] = useState<Reason[]>([]);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    api<Reason[]>('/reference-options/REJECTION_REASON').then(setReasons).catch(() => undefined);
  }, []);
  const needs = reasons.find((r) => r.code === code)?.requiresText;
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="rj-title">
      <div className="modal">
        <h2 id="rj-title" className="section-title">Reject this request?</h2>
        <p className="body-sm">{line}</p>
        <span className="label">Reason (required)</span>
        <div className="radios">{reasons.map((r) => <label key={r.code}><input type="radio" name="reason" checked={code === r.code} onChange={() => setCode(r.code)} />{r.label}</label>)}</div>
        <label className="label" htmlFor="rj-msg">Message to the partner{needs ? <em aria-hidden="true">*</em> : ' (optional)'}</label>
        <textarea id="rj-msg" className="input" maxLength={500} value={message} onChange={(e) => setMessage(e.target.value)} />
        {error && <span className="error" role="alert">{error}</span>}
        <div className="row">
          <button className="btn btn-ghost" onClick={onCancel}>Cancel</button>
          <button className="btn btn-danger" disabled={!code} onClick={() => onConfirm(code, message)}>Reject request</button>
        </div>
      </div>
    </div>
  );
}

/** V0.5 "Cancel booking" (P7-6 = A): one of the 4 approved reasons; "Other" needs a message. */
export function CancelModal({ line, error, onCancel, onConfirm }: { line: string; error: string | null; onCancel: () => void; onConfirm: (code: string, message: string) => void }) {
  const [reasons, setReasons] = useState<Reason[]>([]);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    api<Reason[]>('/reference-options/CANCELLATION_REASON').then(setReasons).catch(() => undefined);
  }, []);
  const needs = reasons.find((r) => r.code === code)?.requiresText;
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="cx-title">
      <div className="modal">
        <h2 id="cx-title" className="section-title">Cancel this booking?</h2>
        <p className="body-sm">{line} will be released for other Growth Partners.</p>
        <span className="label">Reason (required)</span>
        <div className="radios">{reasons.map((r) => <label key={r.code}><input type="radio" name="cxreason" checked={code === r.code} onChange={() => setCode(r.code)} />{r.label}</label>)}</div>
        <label className="label" htmlFor="cx-msg">Message to the partner{needs ? <em aria-hidden="true">*</em> : ' (optional)'}</label>
        <textarea id="cx-msg" className="input" maxLength={500} value={message} onChange={(e) => setMessage(e.target.value)} />
        {error && <span className="error" role="alert">{error}</span>}
        <div className="row">
          <button className="btn btn-ghost" onClick={onCancel}>Keep booking</button>
          <button className="btn btn-danger" disabled={!code} onClick={() => onConfirm(code, message)}>Cancel booking</button>
        </div>
      </div>
    </div>
  );
}
