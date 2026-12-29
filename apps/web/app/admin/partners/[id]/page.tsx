'use client';
import { PageLoading } from '../../../../components/PageLoading';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { AdminShell } from '../../../../components/AdminShell';
import { api, ApiCallError } from '../../../../lib/api';
import { DOC_STATUS, GENDER, KYC_DOC_LABEL, KYC_STATUS, PARTNER_STATUS, fmtDate, fmtSize, statusBadge } from '../../../../lib/labels';
import { BackLink } from '../../../../components/BackLink';

interface Doc { id: string; documentType: string; originalFilename: string; mimeType: string; sizeBytes: number; status: string; uploadedAt: string }
interface Detail {
  id: string; gpId: string | null; nextGpNumber: number | null; fullName: string; mobile: string; email: string; age: number; gender: string;
  categoryLabel: string; categoryOther: string | null; company: string | null; designation: string | null; location: string | null;
  status: string; kycStatus: string; registeredAt: string; activatedAt: string | null; rejectionReason: string | null;
  deactivatedAt: string | null; deactivationReason: string | null; openWork: string[];
  profileImageUrl: string | null; kycDocuments: Doc[]; registration: Registration | null;
  history: Array<{ at: string; action: string; actorType: string; actorRole: string | null; metadata: Record<string, unknown> }>;
}
interface Reason { code: string; label: string }
/** Registration form V2 details (partners registered from Dec 2026). */
interface Registration {
  fatherName: string; dateOfBirth: string; altMobile: string | null; address: string; city: string; district: string; state: string; pinCode: string;
  linkedin: string | null; website: string | null; qualification: string; organisation: string; designation: string; industry: string; experience: string; reference: string | null;
  panNumber: string; aadhaarLast4: string; nomineeName: string; nomineeRelation: string; nomineeMobile: string;
  termsAcceptedAt: string; ndaAcceptedAt: string; bankDeclaredAt: string; declaredAt: string; agreementVersion: string;
}
const mob = (m: string | null) => (m ? `+91 ${m.replace(/^\+91/, '')}` : null);
const dob = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

const IDENTITY = ['AADHAAR', 'PAN', 'DRIVING_LICENCE', 'VOTER_ID'];
const HISTORY: Record<string, string> = {
  PARTNER_REGISTERED: 'Registered with OTP · KYC submitted',
  KYC_UPLOADED: 'Document uploaded',
  KYC_REPLACED: 'KYC document replaced',
  KYC_REMOVED: 'KYC document removed',
  KYC_ACCESSED: 'KYC document viewed',
  PARTNER_ACTIVATED: 'KYC verified · account activated',
  PARTNER_REJECTED: 'Registration rejected',
  PARTNER_RESUBMITTED: 'Details corrected and resubmitted',
  PROFILE_UPDATED: 'Professional details updated',
  PARTNER_DEACTIVATED: 'Account deactivated',
  PARTNER_REACTIVATED: 'Account reactivated',
  PARTNER_MOVED_TO_BIN: 'Deleted (moved to the recycle bin)',
  PARTNER_RESTORED: 'Restored from the recycle bin',
};

function PartnerDetail({ canKyc, canActivate, canReject }: { canKyc: boolean; canActivate: boolean; canReject: boolean }) {
  const { id } = useParams<{ id: string }>();
  const [p, setP] = useState<Detail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [modal, setModal] = useState<null | 'activate' | 'reject' | 'deactivate' | 'reactivate' | { doc: Doc; url: string }>(null);
  const [checked, setChecked] = useState(false);
  const [gpNumber, setGpNumber] = useState('');
  const [reasons, setReasons] = useState<Reason[]>([]);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const load = useCallback(() => api<Detail>(`/admin/growth-partners/${id}`).then(setP).catch(() => setNotFound(true)), [id]);
  useEffect(() => {
    load();
  }, [load]);

  async function view(doc: Doc) {
    try {
      const r = await api<{ url: string }>(`/admin/growth-partners/${id}/kyc/${doc.id}/url`);
      setModal({ doc, url: r.url });
      load();
    } catch (e) {
      setToast(e instanceof ApiCallError ? e.message : 'Could not open the document.');
    }
  }

  async function openReject() {
    setError(null);
    setReason('');
    setNote('');
    if (!reasons.length) setReasons(await api<Reason[]>('/reference-options/KYC_REJECTION_REASON'));
    setModal('reject');
  }

  async function act(kind: 'activate' | 'reject' | 'deactivate' | 'reactivate') {
    setError(null);
    try {
      if (kind === 'deactivate') {
        await api(`/admin/growth-partners/${id}/deactivate`, { method: 'POST', body: { reason: note } });
        setToast('Account deactivated. The partner is signed out and cannot sign in.');
      } else if (kind === 'reactivate') {
        await api(`/admin/growth-partners/${id}/reactivate`, { method: 'POST', body: { note } });
        setToast('Account active again. The partner can sign in.');
      } else if (kind === 'activate') {
        await api(`/admin/growth-partners/${id}/activate`, { method: 'POST', body: { checked, gpNumber: gpNumber.trim() || undefined } });
        setToast('Account activated. The partner can now book cabins once booking opens.');
      } else {
        await api(`/admin/growth-partners/${id}/reject`, { method: 'POST', body: { reasonCode: reason, note } });
        setToast('Registration rejected. The applicant sees the reason when they log in.');
      }
      setModal(null);
      setChecked(false);
      load();
    } catch (e) {
      setError(e instanceof ApiCallError ? e.message : 'Something went wrong.');
    }
  }

  if (notFound) return <div className="panel"><h1 className="h1">Growth Partner not found</h1><Link className="link" href="/admin/partners">Growth Partners</Link></div>;
  if (!p) return <PageLoading />;
  const dl = (l: string, v: React.ReactNode) => <div><dt>{l}</dt><dd>{v || <span className="help">Not added yet</span>}</dd></div>;

  return (
    <>
      <BackLink fallback="/admin/partners">Back</BackLink>
      {toast && <div className="banner banner-info" role="status">{toast}</div>}
      <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        {p.profileImageUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="passport" src={p.profileImageUrl} alt="" />
        )}
        <div style={{ display: 'grid', gap: 4 }}>
          <h1 className="h1">{p.fullName}</h1>
          <span className="help">{p.gpId ?? 'No GP ID yet'} · registered {fmtDate(p.registeredAt)}</span>
        </div>
        <span className={statusBadge(p.status)}>{PARTNER_STATUS[p.status]}</span>
      </div>
      <div className="cols">
        <div style={{ display: 'grid', gap: 18, minWidth: 0 }}>
          <section className="panel">
            <h2 className="section-title">Profile</h2>
            <dl className="kvs">
              {dl('Full name', p.fullName)}
              {dl('Mobile', `+91 ${p.mobile.replace(/^\+91/, '')}`)}
              {dl('Email', p.email)}
              {dl('Age', p.age)}
              {dl('Gender', GENDER[p.gender])}
              {dl('Category', p.categoryOther ? `Others · ${p.categoryOther}` : p.categoryLabel)}
              {dl('Company / organization', p.company)}
              {dl('Designation', p.designation)}
              {dl('Location / address', p.location)}
              {dl('Growth Partner ID', p.gpId ?? 'Issued on activation')}
              {dl('Activation status', PARTNER_STATUS[p.status])}
            </dl>
          </section>
          {p.registration && (() => {
            const r = p.registration;
            return (
              <section className="panel">
                <h2 className="section-title">Registration details</h2>
                <dl className="kvs">
                  {dl("Father's name", r.fatherName)}
                  {dl('Date of birth', dob(r.dateOfBirth))}
                  {dl('Alternate mobile', mob(r.altMobile))}
                  {dl('Address', `${r.address}, ${r.city}, ${r.district}, ${r.state} ${r.pinCode}`)}
                  {dl('Qualification', r.qualification)}
                  {dl('Organisation', r.organisation)}
                  {dl('Designation', r.designation)}
                  {dl('Industry', r.industry)}
                  {dl('Experience', r.experience)}
                  {dl('Referred by', r.reference)}
                  {dl('LinkedIn', r.linkedin)}
                  {dl('Website', r.website)}
                  {dl('PAN number', r.panNumber)}
                  {dl('Aadhaar (last 4 digits)', `XXXX XXXX ${r.aadhaarLast4}`)}
                  {dl('Nominee', `${r.nomineeName} (${r.nomineeRelation}) · ${mob(r.nomineeMobile)}`)}
                  {dl('Terms of Engagement', `Accepted ${fmtDate(r.termsAcceptedAt)}`)}
                  {dl('Non-disclosure agreement', `Accepted ${fmtDate(r.ndaAcceptedAt)}`)}
                  {dl('Bank account declaration', `Ticked ${fmtDate(r.bankDeclaredAt)}`)}
                  {dl('Declaration of true information', `Ticked ${fmtDate(r.declaredAt)}`)}
                </dl>
              </section>
            );
          })()}
          <section className="panel">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <h2 className="section-title">KYC documents</h2>
              <span className="badge badge-neutral">{p.kycDocuments.filter((d) => IDENTITY.includes(d.documentType)).length} identity · {KYC_STATUS[p.kycStatus]}</span>
            </div>
            <ul className="kyc">
              {p.kycDocuments.map((d) => (
                <li key={d.id}>
                  <div className="name">
                    <b>{KYC_DOC_LABEL[d.documentType]}</b>
                    <span className="file">{d.originalFilename} · {fmtSize(d.sizeBytes)}</span>
                  </div>
                  <div className="actions">
                    <span className={statusBadge(d.status)}>{DOC_STATUS[d.status]}</span>
                    {canKyc && <button className="btn btn-outline btn-sm" onClick={() => view(d)} aria-label={`View ${KYC_DOC_LABEL[d.documentType]}`}>View</button>}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>
        <div style={{ display: 'grid', gap: 18 }}>
          <section className="panel">
            {p.status === 'PENDING_ACTIVATION' ? (
              <>
                {canActivate && <button className="btn btn-primary" onClick={() => { setError(null); setChecked(false); setGpNumber(p.nextGpNumber ? String(p.nextGpNumber) : ''); setModal('activate'); }}>Activate account</button>}
                {canReject && <button className="btn btn-ghost" style={{ color: '#C40D0D' }} onClick={openReject}>Reject registration</button>}
              </>
            ) : p.status === 'REJECTED' ? (
              <div className="banner banner-error"><b>Rejected:</b> {p.rejectionReason}. The applicant can update and resubmit.</div>
            ) : p.status === 'DEACTIVATED' ? (
              <>
                <div className="banner banner-error"><b>Deactivated</b> {p.deactivatedAt && fmtDate(p.deactivatedAt)}: {p.deactivationReason}. The partner cannot sign in.</div>
                {canActivate && <button className="btn btn-outline" onClick={() => { setError(null); setNote(''); setModal('reactivate'); }}>Reactivate account</button>}
              </>
            ) : (
              <>
                <div className="banner banner-info">Active since {p.activatedAt && fmtDate(p.activatedAt)}.</div>
                {canActivate && (p.openWork.length === 0 ? (
                  <button className="btn btn-ghost" style={{ color: '#C40D0D' }} onClick={() => { setError(null); setNote(''); setModal('deactivate'); }}>Deactivate account</button>
                ) : (
                  <div className="deact-wait">
                    <button className="btn btn-ghost" disabled aria-describedby="deact-why">Deactivate account</button>
                    <div id="deact-why" className="help">
                      Available once everything is finished:
                      <ul>{p.openWork.map((w) => <li key={w}>{w}</li>)}</ul>
                    </div>
                  </div>
                ))}
              </>
            )}
          </section>
          <section className="panel">
            <h2 className="section-title">History</h2>
            <ul className="history">
              {p.history.map((h, i) => (
                <li key={i}>
                  <time>{fmtDate(h.at)} · {h.actorType === 'STAFF' ? h.actorRole ?? 'Staff' : 'Growth Partner'}</time>
                  {HISTORY[h.action] ?? h.action}
                  {typeof h.metadata?.documentType === 'string' && ` · ${KYC_DOC_LABEL[h.metadata.documentType] ?? ''}`}
                  {(h.action === 'PARTNER_REJECTED' || h.action === 'PARTNER_DEACTIVATED') && typeof h.metadata?.reason === 'string' && ` · ${h.metadata.reason}`}
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>

      {modal === 'activate' && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="m-title">
          <div className="modal">
            <h2 id="m-title" className="section-title">Activate this Growth Partner?</h2>
            <p className="body-sm">{p.fullName} · {p.categoryOther ? `Others · ${p.categoryOther}` : p.categoryLabel}</p>
            <ul className="checks">
              <li><b>Profile complete</b><small>Name, mobile, email, age, gender, category</small></li>
              <li><b>Profile picture</b><small>{p.profileImageUrl ? 'On file' : 'Missing'}</small></li>
              <li><b>KYC · {p.kycDocuments.length} documents</b><small>{p.kycDocuments.map((d) => KYC_DOC_LABEL[d.documentType]).join(', ')}</small></li>
            </ul>
            <div className="field">
              <label className="label" htmlFor="gp-number">GP ID number</label>
              <input id="gp-number" className="input" inputMode="numeric" maxLength={6} value={gpNumber}
                onChange={(e) => setGpNumber(e.target.value.replace(/\D/g, ''))} />
              <span className="help">
                {gpNumber ? `This partner becomes SGP-GP-${gpNumber.padStart(6, '0')}.` : 'Left empty, the next free number is used.'}
                {' '}Change it to give this partner a particular number; a number already in use is refused.
              </span>
            </div>
            <label className="check">
              <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
              <span>I have checked the profile picture and identity documents</span>
            </label>
            {error && <span className="error" role="alert">{error}</span>}
            <div className="row">
              <button className="btn btn-ghost" onClick={() => setModal(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={() => act('activate')}>Activate account</button>
            </div>
          </div>
        </div>
      )}

      {modal === 'reject' && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="r-title">
          <div className="modal">
            <h2 id="r-title" className="section-title">Reject this registration?</h2>
            <p className="body-sm">{p.fullName}</p>
            <span className="label">Reason (required, shown to the applicant)</span>
            <div className="radios">
              {reasons.map((r) => (
                <label key={r.code}><input type="radio" name="reason" value={r.code} checked={reason === r.code} onChange={() => setReason(r.code)} />{r.label}</label>
              ))}
            </div>
            <label className="label" htmlFor="r-note">Details for the applicant</label>
            <textarea id="r-note" className="input" placeholder="e.g. PAN image is blurred; please upload a clear copy" value={note} onChange={(e) => setNote(e.target.value)} />
            <p className="body-sm">The applicant can update their details and resubmit.</p>
            {error && <span className="error" role="alert">{error}</span>}
            <div className="row">
              <button className="btn btn-ghost" onClick={() => setModal(null)}>Cancel</button>
              <button className="btn btn-danger" onClick={() => act('reject')}>Reject registration</button>
            </div>
          </div>
        </div>
      )}

      {(modal === 'deactivate' || modal === 'reactivate') && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="d-title">
          <div className="modal">
            <h2 id="d-title" className="section-title">{modal === 'deactivate' ? 'Deactivate this Growth Partner?' : 'Reactivate this Growth Partner?'}</h2>
            <p className="body-sm">{p.fullName}{p.gpId ? ` · ${p.gpId}` : ''}</p>
            {modal === 'deactivate' ? (
              <>
                <ul className="checks">
                  <li className="is-ok"><span>✓ No cabin booking open</span></li>
                  <li className="is-ok"><span>✓ Every PRM project closed and commission paid</span></li>
                  <li className="is-ok"><span>✓ Every investment return paid</span></li>
                </ul>
                <p className="body-sm">The partner is signed out at once and cannot sign in, book a cabin or send a project. Their records stay. You can reactivate later.</p>
                <label className="label" htmlFor="d-note">Reason (required, kept in the history)</label>
              </>
            ) : <label className="label" htmlFor="d-note">Note (optional)</label>}
            <textarea id="d-note" className="input" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder={modal === 'deactivate' ? 'e.g. Partner asked to close the account' : ''} />
            {error && <span className="error" role="alert">{error}</span>}
            <div className="row">
              <button className="btn btn-ghost" onClick={() => setModal(null)}>Cancel</button>
              {modal === 'deactivate'
                ? <button className="btn btn-danger" disabled={!note.trim()} onClick={() => act('deactivate')}>Deactivate account</button>
                : <button className="btn btn-primary" onClick={() => act('reactivate')}>Reactivate account</button>}
            </div>
          </div>
        </div>
      )}

      {modal && typeof modal === 'object' && (
        <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="v-title" onClick={() => setModal(null)}>
          <div className="modal viewer" onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
            <h2 id="v-title" className="section-title">{KYC_DOC_LABEL[modal.doc.documentType]}</h2>
            {modal.doc.mimeType === 'application/pdf' ? (
              <iframe className="viewer-frame" src={`${modal.url}#toolbar=0`} title={KYC_DOC_LABEL[modal.doc.documentType]} />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img className="viewer-img" src={modal.url} alt={KYC_DOC_LABEL[modal.doc.documentType]} draggable={false} />
            )}
            <p className="help">View only. This link expires in 5 minutes and every view is recorded.</p>
            <div className="row"><button className="btn btn-outline" onClick={() => setModal(null)}>Close</button></div>
          </div>
        </div>
      )}
    </>
  );
}

export default function Page() {
  return (
    <AdminShell need="partner.view">
      {(me) => (
        <PartnerDetail
          canKyc={me.permissions.includes('kyc.view')}
          canActivate={me.permissions.includes('partner.activate')}
          canReject={me.permissions.includes('partner.reject')}
        />
      )}
    </AdminShell>
  );
}
