export interface BookingListItem {
  referenceId: string; status: string; date: string; cabin: { code: string; name: string }; slot: { code: string; start: string; end: string };
  decisionMaker: string; guestCount: number; firstGuestName: string | null; purposeLabel: string | null; submittedAt: string; upcoming: boolean;
}
export interface BookingDetail {
  referenceId: string; status: string; leadershipDecision: string; date: string;
  slot: { code: string; start: string; end: string };
  cabin: { code: string; name: string; descriptor: string; capacityTotal: number; hasPresentationScreen: boolean; facilities: string[] };
  guests: Array<{ name: string; email: string | null; mobileMasked: string }>;
  purpose: { code: string; label: string; otherText: string | null }; agenda: string; decisionMaker: string;
  specialRequirements: Array<{ code: string; label: string }>; specialInstructions: string | null;
  submittedAt: string; cancelledAt: string | null; expiredAt: string | null; canCancel: boolean;
  suggestedSlot: { date: string; cabin: { code: string; name: string }; slot: { code: string; start: string; end: string }; expiresAt: string; note: string | null; suggestedBy: string } | null;
  rejectionReason: string | null; rejectedBy: string | null; declinedAt: string | null;
}
