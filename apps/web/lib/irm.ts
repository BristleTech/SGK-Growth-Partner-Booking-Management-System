/**
 * IRM (Layer 3) shared pieces for the investor panel and the staff IRM screens: the shapes the API returns, money and
 * date wording, status badges and the payout-advice PDF.
 */
import { ExportDoc, exportDocument, exportedAt } from './report-export';

export interface InvestorMe { actorType: 'INVESTOR'; id: string; fullName: string; mobile: string; email: string; status: string }

export type StageStatus = 'UPCOMING' | 'DUE' | 'PART_PAID' | 'PAID' | 'OVERDUE' | 'DEFAULTED';
export type ReturnStatus = 'UPCOMING' | 'DUE_SOON' | 'DUE' | 'PART_SETTLED' | 'SETTLED' | 'OVERDUE' | 'ON_HOLD';

export interface Stage {
  stageNo: number; percent: number; stageAmount: number; part: number; received: number; balance: number;
  dueDate: string; endDate: string; originalEndDate: string; extended: boolean; defaulted: boolean; status: StageStatus; statusLabel: string; daysOverdue: number;
  payments: Array<{ id: string; amount: number; paidOn: string; mode: string; reference: string | null; receiptFileId: string | null }>;
}
export interface Ret {
  id: string; yearNo: number; rowType: 'RETURN' | 'PRINCIPAL' | 'REFUND'; rowLabel: string; dueDate: string; rowAmount: number; part: number; settled: number; balance: number;
  status: ReturnStatus; statusLabel: string; daysOverdue: number; holdReason: string | null; bankHold: boolean;
  payouts: Array<{ id: string; gross: number; tds: number; net: number; paidOn: string; utr: string; legacy?: boolean }>;
}
export interface Totals { committed: number; paid: number; balance: number; returnsSettled: number; stillToCome: number }
export interface HoldingCard {
  dealId: string; dealCode: string | null; projectId: string; projectName: string; location: string | null; sharePercent: number; status: string; totals: Totals;
  nextPayment: { stageNo: number; amount: number; dueDate: string; endDate: string; status: StageStatus; statusLabel: string } | null;
  nextReturn: { id: string; rowType: string; rowLabel: string; yearNo: number; amount: number; dueDate: string; status: ReturnStatus; statusLabel: string } | null;
}
export interface ProjectView extends HoldingCard {
  project: { name: string; location: string | null; tenureMonths: number | null; paymentTerms: string | null };
  gp: { name: string; gpId: string | null };
  stages: Stage[]; returns: Ret[];
  documents: Array<{ id: string; kind: string; name: string; mimeType: string; at: string }>;
}
export interface Bank {
  holderName: string; accountMasked: string; accountLast4: string; ifsc: string; bankName: string | null;
  status: 'PENDING' | 'VERIFIED' | 'REJECTED'; rejectReason: string | null; submittedAt: string | null; verifiedAt: string | null;
}
export interface Desk { phone: string | null; hours: string | null }
export interface Home {
  name: string; today: string;
  totals: { invested: number; paid: number; balance: number; returnsReceived: number; stillToCome: number };
  projects: number; attention: Array<{ kind: string; text: string; dealId?: string }>;
  nextPayment: { projectName: string; dealId: string; stageNo: number; amount: number; dueDate: string; endDate: string; status: StageStatus; statusLabel: string } | null;
  nextReturn: { projectName: string; dealId: string; rowType: string; rowLabel: string; yearNo: number; amount: number; dueDate: string; status: ReturnStatus; statusLabel: string } | null;
  unread: number; bank: { status: Bank['status']; accountMasked: string } | null; desk: Desk;
}
export interface MoneyItem {
  type: 'PAID_IN' | 'PAID_OUT'; id: string; projectName: string; dealId: string; label: string; amount: number; gross?: number; tds?: number;
  on: string; reference: string | null; hasReceipt: boolean;
}
export interface Profile {
  fullName: string; mobile: string; email: string; panMasked: string; whatsappOptIn: boolean; memberSince: string | null; bank: Bank | null;
  nominees: Array<{ name: string; relation: string | null; projectName: string }>; desk: Desk; bankHoldDays: number;
}
export interface Advice {
  id: string; investorName: string; panMasked: string; dealCode: string | null; projectName: string; rowType: string; rowLabel: string; yearNo: number; dueDate: string;
  gross: number; tdsPercent: number; tds: number; net: number; paidOn: string; mode: string; utr: string;
  bank: { holderName: string; accountLast4: string; ifsc: string; bankName: string | null }; receiptFileId: string | null; reversed: boolean;
}

/** "₹1,00,000" (Indian grouping; paise only when there are any). */
export const inr = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: Number(n) % 1 ? 2 : 0 })}`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A calendar day (YYYY-MM-DD) as "14 Oct 2026"; the year is left out when it is the current year and short is asked. */
export function day(ymd: string | null | undefined, short = false): string {
  if (!ymd) return '—';
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const thisYear = new Date().getFullYear();
  return short && y === thisYear ? `${d} ${MONTHS[m - 1]}` : `${d} ${MONTHS[m - 1]} ${y}`;
}

const STAGE_TONE: Record<StageStatus, string> = { UPCOMING: 'neutral', DUE: 'pending', PART_PAID: 'pending', PAID: 'ok', OVERDUE: 'bad', DEFAULTED: 'bad' };
const RETURN_TONE: Record<ReturnStatus, string> = { UPCOMING: 'neutral', DUE_SOON: 'info', DUE: 'pending', PART_SETTLED: 'pending', SETTLED: 'ok', OVERDUE: 'bad', ON_HOLD: 'pending' };
export const stageBadge = (s: StageStatus) => `badge badge-${STAGE_TONE[s] ?? 'neutral'}`;
export const returnBadge = (s: ReturnStatus) => `badge badge-${RETURN_TONE[s] ?? 'neutral'}`;
export const BANK_LABEL: Record<Bank['status'], string> = { PENDING: 'Being checked', VERIFIED: 'Verified', REJECTED: 'Needs a fix' };
export const bankBadge = (s: Bank['status']) => `badge badge-${s === 'VERIFIED' ? 'ok' : s === 'REJECTED' ? 'bad' : 'pending'}`;

export const returnTitle = (r: { rowType: string; rowLabel?: string; yearNo: number }) =>
  r.rowType === 'PRINCIPAL' ? 'Principal' : r.rowType === 'REFUND' ? 'Refund' : `Return · year ${r.yearNo}`;

/** The payout advice as a PDF made in the browser (the PDF font has no ₹ sign, so it writes Rs). */
export async function downloadAdvice(a: Advice): Promise<void> {
  const rs = (n: number) => `Rs ${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  const doc: ExportDoc = {
    title: 'Payout advice',
    meta: [['From', 'Shri Gurukeshav Projects'], ['Made', exportedAt()]],
    sections: [
      {
        title: 'Investor',
        kpis: [['Name', a.investorName], ['PAN', a.panMasked], ['Project', a.projectName], ['Investment', a.dealCode ?? '—']],
        tables: [],
      },
      {
        title: 'Payout',
        kpis: [
          ['For', returnTitle(a)], ['Due on', day(a.dueDate)], ['Paid on', day(a.paidOn)], ['Gross amount', rs(a.gross)],
          [`TDS (${a.tdsPercent}%)`, rs(a.tds)], ['Net paid', rs(a.net)], ['Mode', a.mode], ['UTR', a.utr],
        ],
        tables: [],
      },
      {
        title: 'Paid to',
        kpis: [['Account holder', a.bank.holderName], ['Account', `XXXX${a.bank.accountLast4}`], ['IFSC', a.bank.ifsc], ['Bank', a.bank.bankName ?? '—']],
        tables: [],
        note: a.reversed ? 'This payout was reversed by SGK Accounts.' : 'TDS is deducted under the Income-tax Act and shows in your Form 26AS.',
      },
    ],
  };
  await exportDocument(doc, 'PDF', `SGK payout advice ${a.paidOn}`);
}
