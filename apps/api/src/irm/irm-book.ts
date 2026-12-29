import { Pool, PoolClient } from 'pg';
import {
  ReturnStatus, StageStatus, bankHoldApplies, ymd, returnDaysOverdue, returnStatus, round2, splitByShare, stageDaysOverdue, stageStatus,
} from './irm-status';

type Db = Pool | PoolClient;

/** A stage payment that counts: received (Success) and not undone by a reversal. */
export const LIVE_STAGE_PAYMENT = `m.kind = 'STAGE_PAYMENT' AND m.status = 'SUCCESS' AND NOT EXISTS (SELECT 1 FROM prm.money_events rv WHERE rv.reverses_id = m.id)`;

/** Total received for each phase of one investment (all investors together). */
export async function stageReceivedByDeal(db: Db, dealId: string): Promise<Map<number, number>> {
  const { rows } = await db.query(`SELECT m.stage_no, sum(m.amount) AS s FROM prm.money_events m WHERE m.deal_id = $1 AND ${LIVE_STAGE_PAYMENT} GROUP BY m.stage_no`, [dealId]);
  return new Map(rows.map((r) => [Number(r.stage_no), Number(r.s)]));
}

export interface IrmSettings {
  graceDays: number; dueSoonDays: number; atRiskDays: number; bankHoldDays: number; tdsPercent: number; bankProofMaxBytes: number; deskPhone: string; deskHours: string;
  /** Site proof rules (IRM Phase 3, BR-PROOF-01..03). */
  proofMaxAccuracyM: number; proofMaxAgeHours: number; proofClockGapMinutes: number; proofMaxVideoSeconds: number; proofMaxPhotos: number; proofMaxVideos: number;
  /** Reminder schedule (Phase 4 jobs, BR-PAY-04 / BR-RET-06) and the material list (A10). */
  stageRemindBeforeDueDays: number; stageRemindBeforeEndDays: number; overdueRepeatDays: number; returnRemindBeforeDueDays: number; chunkKeepHours: number;
  materialList: string[];
  /** A10: the site radius "Set up project" starts with (metres, 0070). */
  siteRadiusM: number;
}

export async function irmSettings(db: Db): Promise<IrmSettings> {
  const { rows } = await db.query<{ key: string; value: unknown }>(`SELECT key, value FROM platform.system_settings WHERE key LIKE 'irm\\_%'`);
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, unknown>;
  return {
    graceDays: Number(v.irm_return_grace_days ?? 7), dueSoonDays: Number(v.irm_due_soon_days ?? 30), atRiskDays: Number(v.irm_at_risk_days ?? 30),
    bankHoldDays: Number(v.irm_bank_hold_days ?? 7), tdsPercent: Number(v.irm_default_tds_percent ?? 10), bankProofMaxBytes: Number(v.irm_bank_proof_max_bytes ?? 5_242_880),
    deskPhone: String(v.irm_desk_phone ?? ''), deskHours: String(v.irm_desk_hours ?? ''),
    proofMaxAccuracyM: Number(v.irm_proof_max_accuracy_m ?? 50), proofMaxAgeHours: Number(v.irm_proof_max_age_hours ?? 24),
    proofClockGapMinutes: Number(v.irm_proof_clock_gap_minutes ?? 10), proofMaxVideoSeconds: Number(v.irm_proof_max_video_seconds ?? 90),
    proofMaxPhotos: Number(v.irm_proof_max_photos ?? 10), proofMaxVideos: Number(v.irm_proof_max_videos ?? 3),
    stageRemindBeforeDueDays: Number(v.irm_stage_remind_before_due_days ?? 7), stageRemindBeforeEndDays: Number(v.irm_stage_remind_before_end_days ?? 3),
    overdueRepeatDays: Number(v.irm_overdue_repeat_days ?? 7), returnRemindBeforeDueDays: Number(v.irm_return_remind_before_due_days ?? 7),
    chunkKeepHours: Number(v.irm_chunk_keep_hours ?? 48),
    materialList: Array.isArray(v.irm_material_list) ? (v.irm_material_list as unknown[]).map(String) : [],
    siteRadiusM: Number(v.irm_default_site_radius_m ?? 2000),
  };
}

export interface BookStage {
  stageNo: number; percent: number; stageAmount: number; part: number; received: number; balance: number;
  dueDate: string; endDate: string; originalDueDate: string; originalEndDate: string; extended: boolean; dueMoved: boolean; defaulted: boolean; status: StageStatus; daysOverdue: number;
  payments: Array<{ id: string; amount: number; paidOn: string; mode: string; reference: string | null; legacy: boolean; receiptFileId: string | null }>;
}
/** Why a return waits when the only reason is the bank account (an admin hold gives its own reason). */
export const BANK_HOLD_REASON = 'Bank account not verified yet';

export interface BookReturn {
  id: string; yearNo: number; rowType: 'RETURN' | 'PRINCIPAL' | 'REFUND'; dueDate: string; rowAmount: number; part: number; settled: number; balance: number;
  status: ReturnStatus; daysOverdue: number; holdReason: string | null; bankHold: boolean;
  payouts: Array<{ id: string; gross: number; tds: number; net: number; paidOn: string; utr: string; legacy: boolean }>;
}
export interface Book {
  holdingId: string; investorId: string; investorName: string; dealId: string; dealCode: string | null; dealStatus: string; coInvestorId: string;
  projectId: string; projectName: string; location: string | null; sharePercent: number; committed: number; holdingStatus: string;
  gpName: string; gpCode: string | null; bankVerified: boolean;
  stages: BookStage[]; returns: BookReturn[];
  /** stillToCome = every unsettled row; returnsToCome = RETURN rows only; principalToCome = principal and refund rows. */
  totals: { committed: number; paid: number; balance: number; returnsSettled: number; stillToCome: number; returnsToCome: number; principalToCome: number };
}

const day = ymd;
const n = (v: unknown): number => Number(v ?? 0);

/**
 * Every holding's money picture: stage parts, what came in and its status; return parts, what was paid and its status.
 * Rows recorded before IRM (one row for the whole investment, no investor) count for each investor by their share.
 */
export async function loadBooks(db: Db, filter: { investorId?: string; dealIds?: string[]; holdingIds?: string[] }, today: string, s?: IrmSettings): Promise<Book[]> {
  const settings = s ?? (await irmSettings(db));
  const where: string[] = [];
  const args: unknown[] = [];
  if (filter.investorId) { args.push(filter.investorId); where.push(`h.investor_id = $${args.length}`); }
  if (filter.dealIds) { args.push(filter.dealIds); where.push(`h.deal_id = ANY($${args.length}::uuid[])`); }
  if (filter.holdingIds) { args.push(filter.holdingIds); where.push(`h.id = ANY($${args.length}::uuid[])`); }
  const holdings = (await db.query(
    `SELECT h.id, h.investor_id, h.deal_id, h.co_investor_id, h.share_percent, h.committed_amount, h.status, i.full_name,
            d.deal_code, d.status AS deal_status, g.project_id, p.name AS project_name, p.location, gp.full_name AS gp_name, gp.gp_id,
            coalesce(b.status = 'VERIFIED', false) AS bank_verified
       FROM irm.holdings h JOIN irm.investors i ON i.id = h.investor_id JOIN prm.deals d ON d.id = h.deal_id
       JOIN prm.gpi_details g ON g.deal_id = d.id JOIN prm.projects p ON p.id = g.project_id
       JOIN partner.growth_partners gp ON gp.id = d.growth_partner_id LEFT JOIN irm.investor_bank b ON b.investor_id = h.investor_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.name, d.deal_code, i.full_name`, args)).rows;
  if (!holdings.length) return [];
  const dealIds = [...new Set(holdings.map((h) => h.deal_id as string))];
  const holdingIds = holdings.map((h) => h.id as string);
  const [people, stages, money, overrides, returns, payouts, holds] = await Promise.all([
    db.query('SELECT id, deal_id, share_percent FROM prm.co_investors WHERE deal_id = ANY($1::uuid[]) ORDER BY deal_id, sort_order, id', [dealIds]),
    db.query('SELECT deal_id, stage_no, percent, amount, due_date, end_date FROM prm.investment_stages WHERE deal_id = ANY($1::uuid[]) ORDER BY stage_no', [dealIds]),
    db.query(`SELECT m.id, m.deal_id, m.kind, m.stage_no, m.return_id, m.co_investor_id, m.amount, m.paid_on, m.mode, m.reference, m.receipt_file_id
                FROM prm.money_events m
               WHERE m.deal_id = ANY($1::uuid[]) AND m.status = 'SUCCESS' AND m.kind IN ('STAGE_PAYMENT', 'RETURN_PAYOUT')
                 AND NOT EXISTS (SELECT 1 FROM prm.money_events rv WHERE rv.reverses_id = m.id)
               ORDER BY m.paid_on, m.created_at`, [dealIds]),
    db.query(`SELECT DISTINCT ON (holding_id, stage_no) holding_id, stage_no, new_due_date, new_end_date, defaulted FROM irm.stage_overrides
               WHERE holding_id = ANY($1::uuid[]) ORDER BY holding_id, stage_no, decided_at DESC`, [holdingIds]),
    db.query(`SELECT id, deal_id, year_no, row_type, due_date, amount FROM prm.investment_returns WHERE deal_id = ANY($1::uuid[]) ORDER BY due_date, (row_type <> 'RETURN'), year_no`, [dealIds]),
    db.query(`SELECT p.id, p.holding_id, p.return_id, p.gross, p.tds_amount, p.net, p.paid_on, p.utr FROM irm.payouts p
               WHERE p.holding_id = ANY($1::uuid[]) AND p.kind = 'PAYOUT' AND NOT EXISTS (SELECT 1 FROM irm.payouts r WHERE r.reverses_id = p.id)
               ORDER BY p.paid_on, p.created_at`, [holdingIds]),
    db.query(`SELECT DISTINCT ON (holding_id, return_id) holding_id, return_id, on_hold, reason FROM irm.return_holds
               WHERE holding_id = ANY($1::uuid[]) ORDER BY holding_id, return_id, decided_at DESC`, [holdingIds]),
  ]);

  return holdings.map((h): Book => {
    const dealPeople = people.rows.filter((p) => p.deal_id === h.deal_id);
    const idx = dealPeople.findIndex((p) => p.id === h.co_investor_id);
    const partOf = (amount: number) => (idx < 0 ? round2((amount * n(h.share_percent)) / 100) : splitByShare(amount, dealPeople.map((p) => n(p.share_percent)))[idx]);
    const mine = money.rows.filter((m) => m.deal_id === h.deal_id && (m.co_investor_id === h.co_investor_id || m.co_investor_id === null));
    const bankVerified = !!h.bank_verified;

    const bookStages = stages.rows.filter((x) => x.deal_id === h.deal_id).map((x): BookStage => {
      const stageNo = Number(x.stage_no);
      const ov = overrides.rows.find((o) => o.holding_id === h.id && Number(o.stage_no) === stageNo);
      const pays = mine.filter((m) => m.kind === 'STAGE_PAYMENT' && Number(m.stage_no) === stageNo)
        .map((m) => ({ id: m.id, amount: m.co_investor_id ? n(m.amount) : partOf(n(m.amount)), paidOn: day(m.paid_on), mode: m.mode, reference: m.reference, legacy: !m.co_investor_id, receiptFileId: m.receipt_file_id }));
      const part = partOf(n(x.amount));
      const received = round2(pays.reduce((a, p) => a + p.amount, 0));
      const endDate = ov?.new_end_date ? day(ov.new_end_date) : day(x.end_date);
      const dueDate = ov?.new_due_date ? day(ov.new_due_date) : day(x.due_date);
      const status = stageStatus({ part, received, dueDate, endDate, defaulted: !!ov?.defaulted, today });
      return {
        stageNo, percent: n(x.percent), stageAmount: n(x.amount), part, received, balance: round2(Math.max(0, part - received)),
        dueDate, endDate, originalDueDate: day(x.due_date), originalEndDate: day(x.end_date), extended: endDate !== day(x.end_date), dueMoved: dueDate !== day(x.due_date), defaulted: !!ov?.defaulted, status,
        daysOverdue: status === 'OVERDUE' ? stageDaysOverdue(endDate, today) : 0, payments: pays,
      };
    });

    const bookReturns = returns.rows.filter((r) => r.deal_id === h.deal_id).map((r): BookReturn => {
      const legacy = mine.filter((m) => m.kind === 'RETURN_PAYOUT' && m.return_id === r.id)
        .map((m) => { const a = partOf(n(m.amount)); return { id: m.id, gross: a, tds: 0, net: a, paidOn: day(m.paid_on), utr: m.reference ?? '', legacy: true }; });
      const paid = payouts.rows.filter((p) => p.holding_id === h.id && p.return_id === r.id)
        .map((p) => ({ id: p.id, gross: n(p.gross), tds: n(p.tds_amount), net: n(p.net), paidOn: day(p.paid_on), utr: p.utr, legacy: false }));
      const all = [...legacy, ...paid];
      const part = partOf(n(r.amount));
      const settled = round2(all.reduce((a, p) => a + p.gross, 0));
      const hold = holds.rows.find((x) => x.holding_id === h.id && x.return_id === r.id);
      const adminHold = !!hold?.on_hold;
      const bankHold = bankHoldApplies(bankVerified, day(r.due_date), today, settings.bankHoldDays);
      const status = returnStatus({ amount: part, settled, dueDate: day(r.due_date), today, graceDays: settings.graceDays, dueSoonDays: settings.dueSoonDays, adminHold, bankHold });
      return {
        id: r.id, yearNo: Number(r.year_no), rowType: r.row_type, dueDate: day(r.due_date), rowAmount: n(r.amount), part, settled, balance: round2(Math.max(0, part - settled)),
        status, daysOverdue: status === 'OVERDUE' ? returnDaysOverdue(day(r.due_date), settings.graceDays, today) : 0,
        holdReason: adminHold ? hold.reason : status === 'ON_HOLD' && bankHold ? BANK_HOLD_REASON : null, bankHold, payouts: all,
      };
    });

    const committed = round2(bookStages.reduce((a, x) => a + x.part, 0));
    const paid = round2(bookStages.reduce((a, x) => a + x.received, 0));
    return {
      holdingId: h.id, investorId: h.investor_id, investorName: h.full_name, dealId: h.deal_id, dealCode: h.deal_code, dealStatus: h.deal_status, coInvestorId: h.co_investor_id,
      projectId: h.project_id, projectName: h.project_name, location: h.location, sharePercent: n(h.share_percent), committed: committed || n(h.committed_amount), holdingStatus: h.status,
      gpName: h.gp_name, gpCode: h.gp_id, bankVerified,
      stages: bookStages, returns: bookReturns,
      totals: {
        committed: committed || n(h.committed_amount), paid, balance: round2(Math.max(0, committed - paid)),
        returnsSettled: round2(bookReturns.reduce((a, r) => a + r.settled, 0)),
        stillToCome: round2(bookReturns.filter((r) => r.status !== 'SETTLED').reduce((a, r) => a + r.balance, 0)),
        returnsToCome: round2(bookReturns.filter((r) => r.status !== 'SETTLED' && r.rowType === 'RETURN').reduce((a, r) => a + r.balance, 0)),
        principalToCome: round2(bookReturns.filter((r) => r.status !== 'SETTLED' && r.rowType !== 'RETURN').reduce((a, r) => a + r.balance, 0)),
      },
    };
  });
}

/**
 * The dates of each phase not fully paid yet, after Admin's changes: the earliest among the investors who still owe.
 * PRM works per investment, so it asks this before calling a phase overdue. An investment with an investor who has no
 * IRM account is left out (its own schedule applies).
 */
export async function movedStageDates(db: Db, dealIds: string[], today: string): Promise<Map<string, Map<number, { dueDate: string; endDate: string }>>> {
  const out = new Map<string, Map<number, { dueDate: string; endDate: string }>>();
  if (!dealIds.length) return out;
  const books = await loadBooks(db, { dealIds }, today);
  const people = new Map((await db.query('SELECT deal_id, count(*)::int AS n FROM prm.co_investors WHERE deal_id = ANY($1::uuid[]) GROUP BY deal_id', [dealIds])).rows.map((r) => [r.deal_id as string, r.n as number]));
  for (const id of dealIds) {
    const mine = books.filter((b) => b.dealId === id);
    if (!mine.length || mine.length < (people.get(id) ?? 0)) continue;
    const dates = new Map<number, { dueDate: string; endDate: string }>();
    for (const s of mine.flatMap((b) => b.stages.filter((x) => x.part > 0 && x.status !== 'PAID'))) {
      const d = dates.get(s.stageNo);
      dates.set(s.stageNo, { dueDate: d && d.dueDate < s.dueDate ? d.dueDate : s.dueDate, endDate: d && d.endDate < s.endDate ? d.endDate : s.endDate });
    }
    out.set(id, dates);
  }
  return out;
}
