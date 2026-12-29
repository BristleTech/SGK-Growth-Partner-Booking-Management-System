/**
 * IRM (Layer 3) shared pieces for the investor panel and the staff IRM screens: the shapes the API returns, money and
 * date wording, status badges and the payout-advice PDF.
 */
import { ExportDoc, exportDocument, exportedAt } from './report-export';

export interface InvestorMe { actorType: 'INVESTOR'; id: string; fullName: string; mobile: string; email: string; status: string }

export type StageStatus = 'UPCOMING' | 'DUE' | 'PART_PAID' | 'PAID' | 'OVERDUE' | 'DEFAULTED';
export type ReturnStatus = 'UPCOMING' | 'DUE_SOON' | 'DUE' | 'PART_SETTLED' | 'SETTLED' | 'OVERDUE' | 'ON_HOLD';

export interface Stage {
  stageNo: number; percent: number; stageAmount: number; part: number; received: number; balance: number;
  dueDate: string; endDate: string; originalEndDate: string; extended: boolean; dueMoved: boolean; originalDueDate: string; defaulted: boolean; status: StageStatus; statusLabel: string; daysOverdue: number;
  payments: Array<{ id: string; amount: number; paidOn: string; mode: string; reference: string | null; receiptFileId: string | null }>;
}
export interface Ret {
  id: string; yearNo: number; rowType: 'RETURN' | 'PRINCIPAL' | 'REFUND'; rowLabel: string; dueDate: string; rowAmount: number; part: number; settled: number; balance: number;
  status: ReturnStatus; statusLabel: string; daysOverdue: number; holdReason: string | null; bankHold: boolean;
  payouts: Array<{ id: string; gross: number; tds: number; net: number; paidOn: string; utr: string; legacy?: boolean }>;
}
export interface Totals { committed: number; paid: number; balance: number; returnsSettled: number; stillToCome: number; returnsToCome?: number; principalToCome?: number }
/** Site progress on a project card (IRM Phase 2); null until SGK sets the project up. */
export interface ProgressCard {
  kindLabel: string; progress: number; phaseIndex: number | null; phases: number; phaseName: string | null; milestoneName: string | null;
  milestones: number; done: number; delayed: number; lastUpdateAt: string | null;
}
export interface HoldingCard {
  dealId: string; dealCode: string | null; projectId: string; projectName: string; location: string | null; sharePercent: number; status: string; totals: Totals;
  pipeline: ProgressCard | null;
  /** Newest published site photo (opens through /investor/media/:id/url). */
  photoId?: string | null;
  nextPayment: { stageNo: number; amount: number; dueDate: string; endDate: string; status: StageStatus; statusLabel: string } | null;
  nextReturn: { id: string; rowType: string; rowLabel: string; yearNo: number; amount: number; dueDate: string; status: ReturnStatus; statusLabel: string } | null;
}
export interface ProjectView extends HoldingCard {
  project: { name: string; location: string | null; tenureMonths: number | null; paymentTerms: string | null };
  gp: { name: string; gpId: string | null; mobile?: string | null };
  stages: Stage[]; returns: Ret[];
  documents: Array<{ id: string; kind: string; name: string; mimeType: string; at: string }>;
  dealTotal?: number | null;
  acceptance?: { amount: number | null; sharePercent: number; acceptedAt: string | null } | null;
  approvalLetters?: Array<{ id: string; name: string; approvedOn: string | null }>;
  latestQuestion?: { id: string; subject: string; status: RequestStatus; askedAt: string | null; answer: { body: string; at: string } | null } | null;
  payoutBank?: { bankName: string | null; last4: string } | null;
  reminders?: { beforeDueDays: number; beforeEndDays: number };
}
export interface Bank {
  holderName: string; accountMasked: string; accountLast4: string; ifsc: string; bankName: string | null;
  status: 'PENDING' | 'VERIFIED' | 'REJECTED'; rejectReason: string | null; submittedAt: string | null; verifiedAt: string | null;
}
export interface Desk { phone: string | null; hours: string | null }
export interface Home {
  name: string; today: string;
  totals: { invested: number; paid: number; balance: number; returnsReceived: number; stillToCome: number; expectedReturns?: number; principalToCome?: number };
  projects: number; attention: Array<{ kind: string; text: string; dealId?: string; pill?: string }>;
  nextPayment: { projectName: string; dealId: string; stageNo: number; amount: number; dueDate: string; endDate: string; status: StageStatus; statusLabel: string } | null;
  nextReturn: { projectName: string; dealId: string; rowType: string; rowLabel: string; yearNo: number; amount: number; dueDate: string; status: ReturnStatus; statusLabel: string } | null;
  unread: number; bank: { status: Bank['status']; accountMasked: string } | null; desk: Desk;
}
export interface MoneyItem {
  type: 'PAID_IN' | 'PAID_OUT'; id: string; projectName: string; dealId: string; label: string; amount: number; gross?: number; tds?: number;
  on: string; reference: string | null; hasReceipt: boolean;
}
export interface Profile {
  fullName: string; mobile: string; email: string; panMasked: string; whatsappOptIn: boolean; memberSince: string | null; bank: Bank | null;
  nominees: Array<{ name: string; relation: string | null; projectName: string }>; desk: Desk; bankHoldDays: number;
}

/** "₹1,00,000" (Indian grouping; paise only when there are any). */
export const inr = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: Number(n) % 1 ? 2 : 0 })}`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A calendar day (YYYY-MM-DD) as "14 Oct 2026"; the year is left out when it is the current year and short is asked. */
export function day(ymd: string | null | undefined, short = false): string {
  if (!ymd) return '—';
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const thisYear = new Date().getFullYear();
  return short && y === thisYear ? `${d} ${MONTHS[m - 1]}` : `${d} ${MONTHS[m - 1]} ${y}`;
}

const STAGE_TONE: Record<StageStatus, string> = { UPCOMING: 'neutral', DUE: 'pending', PART_PAID: 'pending', PAID: 'ok', OVERDUE: 'bad', DEFAULTED: 'bad' };
const RETURN_TONE: Record<ReturnStatus, string> = { UPCOMING: 'neutral', DUE_SOON: 'info', DUE: 'pending', PART_SETTLED: 'pending', SETTLED: 'ok', OVERDUE: 'bad', ON_HOLD: 'pending' };
export const stageBadge = (s: StageStatus) => `badge badge-${STAGE_TONE[s] ?? 'neutral'}`;
export const returnBadge = (s: ReturnStatus) => `badge badge-${RETURN_TONE[s] ?? 'neutral'}`;
export const BANK_LABEL: Record<Bank['status'], string> = { PENDING: 'Being checked', VERIFIED: 'Verified', REJECTED: 'Needs a fix' };
export const bankBadge = (s: Bank['status']) => `badge badge-${s === 'VERIFIED' ? 'ok' : s === 'REJECTED' ? 'bad' : 'pending'}`;

export const returnTitle = (r: { rowType: string; rowLabel?: string; yearNo: number }) =>
  r.rowType === 'PRINCIPAL' ? 'Principal' : r.rowType === 'REFUND' ? 'Refund' : `Return · year ${r.yearNo}`;


// ------------------------------------------------------------------ IRM Phase 2: pipeline and approvals
export type MilestoneStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'DONE' | 'ON_HOLD';
export type MilestoneShown = MilestoneStatus | 'DELAYED';
export type ApprovalStatus = 'NOT_APPLIED' | 'APPLIED' | 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED' | 'NOT_REQUIRED';
export const APPROVAL_STATUSES: Array<[ApprovalStatus, string]> = [
  ['NOT_APPLIED', 'Not applied'], ['APPLIED', 'Applied'], ['UNDER_REVIEW', 'Under review'], ['APPROVED', 'Approved'], ['REJECTED', 'Rejected'], ['NOT_REQUIRED', 'Not required'],
];
const MS_TONE: Record<MilestoneShown, string> = { NOT_STARTED: 'neutral', IN_PROGRESS: 'info', DONE: 'ok', ON_HOLD: 'pending', DELAYED: 'bad' };
const AP_TONE: Record<ApprovalStatus, string> = { NOT_APPLIED: 'neutral', APPLIED: 'info', UNDER_REVIEW: 'pending', APPROVED: 'ok', REJECTED: 'bad', NOT_REQUIRED: 'neutral' };
export const milestoneBadge = (s: MilestoneShown) => `badge badge-${MS_TONE[s] ?? 'neutral'}`;
export const approvalBadge = (s: ApprovalStatus) => `badge badge-${AP_TONE[s] ?? 'neutral'}`;

/** Staff view of one milestone (A02, M02). */
export interface StaffMilestone {
  id: string; phaseId: string; name: string; weight: number; proofRequired: boolean; sortOrder: number;
  plannedStart: string | null; plannedEnd: string | null; revisedStart: string | null; revisedEnd: string | null; revisedReason: string | null;
  status: MilestoneStatus; shown: MilestoneShown; label: string; holdReason: string | null; startedAt: string | null; doneAt: string | null;
  gateOverrideReason: string | null;
  approvals: Array<{ id: string; name: string; status: ApprovalStatus; label: string }>;
  locked: boolean; lockedBy: string | null;
  openDateRequest: { id: string; proposedStart: string | null; proposedEnd: string; reason: string; requestedAt: string; requestedBy: string } | null;
  publishedUpdates: number;
}
export interface StaffPipeline {
  projectId: string; phases: Array<{ id: string; name: string; sortOrder: number; milestones: StaffMilestone[]; done: number; total: number }>;
  progress: number; milestones: number; done: number; inProgress: number; delayed: number;
  current: { phaseIndex: number; phaseName: string; milestoneName: string | null } | null; lastUpdateAt: string | null;
  /** Development phases when the work is linked to the payment phases. */
  development: Array<{ stageNo: number; percent: number; targetDate: string; progress: number; phases: Array<{ id: string; name: string }> }> | null;
}
/** Development and payment phases side by side (A02). `payment` is null for a Project Manager. */
export interface PaymentLink {
  linked: boolean; needsReview: boolean; progress: number;
  stages: Array<{
    stageNo: number; percent: number; targetDate: string | null; progress: number; phaseIds: string[]; remindAt: number | null; neededAt: number;
    payment: { dueDate: string | null; lastDueDate: string | null; endDate: string | null; investors: number; paidInvestors: number; unpaid: number; suggestedDue: string | null; warning: 'UNPAID' | 'LATE' | null } | null;
  }>;
  suggestion: { stages: Array<{ stageNo: number; percent: number; targetDate: string | null }>; phases: Array<{ id: string; name: string; stageNo: number }> };
}
export interface StaffProject {
  project: {
    id: string; name: string; location: string | null; latitude: number | null; longitude: number | null; kind: string; kindLabel: string; templateName: string | null;
    radius: number; autoPublish: boolean; status: 'ACTIVE' | 'ON_HOLD' | 'COMPLETED' | 'CANCELLED'; statusReason: string | null;
  };
  pipeline: StaffPipeline;
  approvals: Array<{ id: string; name: string; authority: string | null; status: ApprovalStatus }>;
  projectManagers: Array<{ staffId: string; name: string; mobile: string; since: string }>;
  today: string;
}
export interface StaffApproval {
  id: string; projectId: string; projectName: string; name: string; authority: string | null; status: ApprovalStatus; statusLabel: string;
  appliedOn: string | null; expectedOn: string | null; approvedOn: string | null; number: string | null; validUntil: string | null; hasLetter: boolean;
  investorVisible: boolean; investorRemark: string | null; internalNote: string | null; late: boolean; expiring: boolean; daysToExpiry: number | null; milestones: number;
}

/** Investor view of the pipeline (I02 Progress tab). */
export interface InvestorMilestone {
  id: string; name: string; status: MilestoneShown; label: string; plannedStart: string | null; plannedEnd: string | null; revisedEnd: string | null;
  revisedReason: string | null; holdReason: string | null; doneAt: string | null; proofRequired: boolean; publishedUpdates: number; waitingFor: string | null;
}
export interface InvestorProgress extends Partial<Omit<ProgressCard, 'phases'>> {
  setUp: boolean; phases: Array<{ id: string; name: string; done: number; total: number; milestones: InvestorMilestone[] }>;
  feed: FeedItem[]; nextCursor: string | null;
}
/** A published site update in the investor feed (IRM Phase 3). */
export interface FeedItem {
  id: string; milestoneName: string; phaseName: string; note: string | null; publishedAt: string; capturedAt: string | null; marksDone: boolean;
  exception: boolean; postedBy: string; postedByRole: string;
  media: Array<{ id: string; kind: 'PHOTO' | 'VIDEO'; source: 'CAMERA' | 'GALLERY'; capturedAt: string; durationS: number | null }>;
  /** Investor/GP feed only: every photo and video was taken live inside the site radius with good GPS. */
  insideSite?: boolean;
}
/** I03 one published update. */
export interface InvestorUpdate extends FeedItem {
  dealId: string; projectName: string; milestoneStatus: string;
  proof: { liveCapture: boolean; inside: boolean; maxDistanceM: number | null; radius: number; worstAccuracyM: number; capturedAt: string | null; reviewed: boolean; exception: boolean; latitude: number | null; longitude: number | null };
}
export interface InvestorApproval {
  id: string; name: string; authority: string | null; status: ApprovalStatus; statusLabel: string; appliedOn: string | null; expectedOn: string | null;
  approvedOn: string | null; number: string | null; validUntil: string | null; remark: string | null; canViewLetter: boolean;
}

// ------------------------------------------------------------------ IRM Phase 3: PM and site proof
export interface PmSite {
  project: { id: string; name: string; location: string | null; latitude: number | null; longitude: number | null; radius: number; autoPublish: boolean };
  rules: { maxAccuracyM: number; maxVideoSeconds: number; maxPhotos: number; maxVideos: number; maxAgeHours: number; chunkBytes: number };
  pipeline: StaffPipeline;
  approvals: Array<{ id: string; name: string; authority: string | null; status: ApprovalStatus; expectedOn: string | null; approvedOn: string | null; number: string | null }>;
  updates: Array<{ id: string; milestoneId: string; status: string; statusLabel: string; caption: string | null; reviewNote: string | null; at: string; exception: 'ASKED' | 'GRANTED' | null }>;
}
export interface ProofMedia {
  id: string; kind: 'PHOTO' | 'VIDEO'; source: 'CAMERA' | 'GALLERY'; processing: 'UPLOADING' | 'QUEUED' | 'DONE' | 'FAILED'; failureReason: string | null;
  capturedAt: string; receivedAt: string | null; timeGapS: number; clockFlag: boolean; offline: boolean;
  latitude: number; longitude: number; accuracyM: number; distanceM: number | null; inside: boolean; durationS: number | null; stamped: boolean;
  url: string | null; originalUrl: string | null;
}
export interface ProofChecks {
  liveCapture: boolean; inside: boolean; maxDistanceM: number | null; radius: number; worstAccuracyM: number; accuracyOk: boolean;
  maxClockGapS: number; clockFlag: boolean; offline: boolean; duplicates: number; scanned: boolean; processing: number; failed: number; notStamped: number;
}
export interface StaffUpdate {
  id: string; projectId: string; projectName: string; milestoneId: string; milestoneName: string; milestoneStatus: string; phaseName: string;
  caption: string | null; marksDone: boolean; status: 'DRAFT' | 'WAITING' | 'SENT_BACK' | 'PUBLISHED' | 'REJECTED'; statusLabel: string; postedBy: string; postedById: string;
  createdAt: string; submittedAt: string | null; reviewedAt: string | null; reviewNote: string | null; publishedAt: string | null;
  exception: { reason: string | null; requestedAt: string | null; distanceM: number | null; granted: string | null; grantedAt: string | null };
  site: { latitude: number | null; longitude: number | null; radius: number }; autoPublish: boolean;
  media: ProofMedia[]; checks: ProofChecks;
}
/** Metres between two points (shown in the camera; the server records its own). */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(a))));
}
export const metres = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m} m`);
/** "14 Dec, 10:42 AM" in IST. */
export const istTime = (isoTime: string | null | undefined) => (isoTime ? new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(isoTime)).replace(/\b(am|pm)\b/, (x) => x.toUpperCase()) : '—');
export const mapLink = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;

// ---------------------------------------------------------------- IRM Phase 4: materials, quality, statements
export interface MaterialOptions { materials: string[]; units: string[]; qualityKinds: Array<{ code: string; label: string }> }
export interface QualityRow {
  id: string; kind: string; kindLabel: string; title: string; result: string; passed: boolean | null; testedOn: string; milestoneName: string | null; hasReport: boolean;
  investorVisible?: boolean; recordedBy?: string;
}
export interface StaffMaterial {
  id: string; material: string; quantity: number; unit: string; supplier: string | null; hasInvoice: boolean; arrivedOn: string; note: string | null;
  milestoneId: string | null; milestoneName: string | null; loggedBy: string; loggedById: string; createdAt: string;
  photos: Array<ProofMedia>;
}
export interface StaffMaterials { arrivals: StaffMaterial[]; quality: QualityRow[] }
export interface InvestorMaterials {
  summary?: { thisMonth: number; totals: Array<{ material: string; unit: string; quantity: number }> };
  arrivals: Array<{ id: string; material: string; quantity: number; unit: string; arrivedOn: string; milestoneName: string | null; photos: Array<{ id: string; capturedAt: string }> }>;
  quality: QualityRow[];
}
export const qty = (n: number, unit: string) => `${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })} ${unit}`;

// ---------- IRM Phase 5: requests (I09, A09) ----------
export type RequestKind = 'QUESTION' | 'EXIT' | 'TRANSFER' | 'NOMINEE_CLAIM';
export type RequestStatus = 'OPEN' | 'IN_REVIEW' | 'ANSWERED' | 'APPROVED' | 'DECLINED' | 'CLOSED';
export interface RequestRow {
  id: string; kind: RequestKind; kindLabel: string; status: RequestStatus; statusLabel: string; subject: string; body: string; outcome: string | null;
  dealId: string | null; projectName: string | null; dealCode: string | null; createdAt: string; updatedAt: string; closedAt: string | null; messages: number; lastFrom: 'INVESTOR' | 'STAFF' | null;
}
export interface StaffRequestRow extends RequestRow {
  investorId: string; investorName: string; holdingId: string | null; openedBy: 'SGK' | 'Investor'; closedBy: string | null;
  nominee: { name: string; panMasked: string | null; mobile: string; email: string } | null;
}
export interface ThreadMessage { id: string; from: 'INVESTOR' | 'STAFF'; name: string; staffName?: string | null; body: string; at: string }
export interface StaffRequestDetail extends StaffRequestRow {
  thread: ThreadMessage[]; files: { certificate: boolean; kyc: boolean };
  holdings: Array<{ id: string; dealCode: string | null; projectName: string; sharePercent: number; status: string }>;
}
export const requestBadge = (s: RequestStatus) =>
  s === 'APPROVED' || s === 'ANSWERED' ? 'badge badge-ok' : s === 'DECLINED' ? 'badge badge-bad' : s === 'CLOSED' ? 'badge badge-neutral' : 'badge badge-pending';
export const requestClosed = (s: RequestStatus) => s === 'APPROVED' || s === 'DECLINED' || s === 'CLOSED';
export interface GpInvestorPayments {
  today: string;
  /** G01 summary: site progress only (no money). */
  progress?: { percent: number; phaseName: string | null; latest: { title: string; at: string } | null } | null;
  investors: Array<{ name: string; sharePercent: number; stages: Array<{ stageNo: number; status: StageStatus; statusLabel: string; dueDate: string; endDate: string; daysOverdue: number }> }>;
}
