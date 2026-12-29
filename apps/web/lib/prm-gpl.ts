/** GP PRM Phase 2: the GPL land-deal form and deal screens (types, labels, amount in words, upload with progress). */
import { ApiCallError, csrfToken } from './api';
import { DealStatus, DealType, PartnerGroup } from './prm';
import type { Investment, PartnerClosing, StaffClosing } from './prm-closing';

export type FileKind =
  | 'LAND_DOCUMENT' | 'OWNER_PHOTO' | 'OWNER_AADHAAR' | 'OWNER_PAN' | 'SITE_PHOTO' | 'SELFIE' | 'REVIEW_ATTACHMENT'
  | 'CO_INVESTOR_PHOTO' | 'CO_INVESTOR_AADHAAR' | 'CO_INVESTOR_PAN' | 'NOMINEE_PHOTO' | 'NOMINEE_AADHAAR' | 'NOMINEE_PAN' | 'RECEIPT' | 'REGISTRATION_DOCUMENT' | 'AGREEMENT' | 'PROJECT_DOCUMENT';

export interface DealFile {
  id: string; kind: FileKind; name: string; sizeBytes: number; mimeType: string; aadhaarLast4: string | null;
  capturedAt: string | null; latitude: number | null; longitude: number | null; accuracyM: number | null; isLive: boolean | null;
  distanceFromPinM: number | null; uploadedAt: string; canOpen: boolean; docType?: LandDocType | null;
}

/** The boxes on the land documents step; files without a type show under Other. */
export type LandDocType = 'RTC' | 'SALE_DEED' | 'EC' | 'SKETCH' | 'OTHER';
export const LAND_DOC_TYPES: Array<[LandDocType, string]> = [['RTC', 'RTC / Pahani'], ['SALE_DEED', 'Sale deed'], ['EC', 'EC (Encumbrance certificate)'], ['SKETCH', 'Sketch copy'], ['OTHER', 'Other documents']];
export const LAND_DOC_LABEL: Record<string, string> = Object.fromEntries(LAND_DOC_TYPES);

export interface Land {
  projectStage: string | null; sizeValue: number | null; sizeUnit: string | null; askingPrice: number | null; govtValue: number | null;
  dealKind: string | null; latitude: number | null; longitude: number | null; address: string | null; surveyDetails: string | null;
}
export interface Owner { name: string | null; mobile: string | null; email?: string | null; gender: string | null; panNumber: string | null; consent: boolean }
export type KycItem = 'PHOTO' | 'AADHAAR' | 'PAN';
export interface KycState { status: 'VERIFIED' | 'REJECTED' | 'PENDING' | 'MISSING'; note: string | null; checkedBy?: string | null; checkedAt?: string | null }
export type LegalItem = 'TITLE_CLEAR' | 'NO_ENCUMBRANCE' | 'LAND_USE' | 'OWNER_IDENTITY';
export interface LegalState { item: LegalItem; verified: boolean; note?: string | null; checkedBy?: string | null; checkedAt?: string | null }

export interface PartnerDeal {
  id: string; dealCode: string | null; dealType: DealType; title: string; status: DealStatus; group: PartnerGroup;
  editable: boolean; canWithdraw: boolean; canDelete: boolean; whatsappUpdates: boolean; submittedAt: string | null;
  land: Land; owner: Owner; files: DealFile[]; kyc: Record<KycItem, KycState>; legal: LegalState[];
  changeRequest: { comment: string; at: string; attachmentId: string | null } | null;
  timeline: Array<{ event: string; toStatus: DealStatus | null; comment: string | null; attachmentId: string | null; at: string; by: string }>;
  commission: { ratePercent: number; amount: number } | null;
  price: PriceState | null;
}
/** GPL: the partner's asking price, SGK's accepted price (agreed in person) and the landowner's acceptance by email code. */
export interface PriceState { asking: number | null; accepted: number | null; note: string | null; enteredAt: string | null; landownerAcceptedAt: string | null; open: boolean }
export type PartnerDealFull = PartnerDeal & PartnerClosing & { investment: Investment | null };

export interface StaffDeal {
  id: string; dealCode: string; dealType: DealType; title: string; status: DealStatus; statusLabel: string; submittedAt: string | null; statusChangedAt: string;
  land: Land; owner: Owner; partner: { id: string; name: string; gpId: string | null; mobile: string; email: string; location: string | null; dealsSent: number };
  files: DealFile[]; kyc: Record<KycItem, KycState>; legal: LegalState[]; legalNote: string | null;
  duplicates: Array<{ dealId: string; dealCode: string; matched: string[] }>;
  commission: { ratePercent: number; amount: number } | null;
  readiness: { internalApproved: boolean; kycVerified: boolean; legalComplete?: boolean; noDuplicate?: boolean };
  history: Array<{ event: string; fromStatus: DealStatus | null; toStatus: DealStatus | null; comment: string | null; attachmentId: string | null; partnerVisible: boolean; by: string; byType: string; at: string }>;
  price: PriceState | null;
  can: { verifyKyc: boolean; internalDecision: boolean; legal: boolean; setPrice: boolean; coordinate: boolean };
}
export type StaffDealFull = StaffDeal & StaffClosing & { investment: Investment | null };

export interface FormOptions {
  projectStages: string[]; dealTypes: string[]; landDocMaxBytes: number; landDocMaxFiles: number; kycMaxBytes: number;
  slabs: Array<{ dealType: DealType; minAmount: number; maxAmount: number | null; ratePercent: number }>;
}

export const SIZE_UNITS: Array<[string, string]> = [
  ['ACRES', 'Acres'], ['GUNTAS', 'Guntas'], ['CENTS', 'Cents'], ['SQ_FT', 'Sq ft'], ['SQ_YD', 'Sq yd'], ['HECTARES', 'Hectares'],
];
export const unitLabel = (u: string | null) => SIZE_UNITS.find(([k]) => k === u)?.[1] ?? '';
export const GENDERS: Array<[string, string]> = [['MALE', 'Male'], ['FEMALE', 'Female'], ['OTHER', 'Other']];

export const FILE_LABEL: Record<string, string> = {
  LAND_DOCUMENT: 'Land document', OWNER_PHOTO: "Owner's photo", OWNER_AADHAAR: "Owner's Aadhaar", OWNER_PAN: "Owner's PAN card",
  SITE_PHOTO: 'Site photo', SELFIE: 'Selfie at the site', REVIEW_ATTACHMENT: 'Attachment from SGK',
  CO_INVESTOR_PHOTO: 'Photo', CO_INVESTOR_AADHAAR: 'Aadhaar', CO_INVESTOR_PAN: 'PAN card',
  NOMINEE_PHOTO: "Nominee's photo", NOMINEE_AADHAAR: "Nominee's Aadhaar", NOMINEE_PAN: "Nominee's PAN card", RECEIPT: 'Receipt',
  REGISTRATION_DOCUMENT: 'Registered document', AGREEMENT: 'Signed agreement', PROJECT_DOCUMENT: 'Project document',
};
export const KYC_LABEL: Record<KycItem, string> = { PHOTO: 'Photo', AADHAAR: 'Aadhaar', PAN: 'PAN' };
export const KYC_FILE: Record<KycItem, FileKind> = { PHOTO: 'OWNER_PHOTO', AADHAAR: 'OWNER_AADHAAR', PAN: 'OWNER_PAN' };
export const LEGAL_LABEL: Record<LegalItem, [string, string]> = {
  TITLE_CLEAR: ['Title clear', 'Chain of title checked; the owner holds clear title'],
  NO_ENCUMBRANCE: ['No encumbrance', 'Encumbrance certificate shows no loans, charges or cases'],
  LAND_USE: ['Land use', 'Zoning / conversion fits the intended project'],
  OWNER_IDENTITY: ['Owner identity', 'The owner in the records is the person whose KYC was verified'],
};
export const LEGAL_ITEMS = Object.keys(LEGAL_LABEL) as LegalItem[];

/** The words for each history event (staff and partner screens). */
export const EVENT_LABEL: Record<string, string> = {
  SUBMITTED: 'Sent to SGK', RESUBMITTED: 'Changes sent to SGK', REVIEW_STARTED: 'Review started', KYC_VERIFIED: 'KYC verified',
  KYC_REJECTED: 'KYC rejected', INTERNAL_APPROVED: 'Internal review approved', CHANGES_REQUESTED: 'Changes requested',
  REJECTED: 'Not approved', WITHDRAWN: 'Withdrawn', LEGAL_COMMENT: 'Comment from Legal', SENT_FOR_FINAL_APPROVAL: 'Legal checklist complete; sent for final approval',
  GO_AHEAD_SENT: 'Final approval: go-ahead sent', PARTNER_CONFIRMED: 'Partner confirmed the go-ahead', GO_AHEAD_WITHDRAWN: 'Go-ahead withdrawn',
  APPOINTMENT_BOOKED: 'Office visit booked', APPOINTMENT_CANCELLED: 'Office visit cancelled', ADVANCE_RECORDED: 'Advance recorded',
  STAGE_PAYMENT_RECORDED: 'Payment stage received', REGISTRATION_RECORDED: 'Registration recorded', AGREEMENT_RECORDED: 'Agreement recorded',
  CLOSED: 'Deal closed', COMMISSION_PAID: 'Commission paid (all of it)', COMMISSION_PART_PAID: 'Commission paid for a phase', RETURN_PAID: 'Return paid', RETURN_FAILED: 'Return payment failed', RETURN_HOLD: 'Return payment on hold', STAGE_PAYMENT_FAILED: 'Payment failed', STAGE_PAYMENT_HOLD: 'Payment on hold', STEP_FAILED: 'Step failed', STEP_HOLD: 'Step on hold', STEP_RESUMED: 'Step resumed', SCHEDULE_CHANGED: 'Payment dates / returns updated',
  ACCEPTED_PRICE_SET: 'Accepted price entered by SGK', PRICE_ACCEPTED: 'Landowner accepted the price', SENT_TO_TEAM: 'Sent to a team (staff only)', STAFF_NOTE: 'Staff note (staff only)',
};

export const MATCH_LABEL: Record<string, string> = {
  LAND_DOCUMENT: 'One of your land documents is identical to one already sent to SGK.',
  SURVEY_AND_LOCATION: 'The survey details and the map location match land already sent to SGK.',
};

const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen',
  'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function upTo99(n: number): string {
  return n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? `-${ONES[n % 10]}` : ''}`;
}
function upTo999(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} hundred` : '', r ? upTo99(r) : ''].filter(Boolean).join(' ');
}

/** "Two crore seventy lakh rupees" — Indian numbering, whole rupees. */
export function rupeesInWords(value: number | null | undefined): string {
  if (!value || value < 1 || !Number.isFinite(value)) return '';
  let n = Math.floor(value);
  const parts: string[] = [];
  const crore = Math.floor(n / 1e7);
  n %= 1e7;
  if (crore) parts.push(`${crore >= 1000 ? rupeesInWords(crore).replace(/ rupees$/, '') : upTo999(crore)} crore`);
  const lakh = Math.floor(n / 1e5);
  n %= 1e5;
  if (lakh) parts.push(`${upTo99(lakh)} lakh`);
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  if (thousand) parts.push(`${upTo99(thousand)} thousand`);
  if (n) parts.push(upTo999(n));
  const s = `${parts.join(' ')} rupees`;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const fmtBytes = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Browser-side type check by the file's first bytes (the server checks again). */
export async function sniff(file: File): Promise<'PDF' | 'JPEG' | 'PNG' | 'DOC' | 'DOCX' | null> {
  const b = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (b.length >= 5 && String.fromCharCode(...b.slice(0, 5)) === '%PDF-') return 'PDF';
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return 'PNG';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'JPEG';
  if (b.length >= 8 && [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((v, i) => b[i] === v)) return 'DOC';
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04 && /\.docx$/i.test(file.name)) return 'DOCX';
  return null;
}

/** Multipart upload with progress (fetch cannot report upload progress). */
export function uploadWithProgress<T>(path: string, form: FormData, onProgress: (pct: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/v1${path}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Accept', 'application/json');
    const csrf = csrfToken();
    if (csrf) xhr.setRequestHeader('X-CSRF-Token', csrf);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let data: Record<string, any> = {};
      try { data = JSON.parse(xhr.responseText || '{}'); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(new ApiCallError(xhr.status, data?.error?.code ?? 'INTERNAL_ERROR', data?.error?.message ?? 'Upload failed. Try again.', data?.error?.details));
    };
    xhr.onerror = () => reject(new ApiCallError(0, 'NETWORK', 'No connection. Check your internet and try again.'));
    xhr.send(form);
  });
}

/** The phone's current position (for the map pin and the site photo). */
export function currentPosition(): Promise<{ latitude: number; longitude: number; accuracyM: number }> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('This browser cannot share its location.'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracyM: Math.round(p.coords.accuracy) }),
      (e) => reject(new Error(e.code === 1 ? 'Location is blocked. Allow location for this site in your browser settings.' : 'Could not get your location. Try again outdoors.')),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  });
}

export const mapsLink = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;
