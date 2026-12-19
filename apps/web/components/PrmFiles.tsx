'use client';
import { useEffect, useState } from 'react';
import { ApiCallError, api } from '../lib/api';
import { DealFile, FILE_LABEL, LAND_DOC_LABEL, fmtBytes, mapsLink } from '../lib/prm-gpl';
import { fmtDate } from '../lib/labels';

/** Opens a PRM file in a view-only window (5-minute link; Aadhaar and KYC openings are recorded). */
export function FileViewer({ file, onClose }: { file: { id: string; name: string; label: string }; onClose: () => void }) {
  const [state, setState] = useState<{ url: string; mime: string } | { error: string } | null>(null);
  useEffect(() => {
    api<{ url: string; mimeType: string }>(`/prm/files/${file.id}/url`)
      .then((r) => setState({ url: r.url, mime: r.mimeType }))
      .catch((e) => setState({ error: e instanceof ApiCallError && e.status === 403 ? 'You cannot open this file.' : 'Could not open the file. Try again.' }));
  }, [file.id]);
  const word = state && 'mime' in state && /word|msword/.test(state.mime);
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="fv-title" onClick={onClose}>
      <div className="modal viewer" onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
        <h2 id="fv-title" className="section-title">{file.label} <span className="help">{file.name}</span></h2>
        {state && 'error' in state && <div className="banner banner-error" role="alert">{state.error}</div>}
        {state && 'url' in state && state.url && (
          state.mime === 'application/pdf' ? <iframe className="viewer-frame" src={`${state.url}#toolbar=0`} title={file.label} />
            : word ? <p className="body-sm">Word files cannot be shown here. <a className="link" href={state.url} target="_blank" rel="noreferrer">Download to view</a></p>
            // eslint-disable-next-line @next/next/no-img-element
            : <img className="viewer-img" src={state.url} alt={file.label} draggable={false} />
        )}
        <div className="row"><button className="btn btn-outline" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

/** The masked Aadhaar card everyone without "Verify KYC" sees instead of the image. */
export function MaskedAadhaar({ last4 }: { last4: string | null }) {
  return <span className="prm-aadhaar" aria-label={`Aadhaar ending ${last4 ?? ''}`}>XXXX XXXX {last4 ?? '••••'}</span>;
}

/** One file row: name, size, camera details for site photo / selfie, and Open (if allowed). */
export function FileLine({ f, onOpen, extra }: { f: DealFile; onOpen: (f: DealFile) => void; extra?: React.ReactNode }) {
  const label = f.kind === 'LAND_DOCUMENT' && f.docType ? LAND_DOC_LABEL[f.docType] ?? FILE_LABEL[f.kind] : FILE_LABEL[f.kind] ?? f.kind;
  return (
    <li>
      <div className="name">
        <b>{label}</b>
        <span className="file">{f.name} · {fmtBytes(f.sizeBytes)}</span>
        {f.kind === 'OWNER_AADHAAR' && <MaskedAadhaar last4={f.aadhaarLast4} />}
        {(f.kind === 'SITE_PHOTO' || f.kind === 'SELFIE') && (
          <span className="file">
            <span className={`badge ${f.isLive ? 'badge-ok' : 'badge-pending'}`}>{f.isLive ? 'Live camera' : 'From gallery — not live'}</span>{' '}
            {f.capturedAt ? `Taken ${fmtDate(f.capturedAt)} ${new Date(f.capturedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}` : 'No camera time'}
            {f.latitude !== null && f.longitude !== null ? (
              <> · <a className="link" href={mapsLink(f.latitude, f.longitude)} target="_blank" rel="noreferrer">GPS ±{f.accuracyM ?? '?'} m</a></>
            ) : ' · No GPS'}
            {f.distanceFromPinM !== null && <> · <b>{f.distanceFromPinM < 1000 ? `${f.distanceFromPinM} m` : `${(f.distanceFromPinM / 1000).toFixed(1)} km`} from the map pin</b></>}
          </span>
        )}
      </div>
      <div className="actions">
        {extra}
        {f.canOpen ? <button className="btn btn-outline btn-sm" onClick={() => onOpen(f)}>{f.kind === 'OWNER_AADHAAR' ? 'Open full Aadhaar' : 'Open'}</button>
          : <span className="help">{f.kind === 'OWNER_AADHAAR' ? 'Masked' : 'View not allowed'}</span>}
      </div>
    </li>
  );
}
