import { ACTION_LABEL } from './audit-labels';
export interface Decision { decision: string; role: string; by: string | null; at: string; reason: string | null; note?: string | null; partnerResponse: string | null;
  suggested: { date: string; cabinCode: string; slotCode: string; expiresAt: string | null } | null }
export interface SuggestedSlot { date: string; cabin: { code: string; name: string }; slot: { code: string; start: string; end: string }; expiresAt: string; note: string | null; suggestedBy: string }
export interface WorkflowBooking {
  id: string; referenceId: string; status: string; leadershipDecision: string; date: string;
  slot: { code: string; start: string; end: string }; cabin: { code: string; name: string; descriptor: string; capacityTotal: number; hasPresentationScreen: boolean };
  partner: { id?: string; name: string; gpId: string; category: string; mobile: string; status: string; kycStatus: string };
  guests: Array<{ name: string; email: string | null; mobile?: string; mobileMasked: string; nameDiffersFromRecord?: boolean }>;
  guestCount: number; purpose: { code: string; label: string; otherText: string | null }; agenda: string; decisionMaker: string;
  specialRequirements: Array<{ code: string; label: string }>; specialInstructions: string | null; submittedAt: string; routedAt: string | null;
  routingNote?: string | null; approvalNote?: string | null; rejectionReason: string | null; rejectedBy: string | null;
  suggestedSlot: SuggestedSlot | null; decisions: Decision[];
  history?: Array<{ at: string; action: string; actorType: string; actorRole: string | null; metadata: Record<string, unknown> }>;
  canDecide?: boolean; readOnly?: boolean;
  version?: number; createdBySgk?: boolean; cancelledBySgk?: boolean; cancellationReason?: string | null;
  checkIn?: { at: string; by: string; guestsPresent: number; method: string; notes: string | null };
  outcome?: { code: string; label: string; notes: string | null; followUp: { date: string; owner: string } | null; at: string; by: string };
  noShowAt?: string | null; noShowBy?: string; completedAt?: string | null;
  rescheduleOf?: { referenceId: string; status: string } | null; rescheduledTo?: string | null; pendingReschedule?: { referenceId: string; status: string } | null;
}
export interface Reason { code: string; label: string; requiresText: boolean }
export const HISTORY_LABEL: Record<string, string> = {
  BOOKING_SUBMITTED: 'Request submitted', BOOKING_ROUTED: 'Sent to the leader', LEADERSHIP_APPROVED: 'Approved by the leader',
  LEADERSHIP_REJECTED: 'Rejected by the leader', LEADERSHIP_SUGGESTED_SLOT: 'Another slot suggested', ALTERNATIVE_SLOT_ACCEPTED: 'Partner accepted the suggested slot',
  ALTERNATIVE_SLOT_DECLINED: 'Partner declined the suggested slot', BOOKING_CONFIRMED: 'Confirmed by SGK admin', BOOKING_REJECTED: 'Rejected by SGK admin',
  BOOKING_CANCELLED: 'Cancelled by the partner', BOOKING_EXPIRED: 'Expired',
};

/**
 * Phase 12 (D-11): the History line for one audit event.
 * - BOOKING_CANCELLED by SGK staff reads "Cancelled" (approved prototype: Admin cancel = "Cancelled · <reason>", actor
 *   shown beside it); "Cancelled by the partner" only when the partner cancelled.
 * - Events without a History label use the approved plain-English action labels (P11-16) instead of the raw code.
 */
export function historyText(h: { action: string; actorType: string }): string {
  if (h.action === 'BOOKING_CANCELLED' && h.actorType !== 'GROWTH_PARTNER') return 'Cancelled';
  return HISTORY_LABEL[h.action] ?? ACTION_LABEL[h.action] ?? h.action;
}
