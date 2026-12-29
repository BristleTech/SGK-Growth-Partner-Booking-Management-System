/**
 * IRM status rules (PRD v1.1 §7, BR-PAY and BR-RET). Pure functions of the stored rows and "today" (IST date), so they
 * are tested with a fixed date and every screen shows the same status without a nightly job.
 */

export type StageStatus = 'UPCOMING' | 'DUE' | 'PART_PAID' | 'PAID' | 'OVERDUE' | 'DEFAULTED';
export type ReturnStatus = 'UPCOMING' | 'DUE_SOON' | 'DUE' | 'PART_SETTLED' | 'SETTLED' | 'OVERDUE' | 'ON_HOLD';

export const round2 = (n: number): number => Math.round(n * 100) / 100;
const PAISA = 0.005;

/** Adds days to a YYYY-MM-DD date. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Whole days from a to b (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/**
 * A DATE column as YYYY-MM-DD. node-postgres turns a DATE into a Date at LOCAL midnight, so the local parts are the
 * stored day on any server time zone (toISOString would give the day before on a server east of UTC).
 */
export function ymd(v: unknown): string {
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  return String(v).slice(0, 10);
}

export const todayIst = (now: Date = new Date()): string => new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/**
 * Splits an amount between investors by share so the parts add up to the amount exactly: each part is rounded to the
 * paisa and the last investor (in list order) takes what is left.
 */
export function splitByShare(amount: number, shares: number[]): number[] {
  if (!shares.length) return [];
  const parts = shares.map((s) => round2((amount * s) / 100));
  const rest = round2(amount - parts.slice(0, -1).reduce((a, b) => a + b, 0));
  parts[parts.length - 1] = rest;
  return parts;
}

/**
 * One investor's part of one payment stage.
 * Upcoming before the due date; Due from the due date to the last date; Overdue after the last date (an extension moves
 * the last date); Part paid when something but not all is in; Paid when all is in; Defaulted when Admin marks it.
 */
export function stageStatus(s: { part: number; received: number; dueDate: string; endDate: string; defaulted: boolean; today: string }): StageStatus {
  if (s.part > 0 && s.received >= s.part - PAISA) return 'PAID';
  if (s.defaulted) return 'DEFAULTED';
  if (s.today > s.endDate) return 'OVERDUE';
  if (s.received > PAISA) return 'PART_PAID';
  return s.today >= s.dueDate ? 'DUE' : 'UPCOMING';
}

/** Days a stage is past its last date (0 when not overdue). */
export function stageDaysOverdue(endDate: string, today: string): number {
  return Math.max(0, daysBetween(endDate, today));
}

/**
 * One investor's part of one return row (a yearly return, the principal or a refund).
 * Settled when paid in full; On hold when Admin put it on hold or the bank account is not verified by
 * `bankHoldDays` before the due date; Overdue after the due date plus the grace days; Due from the due date;
 * Due soon within `dueSoonDays` before it; Part settled when something but not all is paid.
 */
export function returnStatus(r: {
  amount: number; settled: number; dueDate: string; today: string; graceDays: number; dueSoonDays: number; adminHold: boolean; bankHold: boolean;
}): ReturnStatus {
  if (r.amount > 0 && r.settled >= r.amount - PAISA) return 'SETTLED';
  if (r.adminHold || r.bankHold) return 'ON_HOLD';
  if (r.today > addDays(r.dueDate, r.graceDays)) return 'OVERDUE';
  if (r.settled > PAISA) return 'PART_SETTLED';
  if (r.today >= r.dueDate) return 'DUE';
  return daysBetween(r.today, r.dueDate) <= r.dueSoonDays ? 'DUE_SOON' : 'UPCOMING';
}

/** Days a return is overdue, counted from the end of the grace days (decision of 19 Dec 2026). */
export function returnDaysOverdue(dueDate: string, graceDays: number, today: string): number {
  return Math.max(0, daysBetween(addDays(dueDate, graceDays), today));
}

/** A return goes On hold when the bank account is still not verified this close to its due date. */
export function bankHoldApplies(bankVerified: boolean, dueDate: string, today: string, bankHoldDays: number): boolean {
  return !bankVerified && today >= addDays(dueDate, -bankHoldDays);
}

/** TDS on a payout: rounded to the rupee-paisa; net = gross − TDS. */
export function tdsMath(gross: number, tdsPercent: number): { gross: number; tdsPercent: number; tds: number; net: number } {
  const g = round2(gross);
  const tds = round2((g * tdsPercent) / 100);
  return { gross: g, tdsPercent, tds, net: round2(g - tds) };
}

/** Indian rupees for messages: ₹1,23,456.50 */
export const inr = (n: number): string => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

export const STAGE_LABEL: Record<StageStatus, string> = {
  UPCOMING: 'Upcoming', DUE: 'Due', PART_PAID: 'Part paid', PAID: 'Paid', OVERDUE: 'Overdue', DEFAULTED: 'Defaulted',
};
export const RETURN_LABEL: Record<ReturnStatus, string> = {
  UPCOMING: 'Upcoming', DUE_SOON: 'Due soon', DUE: 'Due', PART_SETTLED: 'Part settled', SETTLED: 'Settled', OVERDUE: 'Overdue', ON_HOLD: 'On hold',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "31 Dec 2026" for a YYYY-MM-DD day: notices and attention texts are read as written. */
export function dayText(day: string): string {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
