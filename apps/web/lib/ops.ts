export const LOCK_SVG = 'M8 11V7a4 4 0 0 1 8 0v4';
export interface Opt { code: string; label: string; requiresText: boolean; requiresPresentationScreen: boolean }
export interface GuestIn { name: string; mobile: string; email: string }
export interface Details { guests: GuestIn[]; purposeCode: string; purposeOtherText: string; agenda: string; requestedDecisionMaker: string; specialRequirements: string[]; specialInstructions: string }
export const emptyDetails = (): Details => ({ guests: [{ name: '', mobile: '', email: '' }], purposeCode: '', purposeOtherText: '', agenda: '', requestedDecisionMaker: '', specialRequirements: [], specialInstructions: '' });
export const stripPlus91 = (m: string) => m.replace(/^\+91/, '');
export function detailsBody(d: Details) {
  return {
    guests: d.guests.map((g) => ({ name: g.name.trim(), mobile: g.mobile, email: g.email.trim() || undefined })),
    purposeCode: d.purposeCode, purposeOtherText: d.purposeOtherText.trim() || undefined, agenda: d.agenda.trim(),
    requestedDecisionMaker: d.requestedDecisionMaker, specialRequirements: d.specialRequirements, specialInstructions: d.specialInstructions.trim() || undefined,
  };
}
export function shortDay(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
}
