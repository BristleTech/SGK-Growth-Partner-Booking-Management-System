/** Display labels from the approved lists (C35, PRD §06, V0.5 wording). */
export const GENDER: Record<string, string> = { MALE: 'Male', FEMALE: 'Female', OTHER: 'Other', PREFER_NOT_TO_SAY: 'Prefer not to say' };
export const KYC_DOCS: Array<[string, string]> = [
  ['AADHAAR', 'Aadhaar'],
  ['PAN', 'PAN'],
  ['DRIVING_LICENCE', 'Driving Licence'],
  ['VOTER_ID', 'Voter ID'],
];
/** Registration form V2 also stores the bank proof and signature with the KYC documents (not identity documents). */
export const KYC_DOC_LABEL: Record<string, string> = { ...Object.fromEntries(KYC_DOCS), BANK_PROOF: 'Bank proof (cheque / passbook / statement)', SIGNATURE: 'Signature' };
export const PARTNER_STATUS: Record<string, string> = { PENDING_ACTIVATION: 'Pending activation', ACTIVE: 'Active', REJECTED: 'Rejected', DEACTIVATED: 'Deactivated' };
export const KYC_STATUS: Record<string, string> = {
  SUBMITTED_AWAITING_REVIEW: 'Submitted · awaiting review',
  RESUBMITTED_AWAITING_REVIEW: 'Resubmitted · awaiting review',
  VERIFIED: 'Verified',
  REJECTED: 'Rejected',
};
export const DOC_STATUS: Record<string, string> = { UPLOADED: 'Uploaded', VERIFIED: 'Verified', REJECTED: 'Rejected' };

export function statusBadge(status: string): string {
  return status === 'ACTIVE' || status === 'VERIFIED' ? 'badge badge-ok' : status === 'REJECTED' ? 'badge badge-bad' : status === 'DEACTIVATED' ? 'badge badge-neutral' : 'badge badge-pending';
}

export const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

export const fmtSize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
