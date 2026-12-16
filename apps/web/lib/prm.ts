/** GP PRM (Layer 2) labels, shared by partner and staff screens. Statuses match migration 0049 (approved 2026-12-16). */
export interface PrmDeal {
  id: string; code: string | null; dealType: 'GPL' | 'GPI'; name: string | null; status: string; statusChangedAt: string; createdAt: string;
  partnerName?: string;
}

/** The status as staff see it. */
export const PRM_STATUS: Record<string, string> = {
  DRAFT: 'Draft', SUBMITTED: 'Submitted', INTERNAL_REVIEW: 'Internal review', CHANGES_REQUESTED: 'Changes requested',
  RESUBMITTED: 'Resubmitted', LEGAL_REVIEW: 'Legal review', AWAITING_FINAL_APPROVAL: 'Awaiting final approval',
  GO_AHEAD_SENT: 'Go-ahead sent', PARTNER_CONFIRMED: 'Partner confirmed', ADVANCE_DONE: 'Advance done',
  REGISTRATION_DONE: 'Registration done', AGREEMENT_DONE: 'Agreement done', CLOSED: 'Closed', COMMISSION_PAID: 'Commission paid',
  REJECTED: 'Rejected', WITHDRAWN: 'Withdrawn',
};

/** The short status the partner sees (Phase 1 plan, "Partner sees" column). */
export const PRM_PARTNER_STATUS: Record<string, string> = {
  DRAFT: 'Draft', SUBMITTED: 'Submitted', INTERNAL_REVIEW: 'In review', CHANGES_REQUESTED: 'Action needed', RESUBMITTED: 'Submitted',
  LEGAL_REVIEW: 'In review', AWAITING_FINAL_APPROVAL: 'In review', GO_AHEAD_SENT: 'Please confirm', PARTNER_CONFIRMED: 'Visit SGK office',
  ADVANCE_DONE: 'In progress', REGISTRATION_DONE: 'In progress', AGREEMENT_DONE: 'In progress', CLOSED: 'Closed',
  COMMISSION_PAID: 'Commission paid', REJECTED: 'Not approved', WITHDRAWN: 'Withdrawn',
};

export const DEAL_TYPE_LABEL: Record<string, string> = { GPL: 'Land deal (GPL)', GPI: 'Investment (GPI)' };

export function prmBadge(status: string): string {
  if (['CLOSED', 'COMMISSION_PAID'].includes(status)) return 'badge badge-ok';
  if (['REJECTED', 'WITHDRAWN'].includes(status)) return 'badge badge-bad';
  if (['CHANGES_REQUESTED', 'GO_AHEAD_SENT'].includes(status)) return 'badge badge-pending';
  return 'badge badge-neutral';
}

/** Staff-screen wording for each PRM action an Admin can tick (codes from /admin/staff/prm-permissions). */
export const PRM_PERMISSION_LABEL: Record<string, string> = {
  'prm.view': 'View deals',
  'prm.kyc.verify': 'Verify KYC (sees KYC clear)',
  'prm.review.internal': 'Internal review',
  'prm.review.legal': 'Legal checklist',
  'prm.appointment': 'Book office visit',
  'prm.payment.record': 'Record Advance and payments',
  'prm.stage.record': 'Record Registration and Agreement',
  'prm.close': 'Close and pay commission',
  'prm.publish': 'Publish projects for investment',
};

export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
