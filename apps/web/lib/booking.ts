/** Labels from V0.5 and the approved lists. */
export const STATUS_LABEL: Record<string, string> = {
  UNDER_REVIEW: 'Under review', AWAITING_LEADERSHIP: 'With leadership', NEW_SLOT_SUGGESTED: 'New slot suggested',
  AWAITING_CONFIRMATION: 'Approved · being confirmed', CONFIRMED: 'Confirmed', CHECKED_IN: 'Checked in', COMPLETED: 'Completed',
  NO_SHOW: 'No-show', REJECTED: 'Rejected', CANCELLED: 'Cancelled', DECLINED: 'Declined', EXPIRED: 'Expired', RESCHEDULED: 'Rescheduled',
};
export const PENDING = ['UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED', 'AWAITING_CONFIRMATION'];
export const CLOSED = ['REJECTED', 'CANCELLED', 'EXPIRED', 'DECLINED', 'RESCHEDULED'];
export function statusClass(s: string): string {
  if (['CONFIRMED', 'CHECKED_IN', 'COMPLETED'].includes(s)) return 'badge badge-ok';
  if (CLOSED.includes(s) || s === 'NO_SHOW') return 'badge badge-bad';
  return 'badge badge-pending';
}
export const DM_OPTIONS: Array<[string, string]> = [
  ['MD', 'Managing Director (MD)'],
  ['CEO', 'Chief Executive Officer (CEO)'],
  ['BDM', 'Business Development Manager'],
  ['NONE', 'No specific person'],
];
export const DM_LABEL: Record<string, string> = Object.fromEntries(DM_OPTIONS);
export const LEADER_NAME: Record<string, string> = { MD: 'Managing Director', CEO: 'Chief Executive Officer', BDM: 'Business Development Manager' };
export const cabinKey = (code: string) => code.replace(/^CAB-/, '').toLowerCase();
export function shortDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
}
