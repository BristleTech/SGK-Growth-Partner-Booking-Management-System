import { api } from './api';

export interface RCard {
  id: string; referenceId: string; status: string; partnerName: string; firstGuestName: string | null; guestCount: number;
  cabin: { code: string; name: string }; slot: { code: string; start: string; end: string };
  lane: 'EXPECTED' | 'IN_MEETING' | 'DONE'; badge: string; detail: string | null; actions: string[]; partnerNotified: boolean;
  outcome?: { label: string; followUp: { date: string; owner: string } | null };
}
export interface RView extends Omit<RCard, 'firstGuestName' | 'outcome'> {
  partnerName: string; gpId: string; date: string; today: boolean; cabin: { code: string; name: string; capacityTotal: number };
  decisionMaker: string; purpose: string | null; guests: Array<{ name: string; mobile: string }>; toPrepare: string[]; specialInstructions: string | null;
  checkIn: { at: string; by: string; byRole: string; guestsPresent: number; method: string } | null; graceMinutes: number; noShowFrom: string; arrivingEarly: boolean;
}

/**
 * After a VALID scan, the verified pass is remembered in memory for 10 minutes (never stored in the browser), so a
 * check-in done after reaching that booking is recorded as QR_SCAN and re-verified on the server. A reload forgets it.
 */
let lastScan: { referenceId: string; payload: string; at: number } | null = null;
export function rememberScan(referenceId: string, payload: string) {
  lastScan = { referenceId, payload, at: Date.now() };
}
export function scanFor(referenceId: string): string | null {
  if (lastScan && lastScan.referenceId === referenceId && Date.now() - lastScan.at < 10 * 60_000) return lastScan.payload;
  return null;
}
export function clearScan() {
  lastScan = null;
}

export const BADGE: Record<string, [string, string]> = {
  EXPECTED: ['Expected', 'badge-ok'], ARRIVING: ['Arriving', 'badge-pending'], LATE: ['Late', 'badge-bad'], SLOT_ENDED: ['Slot ended', 'badge-neutral'],
  IN_MEETING: ['In meeting', 'badge-ok'], ALERT_10: ['10-minute alert', 'badge-pending'], OVERRUN: ['Overrun', 'badge-bad'],
  COMPLETED: ['Completed', 'badge-neutral'], NO_SHOW: ['No-show', 'badge-bad'],
};
export const receptionView = (id: string) => api<RView>(`/reception/bookings/${id}`);
