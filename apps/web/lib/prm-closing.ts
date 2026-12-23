/** GP PRM Phases 3–5: types and labels for the go-ahead, physical stages, commission, investments and reports. */
import { ApiCallError } from './api';

export interface Appointment {
  id: string; purpose: string; placeType: 'SGK_OFFICE' | 'SUB_REGISTRAR'; officeName: string | null; address: string | null; mapUrl: string | null;
  subRegistrarName: string | null; contactName: string | null; contactPhone: string | null; visitAt: string; note: string | null; cancelled: boolean;
}
export type PayStatus = 'SUCCESS' | 'FAILED' | 'HOLD';
export interface Payment { kind: string; stageNo: number | null; returnId: string | null; amount: number; paidOn: string; mode: string; reference: string | null; receiptFileId: string | null; status: PayStatus; note: string | null }
export type MarkStep = 'ADVANCE' | 'REGISTRATION' | 'AGREEMENT' | 'CLOSE' | 'PAYOUT';
export interface StepMark { mark: 'FAILED' | 'HOLD'; note: string; proofFileId: string | null; at: string; by: string }
export interface Nominee {
  fullName: string; relation: string; mobile: string | null; holderName: string | null; account: string | null; ifsc: string | null; bankName: string | null;
  consentAt: string; deathRecordedAt: string | null; deathProofFileId: string | null; canRecordDeath: boolean;
}
/** One commission line: earned on one investor phase payment SGK received (wholeDeal = paid the old way, at Close). */
export interface CommissionLine {
  id: string; stageNo: number | null; fromDealCode: string | null; receivedOn: string | null; base: number; ratePercent: number; gross: number;
  tdsPercent: number; tds: number; net: number; status: 'DUE' | 'PAID'; paidOn: string | null; utr: string | null; accountLast4: string | null; wholeDeal: boolean;
}
/** What SGK owes the landowner for one received phase payment (staff, land deals only). */
export interface LandownerLine {
  id: string; fromDealCode: string; stageNo: number; receivedOn: string; received: number; landPart: number; gplCommission: number; gpiCommission: number;
  /** SGK's Advance taken back from this payment (the landowner already had it). */
  advanceRecovered: number; amount: number; status: 'DUE' | 'PAID'; paidOn: string | null; mode: string | null; utr: string | null;
}
export interface CommissionLines {
  lines: CommissionLine[];
  totals: { net: number; paid: number; due: number };
  /** How much of the money behind the commission has come in: the land price (GPL) or the investment (GPI). */
  progress: { kind: 'LAND' | 'INVESTMENT'; total: number | null; received: number | null; projectName: string | null };
  landowner?: LandownerLine[] | null;
  canPayout?: boolean;
}
export interface ClosingPart {
  goAhead: { at: string; message: string | null; confirmedAt: string | null; reminders: number; daysWaiting: number | null } | null;
  appointments: Appointment[]; nextVisit: Appointment | null; payments: Payment[];
  milestones: Partial<Record<'REGISTRATION' | 'AGREEMENT', { doneOn: string; reference: string | null; fileId: string | null }>>;
  finalAmount: number | null; acceptedPrice?: number | null; accountEntryRef: string | null; closedAt: string | null; commissionLines: CommissionLines; tdsPercent: number;
  marks: Partial<Record<MarkStep, StepMark>>; currentStep: MarkStep | null;
}
export interface PartnerClosing extends ClosingPart { canConfirm: boolean }
export interface StaffClosing extends ClosingPart {
  bank: { holderName: string; account: string; ifsc: string; bankName: string | null } | null;
  /** Where commission goes: the partner, or the nominee once the partner's death is recorded. */
  payee: { paidTo: 'PARTNER' | 'NOMINEE'; nomineeName: string | null; holderName: string; account: string; ifsc: string; bankName: string | null } | null;
  nominee: Nominee | null;
  offices: Array<{ id: string; name: string; address: string }>;
  withdrawGoAheadAfterDays: number;
  closing: { finalDecision: boolean; withdrawGoAhead: boolean; bookVisit: boolean; advance: boolean; advanceWaitsForPrice?: boolean; registration: boolean; agreement: boolean; close: boolean; payout: boolean; landownerPayout?: boolean };
}

export type StageState = 'PAID' | 'PART_PAID' | 'NOT_COMMITTED' | 'OVERDUE' | 'DUE' | 'UPCOMING' | 'HOLD' | 'FAILED';
export interface MoneyStatus { status: PayStatus; amount: number; on: string; note: string | null; proofFileId: string | null }
export interface InvStage { stageNo: number; percent: number; amount: number; dueDate: string; endDate: string; committed: boolean; paidAmount: number | null; paidOn: string | null; state: StageState; payment?: MoneyStatus | null }
export interface InvReturn { id: string; yearNo: number; dueDate: string; kind: 'PERCENT' | 'AMOUNT'; value: number; amount: number; note: string | null; state: 'PAID' | 'PART_PAID' | 'DUE' | 'UPCOMING' | 'HOLD' | 'FAILED'; paidOn: string | null; payment?: MoneyStatus | null }
export interface CoKyc { status: 'VERIFIED' | 'REJECTED' | 'PENDING' | 'MISSING'; note: string | null; checkedBy?: string | null }
export interface CoInvestor {
  id: string; fullName: string; mobile: string | null; relation: string | null; sharePercent: number; panNumber: string | null; isAdult: boolean; consent: boolean;
  /** The investor's email; acceptedAt = they accepted the amount and their share by email code. */
  email: string | null; acceptedAt: string | null; acceptedAmount: number | null;
  /** The investor's nominee; their KYC files are in files (NOMINEE_PHOTO / NOMINEE_AADHAAR / NOMINEE_PAN). */
  nominee: { fullName: string | null; relation: string | null; mobile: string | null };
  files: Array<{ id: string; kind: string; name: string; sizeBytes: number; mimeType: string; aadhaarLast4: string | null; canOpen: boolean }>;
  kyc: Record<'PHOTO' | 'AADHAAR' | 'PAN', CoKyc>;
}
export interface Investment {
  project: { id: string; name: string; location: string; tenureMonths: number; paymentTerms: string; projectValue: number };
  amount: number | null; commission: { ratePercent: number; amount: number } | null;
  stages: InvStage[]; returns: InvReturn[]; coInvestors: CoInvestor[];
  canSchedule?: boolean; canRecordPayments?: boolean; modes?: string[]; openBefore?: number; openAfter?: number;
}

export interface ScheduleStage { stageNo?: number; percent: number | null; dueDate: string | null; endDate: string | null }
export interface ScheduleReturn { id?: string; yearNo: number; dueDate: string | null; kind: 'PERCENT' | 'AMOUNT'; value: number | null; note: string | null; rowType?: 'RETURN' | 'PRINCIPAL' | 'REFUND' }

export const MODES = ['NEFT', 'RTGS', 'IMPS', 'UPI', 'CHEQUE', 'DD', 'CASH', 'OTHER'];
export const PURPOSE_LABEL: Record<string, string> = { ADVANCE: 'Advance payment', REGISTRATION: 'Registration', AGREEMENT: 'Agreement signing', OTHER: 'Other' };
export const STAGE_TONE: Record<StageState, [string, string]> = {
  PAID: ['badge-ok', 'Paid'], PART_PAID: ['badge-pending', 'Part paid'], OVERDUE: ['badge-bad', 'Overdue'], DUE: ['badge-pending', 'Due now'], UPCOMING: ['badge-info', 'Upcoming'], NOT_COMMITTED: ['badge-neutral', 'Not committed yet'],
  HOLD: ['badge-pending', 'On hold'], FAILED: ['badge-bad', 'Failed'],
};
export const RETURN_TONE: Record<InvReturn['state'], [string, string]> = {
  PAID: ['badge-ok', 'Paid'], PART_PAID: ['badge-pending', 'Part paid'], DUE: ['badge-pending', 'Due'], UPCOMING: ['badge-info', 'Upcoming'], HOLD: ['badge-pending', 'On hold'], FAILED: ['badge-bad', 'Failed'],
};
export const PAY_STATUS_LABEL: Record<PayStatus, string> = { SUCCESS: 'Success', FAILED: 'Failed', HOLD: 'On hold' };
export const CO_KYC_FILE: Record<'PHOTO' | 'AADHAAR' | 'PAN', string> = { PHOTO: 'CO_INVESTOR_PHOTO', AADHAAR: 'CO_INVESTOR_AADHAAR', PAN: 'CO_INVESTOR_PAN' };
export const NOMINEE_KYC_FILE: Record<'PHOTO' | 'AADHAAR' | 'PAN', string> = { PHOTO: 'NOMINEE_PHOTO', AADHAAR: 'NOMINEE_AADHAAR', PAN: 'NOMINEE_PAN' };

export const todayIst = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
export const fmtDay = (d: string | null | undefined) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
export const fmtWhen = (iso: string) => `${fmtDay(iso.slice(0, 10))} ${new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;

/** The first field message of a validation error, or the error's own message. */
export function errorText(e: unknown, fallback = 'Something went wrong.'): string {
  if (e instanceof ApiCallError) {
    const f = e.details?.fields as Record<string, string> | undefined;
    return f && Object.keys(f).length ? Object.values(f)[0] : e.message;
  }
  return fallback;
}
