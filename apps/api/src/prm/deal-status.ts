/**
 * The one PRM status list (decision 8, migration 0051 prm.deal_status), with the words staff and partners see.
 * Staff see the exact stage; partners see a simpler label (PRM screen designs, "My projects").
 */
export const DEAL_STATUSES = [
  'DRAFT', 'SUBMITTED', 'RESUBMITTED', 'INTERNAL_REVIEW', 'CHANGES_REQUESTED', 'LEGAL_REVIEW', 'AWAITING_FINAL_APPROVAL',
  'GO_AHEAD_SENT', 'PARTNER_CONFIRMED', 'ADVANCE_DONE', 'REGISTRATION_DONE', 'AGREEMENT_DONE', 'CLOSED',
  'COMMISSION_PAID', 'REJECTED', 'WITHDRAWN',
] as const;
export type DealStatus = (typeof DEAL_STATUSES)[number];

export const STAFF_STATUS_LABEL: Record<DealStatus, string> = {
  DRAFT: 'Draft',
  SUBMITTED: 'Submitted',
  RESUBMITTED: 'Resubmitted',
  INTERNAL_REVIEW: 'Internal review',
  CHANGES_REQUESTED: 'Changes requested',
  LEGAL_REVIEW: 'Legal review',
  AWAITING_FINAL_APPROVAL: 'Awaiting final approval',
  GO_AHEAD_SENT: 'Go-ahead sent',
  PARTNER_CONFIRMED: 'Partner confirmed',
  ADVANCE_DONE: 'Advance done',
  REGISTRATION_DONE: 'Registration done',
  AGREEMENT_DONE: 'Agreement done',
  CLOSED: 'Closed',
  COMMISSION_PAID: 'Commission paid',
  REJECTED: 'Rejected',
  WITHDRAWN: 'Withdrawn',
};

/** The partner's six dashboard groups (Draft, In review, Action needed, In progress, Closed, Not approved). */
export type PartnerGroup = 'DRAFT' | 'IN_REVIEW' | 'ACTION_NEEDED' | 'IN_PROGRESS' | 'CLOSED' | 'NOT_APPROVED' | 'WITHDRAWN';

export function partnerGroup(s: DealStatus): PartnerGroup {
  switch (s) {
    case 'DRAFT': return 'DRAFT';
    case 'SUBMITTED': case 'RESUBMITTED': case 'INTERNAL_REVIEW': case 'LEGAL_REVIEW': case 'AWAITING_FINAL_APPROVAL': return 'IN_REVIEW';
    case 'CHANGES_REQUESTED': case 'GO_AHEAD_SENT': return 'ACTION_NEEDED';
    case 'PARTNER_CONFIRMED': case 'ADVANCE_DONE': case 'REGISTRATION_DONE': case 'AGREEMENT_DONE': return 'IN_PROGRESS';
    case 'CLOSED': case 'COMMISSION_PAID': return 'CLOSED';
    case 'REJECTED': return 'NOT_APPROVED';
    case 'WITHDRAWN': return 'WITHDRAWN';
  }
}

/** Staff Review queue chips (PRM screen designs). */
export const QUEUE_CHIPS: Record<string, DealStatus[]> = {
  SUBMITTED: ['SUBMITTED', 'RESUBMITTED'],
  IN_REVIEW: ['INTERNAL_REVIEW', 'LEGAL_REVIEW'],
  FINAL_APPROVAL: ['AWAITING_FINAL_APPROVAL'],
  PHYSICAL_STAGES: ['GO_AHEAD_SENT', 'PARTNER_CONFIRMED', 'ADVANCE_DONE', 'REGISTRATION_DONE'],
  TO_CLOSE: ['AGREEMENT_DONE'],
  CLOSED: ['CLOSED', 'COMMISSION_PAID'],
  REJECTED: ['REJECTED'],
};
