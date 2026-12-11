'use client';
import { ReactNode, useState } from 'react';
import { ApiCallError } from '../lib/api';
import { ExportFormat } from '../lib/report-export';

const FORMATS: Array<[ExportFormat, string, string]> = [
  ['PDF', 'PDF', 'For reading and printing'],
  ['EXCEL', 'Excel', 'Rows and numbers you can sort, filter and total'],
  ['WORD', 'Word', 'For editing into a document'],
];

/** "Export" pop-up shared by Reports and the Audit log: choose PDF, Excel or Word, then Download. */
export function ExportDialog({ title, children, note, onClose, onExport }: {
  title: string; children: ReactNode; note: string; onClose: () => void; onExport: (format: ExportFormat) => Promise<void>;
}) {
  const [format, setFormat] = useState<ExportFormat | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function download() {
    if (!format) return;
    setBusy(true);
    setError(null);
    try {
      await onExport(format);
      onClose();
    } catch (e) {
      const fields = e instanceof ApiCallError ? (e.details?.fields as Record<string, string> | undefined) : undefined;
      setError(fields ? Object.values(fields)[0] : e instanceof ApiCallError ? e.message : 'The file could not be created. Try again.');
      setBusy(false);
    }
  }
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="ex-title">
      <div className="modal">
        <h2 id="ex-title" className="section-title">{title}</h2>
        <div className="body-sm">{children}</div>
        <div className="choices" role="radiogroup" aria-label="File type">
          {FORMATS.map(([f, l, hint]) => (
            <button type="button" key={f} role="radio" aria-checked={format === f} className={`choice${format === f ? ' on' : ''}`} disabled={busy}
              onClick={() => { setFormat(f); setError(null); }}>
              {l}<small className="help" style={{ display: 'block', fontWeight: 500 }}>{hint}</small>
            </button>
          ))}
        </div>
        <div className="banner" style={{ background: '#FDF3D3', color: '#8A5E00' }}>{note}</div>
        {error && <span className="error" role="alert">{error}</span>}
        <div className="row">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!format || busy} onClick={download}>{busy ? 'Preparing…' : 'Download'}</button>
        </div>
      </div>
    </div>
  );
}
