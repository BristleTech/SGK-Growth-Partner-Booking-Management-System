/**
 * Template variables (allow-list). Nothing else can ever be rendered — in particular no OTP, KYC data,
 * QR token or QR link, guest mobile or internal note is available to a template.
 */
export const ALLOWED_VARS = [
  'firstName', 'partnerName', 'ref', 'originalRef', 'slotLine', 'altLine', 'leaderTitle', 'decisionMaker', 'reason', 'expiresAt', 'statusLabel', 'link',
  'name', // IRM notices (0064): the investor's name
  'dealCode', 'headline', 'message', // GP PRM notices (0054): project ID, a fixed headline, SGK's comment or a fixed line
] as const;
export type Vars = Partial<Record<(typeof ALLOWED_VARS)[number], string>>;

const VAR_RE = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

export function templateVariables(text: string): string[] {
  return [...text.matchAll(VAR_RE)].map((m) => m[1]);
}

export function render(text: string, vars: Vars): string {
  return text.replace(VAR_RE, (_, name: string) => {
    if (!(ALLOWED_VARS as readonly string[]).includes(name)) throw new Error(`Template variable not allowed: ${name}`);
    const v = vars[name as keyof Vars];
    return v === undefined || v === null ? '' : String(v);
  });
}

export const LEADER_TITLE: Record<string, string> = { MD: 'Managing Director', CEO: 'Chief Executive Officer', BDM: 'Business Development Manager' };
export const DM_LABEL: Record<string, string> = { ...LEADER_TITLE, NONE: 'No specific person' };
export const STATUS_LABEL: Record<string, string> = {
  UNDER_REVIEW: 'Under review', AWAITING_LEADERSHIP: 'With leadership', NEW_SLOT_SUGGESTED: 'New slot suggested', AWAITING_CONFIRMATION: 'Approved · being confirmed',
  CONFIRMED: 'Confirmed', CHECKED_IN: 'Checked in', COMPLETED: 'Completed', NO_SHOW: 'No-show', REJECTED: 'Rejected', CANCELLED: 'Cancelled',
  DECLINED: 'Declined', EXPIRED: 'Expired', RESCHEDULED: 'Rescheduled',
};

const title = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();
const clock = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Tue 16 Feb" (V0.5 style). */
const shortDate = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
};

/** "Nandi, Thu 15 Oct, 11:00 AM–12:00 PM" (V0.5 slotLine). */
export const slotLine = (cabinName: string, date: string, start: string, end: string) => `${title(cabinName)}, ${shortDate(date)}, ${clock(start)}–${clock(end)}`;
export const istDateTime = (d: Date) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
