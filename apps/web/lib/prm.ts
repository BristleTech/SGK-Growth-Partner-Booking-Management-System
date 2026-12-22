/** GP PRM (Layer 2): shared types, labels and money formatting for the Projects screens. */

export type DealType = 'GPL' | 'GPI';
export type DealStatus =
  | 'DRAFT' | 'SUBMITTED' | 'RESUBMITTED' | 'INTERNAL_REVIEW' | 'CHANGES_REQUESTED' | 'LEGAL_REVIEW' | 'AWAITING_FINAL_APPROVAL'
  | 'GO_AHEAD_SENT' | 'PARTNER_CONFIRMED' | 'ADVANCE_DONE' | 'REGISTRATION_DONE' | 'AGREEMENT_DONE' | 'CLOSED'
  | 'COMMISSION_PAID' | 'REJECTED' | 'WITHDRAWN';
export type PartnerGroup = 'DRAFT' | 'IN_REVIEW' | 'ACTION_NEEDED' | 'IN_PROGRESS' | 'CLOSED' | 'NOT_APPROVED' | 'WITHDRAWN';

export interface Slab { dealType: DealType; minAmount: number; maxAmount: number | null; ratePercent: number }

/** Words partners see for each status (PRM screen designs, "My projects"). */
export const PARTNER_STATUS_LABEL: Record<DealStatus, string> = {
  DRAFT: 'Draft', SUBMITTED: 'In review', RESUBMITTED: 'In review', INTERNAL_REVIEW: 'In review', LEGAL_REVIEW: 'In review',
  AWAITING_FINAL_APPROVAL: 'In review', CHANGES_REQUESTED: 'Action needed', GO_AHEAD_SENT: 'Please confirm',
  PARTNER_CONFIRMED: 'In progress', ADVANCE_DONE: 'In progress', REGISTRATION_DONE: 'In progress', AGREEMENT_DONE: 'In progress',
  CLOSED: 'Closed', COMMISSION_PAID: 'Commission paid', REJECTED: 'Not approved', WITHDRAWN: 'Withdrawn',
};

export const GROUP_LABEL: Record<Exclude<PartnerGroup, 'WITHDRAWN'>, string> = {
  DRAFT: 'Draft', IN_REVIEW: 'In review', ACTION_NEEDED: 'Action needed', IN_PROGRESS: 'In progress', CLOSED: 'Closed', NOT_APPROVED: 'Not approved',
};

/** Badge colour for a partner group or a staff status. */
export function statusTone(s: DealStatus): string {
  if (s === 'REJECTED') return 'badge-bad';
  if (s === 'CLOSED' || s === 'COMMISSION_PAID' || s === 'AGREEMENT_DONE') return 'badge-ok';
  if (s === 'CHANGES_REQUESTED' || s === 'GO_AHEAD_SENT' || s === 'AWAITING_FINAL_APPROVAL') return 'badge-pending';
  if (s === 'DRAFT' || s === 'WITHDRAWN') return 'badge-neutral';
  return 'badge-info';
}

/** ₹2,70,00,000 — Indian digit grouping. */
export function inr(n: number): string {
  return `₹${Math.round(n).toLocaleString('en-IN')}`;
}

/** ₹2.70 Cr / ₹95 L — short form for lists and tiles. */
export function inrShort(n: number): string {
  if (n >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
  if (n >= 1e5) return `₹${Number((n / 1e5).toFixed(2))} L`;
  return inr(n);
}

/** "Up to ₹3 crore" / "Above ₹3 crore" / "₹1 crore to ₹3 crore". */
export function slabRange(s: Slab): string {
  const cr = (v: number) => (v >= 1e7 ? `₹${Number((v / 1e7).toFixed(2))} crore` : v >= 1e5 ? `₹${Number((v / 1e5).toFixed(2))} lakh` : inr(v));
  if (s.minAmount === 0 && s.maxAmount !== null) return `Up to ${cr(s.maxAmount)}`;
  if (s.maxAmount === null) return `Above ${cr(s.minAmount)}`;
  return `${cr(s.minAmount)} to ${cr(s.maxAmount)}`;
}

/** The PRM actions Admin can tick per staff member (migration 0051), in the order of the deal's life. */
export const PRM_ACTIONS: Array<[string, string]> = [
  ['prm.review.internal', 'Internal review'],
  ['prm.kyc.verify', 'Verify KYC (opens the full Aadhaar)'],
  ['prm.legal.checklist', 'Legal checklist'],
  ['prm.appointment.book', 'Book the office visit'],
  ['prm.record.payments', 'Record Advance and payments'],
  ['prm.record.registration', 'Record Registration and Agreement'],
  ['prm.close', 'Account entry and close deal'],
  ['prm.commission.payout', 'Record commission payout'],
  ['prm.projects.publish', 'Publish investment projects'],
  ['prm.schedule.manage', 'Set payment-stage dates and return schedules'],
  ['prm.reports', 'PRM reports and Excel'],
];

/** Investors (IRM, Layer 3) actions Admin can tick for the same staff (API IRM_GRANTABLE). Any action also gives irm.view. */
export const IRM_ACTIONS: Array<[string, string]> = [
  ['irm.view', 'See Investors (IRM)'],
  ['irm.payment.record', 'Record and reverse investor phase payments'],
  ['irm.payout.record', 'Record, hold and reverse investor payouts'],
  ['irm.bank.verify', 'Verify investor bank accounts (opens the full number)'],
];

export const PRM_ROLES = ['INTERNAL', 'LEGAL', 'ACCOUNTS'];

/** Ticked in advance when Admin picks a PRM role (same as the API's PRM_SUGGESTED). */
export const PRM_SUGGESTED: Record<string, string[]> = {
  INTERNAL: ['prm.review.internal', 'prm.kyc.verify', 'prm.appointment.book'],
  LEGAL: ['prm.legal.checklist'],
  ACCOUNTS: ['prm.record.payments', 'prm.record.registration', 'prm.close', 'prm.commission.payout', 'prm.schedule.manage', 'prm.reports',
    'irm.view', 'irm.payment.record', 'irm.payout.record', 'irm.bank.verify'],
};
