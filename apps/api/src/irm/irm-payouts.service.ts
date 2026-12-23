import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { MODES } from '../prm/prm-closing.service';
import { inTx } from '../prm/prm-gpl.service';
import { irmSettings, loadBooks } from './irm-book';
import { IrmFilesService, Upload } from './irm-files.service';
import { IRM_PERMISSION } from './irm-permissions';
import { StatementData, advicePdf, fyOf, fyRange, statementPdf } from './irm-pdf';
import { RETURN_LABEL, ReturnStatus, dayText, inr, round2, tdsMath, todayIst, ymd } from './irm-status';

const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const ROW_LABEL: Record<string, string> = { RETURN: 'Return', PRINCIPAL: 'Principal', REFUND: 'Refund' };

/**
 * IRM payouts (screen A06): money SGK pays each investor for a return row (yearly return, principal or refund), with TDS,
 * into their verified bank account. The bank details used are copied onto the payout. A wrong payout is undone by a
 * reversal row, never edited. Admin can put one investor's return On hold with a reason the investor sees.
 */
@Injectable()
export class IrmPayoutsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly files: IrmFilesService) {}

  private staffAudit(c: PoolClient, actor: StaffContext, meta: RequestMeta, action: string, investorId: string, extra: Record<string, unknown>) {
    return this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType: 'irm_investor', entityId: investorId,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }

  /**
   * A06: one row per investor per return row, with filters and totals. Each row carries the bank state (Verified / Waiting
   * for check / Rejected / Not added); staff who record payouts also get the destination (holder, masked account, IFSC,
   * verified date) for the Record payout form. The full account number is never returned here.
   */
  async list(q: Record<string, unknown>, actor?: StaffContext) {
    const today = todayIst();
    const s = await irmSettings(this.pool);
    const books = await loadBooks(this.pool, {}, today, s);
    const canPay = !!actor?.permissions.includes(IRM_PERMISSION.payoutRecord);
    const banks = new Map((await this.pool.query(`SELECT investor_id, holder_name, account_last4, ifsc, bank_name, status, verified_at FROM irm.investor_bank`)).rows
      .map((b) => [b.investor_id as string, b]));
    const bankOf = (investorId: string) => {
      const b = banks.get(investorId);
      return {
        bankStatus: (b?.status ?? 'NONE') as 'VERIFIED' | 'PENDING' | 'REJECTED' | 'NONE',
        destination: canPay && b ? { holderName: b.holder_name as string, accountMasked: `••••${b.account_last4}`, ifsc: b.ifsc as string, bankName: (b.bank_name ?? null) as string | null, verifiedAt: b.status === 'VERIFIED' && b.verified_at ? ymd(b.verified_at) : null } : null,
      };
    };
    const status = typeof q.status === 'string' ? q.status : '';
    const project = typeof q.projectId === 'string' && UUID_RE.test(q.projectId) ? q.projectId : '';
    const kind = typeof q.rowType === 'string' ? q.rowType : '';
    const search = typeof q.q === 'string' ? q.q.trim().toLowerCase() : '';
    const rows = books.flatMap((b) => b.returns.map((r) => ({
      holdingId: b.holdingId, investorId: b.investorId, investorName: b.investorName, dealId: b.dealId, dealCode: b.dealCode, projectId: b.projectId, projectName: b.projectName,
      returnId: r.id, yearNo: r.yearNo, rowType: r.rowType, rowLabel: ROW_LABEL[r.rowType], dueDate: r.dueDate, part: r.part, settled: r.settled, balance: r.balance,
      status: r.status, statusLabel: RETURN_LABEL[r.status], daysOverdue: r.daysOverdue, holdReason: r.holdReason, bankHold: r.bankHold, bankVerified: b.bankVerified, payouts: r.payouts,
      ...bankOf(b.investorId),
    })));
    const open: ReturnStatus[] = ['DUE', 'DUE_SOON', 'PART_SETTLED', 'OVERDUE', 'ON_HOLD'];
    const items = rows.filter((r) => (status === 'OPEN' ? open.includes(r.status) : !status || r.status === status)
      && (!project || r.projectId === project) && (!kind || r.rowType === kind)
      && (!search || r.investorName.toLowerCase().includes(search) || (r.dealCode ?? '').toLowerCase().includes(search)));
    const sum = (xs: typeof rows) => round2(xs.reduce((a, r) => a + r.balance, 0));
    const month = today.slice(0, 7);
    return {
      today, tdsPercent: s.tdsPercent, graceDays: s.graceDays, modes: MODES,
      summary: {
        dueSoon: sum(rows.filter((r) => r.status === 'DUE_SOON')), due: sum(rows.filter((r) => r.status === 'DUE' || r.status === 'PART_SETTLED')),
        overdue: sum(rows.filter((r) => r.status === 'OVERDUE')), overdueCount: rows.filter((r) => r.status === 'OVERDUE').length,
        onHold: rows.filter((r) => r.status === 'ON_HOLD').length,
        paidThisMonth: round2(rows.flatMap((r) => r.payouts).filter((p) => p.paidOn.startsWith(month)).reduce((a, p) => a + p.net, 0)),
      },
      projects: [...new Map(books.map((b) => [b.projectId, b.projectName])).entries()].map(([id, name]) => ({ id, name })),
      items: items.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.investorName.localeCompare(b.investorName)),
    };
  }

  /** Records a payout to one investor for one return row (irm.payout.record). The bank account must be verified. */
  async record(actor: StaffContext, holdingId: string, returnId: string, body: Record<string, unknown>, file: Upload | undefined, meta: RequestMeta) {
    if (!UUID_RE.test(holdingId) || !UUID_RE.test(returnId)) throw new ApiError('NOT_FOUND');
    const fields: Record<string, string> = {};
    const gross = Number(typeof body.gross === 'string' ? body.gross.replace(/,/g, '') : body.gross);
    if (!Number.isFinite(gross) || gross <= 0) fields.gross = 'Enter the amount before TDS';
    const tdsPercent = body.tdsPercent === undefined || body.tdsPercent === '' ? null : Number(body.tdsPercent);
    if (tdsPercent !== null && (!Number.isFinite(tdsPercent) || tdsPercent < 0 || tdsPercent > 100)) fields.tdsPercent = 'TDS is 0 to 100%';
    if (!isDay(body.paidOn)) fields.paidOn = 'Choose the date';
    else if ((body.paidOn as string) > todayIst()) fields.paidOn = 'The date cannot be in the future';
    const mode = String(body.mode ?? '');
    if (!(MODES as readonly string[]).includes(mode)) fields.mode = 'Choose how it was paid';
    const utr = text(body.utr, 40);
    if (!utr) fields.utr = 'Enter the UTR / reference';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return inTx(this.pool, async (c) => {
      const h = (await c.query('SELECT h.id, h.investor_id, h.deal_id FROM irm.holdings h WHERE h.id = $1 FOR UPDATE', [holdingId])).rows[0];
      if (!h) throw new ApiError('NOT_FOUND');
      const d = (await c.query('SELECT status FROM prm.deals WHERE id = $1', [h.deal_id])).rows[0];
      if (!['AGREEMENT_DONE', 'CLOSED', 'COMMISSION_PAID'].includes(d.status)) throw new ApiError('INVALID_STATE_TRANSITION', { status: d.status }, 'Returns are paid after the Agreement.');
      const s = await irmSettings(c);
      const book = (await loadBooks(c, { holdingIds: [h.id] }, todayIst(), s))[0];
      const r = book?.returns.find((x) => x.id === returnId);
      if (!r) throw new ApiError('NOT_FOUND');
      if (gross > r.balance + 0.005) throw new ApiError('VALIDATION_FAILED', { fields: { gross: r.balance <= 0 ? 'This is already settled' : `Only ${inr(r.balance)} is left to pay` } });
      const bank = (await c.query(`SELECT holder_name, account_last4, ifsc, bank_name, status FROM irm.investor_bank WHERE investor_id = $1`, [h.investor_id])).rows[0];
      if (bank?.status !== 'VERIFIED') throw new ApiError('INVALID_STATE_TRANSITION', { bank: bank?.status ?? 'NONE' }, 'The investor\'s bank account is not verified yet.');
      const holdNow = (await c.query(`SELECT on_hold, reason FROM irm.return_holds WHERE holding_id = $1 AND return_id = $2 ORDER BY decided_at DESC LIMIT 1`, [h.id, returnId])).rows[0];
      if (holdNow?.on_hold) throw new ApiError('INVALID_STATE_TRANSITION', {}, `This return is on hold: ${holdNow.reason}. Release it first.`);
      const m = tdsMath(gross, tdsPercent ?? s.tdsPercent);
      const snapshot = { holderName: bank.holder_name, accountLast4: bank.account_last4, ifsc: bank.ifsc, bankName: bank.bank_name };
      const note = text(body.note, 500) || null;
      const receipt = file ? await this.files.store(c, { kind: 'PAYOUT_RECEIPT', file, investorId: h.investor_id, uploadedBy: { type: 'STAFF', id: actor.staffId } }) : null;
      const p = (await c.query(
        `INSERT INTO irm.payouts (holding_id, return_id, kind, gross, tds_percent, tds_amount, net, paid_on, mode, utr, bank_snapshot, receipt_file_id, reason, recorded_by)
         VALUES ($1, $2, 'PAYOUT', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
        [h.id, returnId, m.gross, m.tdsPercent, m.tds, m.net, body.paidOn, mode, utr, JSON.stringify(snapshot), receipt?.id ?? null, note, actor.staffId])).rows[0];
      const label = `${ROW_LABEL[r.rowType]}${r.rowType === 'RETURN' ? ` year ${r.yearNo}` : ''}`;
      await this.staffAudit(c, actor, meta, 'IRM_PAYOUT_RECORDED', h.investor_id, {
        after: { payoutId: p.id, holdingId: h.id, returnId, ...m, paidOn: body.paidOn, mode, utr, bank: snapshot },
        metadata: { dealId: h.deal_id, investorNotice: { headline: 'Money sent to your bank', message: `${label}: ${inr(m.net)} sent to your account ending ${bank.account_last4} on ${dayText(String(body.paidOn))} (TDS ${inr(m.tds)}). UTR ${utr}.` } },
      });
      return { id: p.id, ...m };
    });
  }

  /** Undoes a payout recorded by mistake (irm.payout.record): a REVERSAL row with the same amounts and a reason. */
  async reverse(actor: StaffContext, payoutId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const reason = text(body.reason, 500);
    if (!reason) throw new ApiError('VALIDATION_FAILED', { fields: { reason: 'Write why this payout is being reversed' } });
    if (!UUID_RE.test(payoutId)) throw new ApiError('NOT_FOUND');
    return inTx(this.pool, async (c) => {
      const p = (await c.query(`SELECT p.*, h.investor_id, h.deal_id FROM irm.payouts p JOIN irm.holdings h ON h.id = p.holding_id WHERE p.id = $1 FOR UPDATE OF h`, [payoutId])).rows[0];
      if (!p || p.kind !== 'PAYOUT') throw new ApiError('NOT_FOUND');
      if ((await c.query('SELECT 1 FROM irm.payouts WHERE reverses_id = $1', [payoutId])).rowCount) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'This payout is already reversed.');
      const rev = (await c.query(
        `INSERT INTO irm.payouts (holding_id, return_id, kind, reverses_id, gross, tds_percent, tds_amount, net, paid_on, mode, utr, bank_snapshot, reason, recorded_by)
         VALUES ($1, $2, 'REVERSAL', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
        [p.holding_id, p.return_id, p.id, p.gross, p.tds_percent, p.tds_amount, p.net, todayIst(), p.mode, p.utr, p.bank_snapshot, reason, actor.staffId])).rows[0];
      await this.staffAudit(c, actor, meta, 'IRM_PAYOUT_REVERSED', p.investor_id, {
        before: { payoutId, net: Number(p.net) }, after: { reversalId: rev.id, reason },
        metadata: { dealId: p.deal_id, investorNotice: { headline: 'Payout entry corrected', message: `A payout entry of ${inr(Number(p.net))} (UTR ${p.utr}) was corrected by SGK. Reason: ${reason}` } },
      });
      return { reversalId: rev.id };
    });
  }

  /** Puts one investor's return On hold, or releases it (irm.payout.record). The reason shows to the investor. */
  async hold(actor: StaffContext, holdingId: string, returnId: string, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(holdingId) || !UUID_RE.test(returnId)) throw new ApiError('NOT_FOUND');
    const onHold = body.onHold !== false;
    const reason = text(body.reason, 300);
    if (!reason) throw new ApiError('VALIDATION_FAILED', { fields: { reason: onHold ? 'Write the reason (the investor sees it)' : 'Write why it is released' } });
    return inTx(this.pool, async (c) => {
      const h = (await c.query('SELECT id, investor_id, deal_id FROM irm.holdings WHERE id = $1 FOR UPDATE', [holdingId])).rows[0];
      if (!h || !(await c.query('SELECT 1 FROM prm.investment_returns WHERE id = $1 AND deal_id = $2', [returnId, h.deal_id])).rowCount) throw new ApiError('NOT_FOUND');
      await c.query('INSERT INTO irm.return_holds (holding_id, return_id, on_hold, reason, decided_by) VALUES ($1, $2, $3, $4, $5)', [h.id, returnId, onHold, reason, actor.staffId]);
      await this.staffAudit(c, actor, meta, onHold ? 'IRM_RETURN_HELD' : 'IRM_RETURN_RELEASED', h.investor_id, {
        after: { holdingId: h.id, returnId, reason }, metadata: { dealId: h.deal_id, ...(onHold ? { investorNotice: { headline: 'Payout on hold', message: `One of your payouts is on hold: ${reason}` } } : {}) },
      });
      return { ok: true };
    });
  }

  /** The payout advice (printable page): staff with irm.view, or the investor for their own payout. */
  async advice(payoutId: string, investorId: string | null) {
    if (!UUID_RE.test(payoutId)) throw new ApiError('NOT_FOUND');
    const p = (await this.pool.query(
      `SELECT p.*, h.investor_id, h.share_percent, i.full_name, i.pan_number, d.deal_code, pr.name AS project_name, r.year_no, r.row_type, r.due_date,
              (SELECT 1 FROM irm.payouts x WHERE x.reverses_id = p.id) IS NOT NULL AS reversed
         FROM irm.payouts p JOIN irm.holdings h ON h.id = p.holding_id JOIN irm.investors i ON i.id = h.investor_id JOIN prm.deals d ON d.id = h.deal_id
         JOIN prm.gpi_details g ON g.deal_id = d.id JOIN prm.projects pr ON pr.id = g.project_id JOIN prm.investment_returns r ON r.id = p.return_id
        WHERE p.id = $1 AND p.kind = 'PAYOUT'`, [payoutId])).rows[0];
    if (!p || (investorId && p.investor_id !== investorId)) throw new ApiError('NOT_FOUND');
    const day = ymd;
    return {
      id: p.id, investorName: p.full_name, panMasked: `${String(p.pan_number).slice(0, 2)}XXXXX${String(p.pan_number).slice(-3)}`,
      dealCode: p.deal_code, projectName: p.project_name, rowType: p.row_type, rowLabel: ROW_LABEL[p.row_type], yearNo: p.year_no, dueDate: day(p.due_date),
      gross: Number(p.gross), tdsPercent: Number(p.tds_percent), tds: Number(p.tds_amount), net: Number(p.net), paidOn: day(p.paid_on), mode: p.mode, utr: p.utr,
      bank: { holderName: p.bank_snapshot.holderName, accountLast4: p.bank_snapshot.accountLast4, ifsc: p.bank_snapshot.ifsc, bankName: p.bank_snapshot.bankName },
      receiptFileId: p.receipt_file_id ?? null, reversed: p.reversed,
    };
  }

  /** The payout advice as a PDF (Phase 4). */
  async advicePdf(payoutId: string, investorId: string | null): Promise<{ body: Buffer; name: string }> {
    const a = await this.advice(payoutId, investorId);
    return { body: await advicePdf(a), name: `SGK payout advice ${a.paidOn}.pdf` };
  }

  /** Financial years with any payment or payout for this investor, newest first (I07 Documents). */
  async statementYears(investorId: string): Promise<string[]> {
    const books = await loadBooks(this.pool, { investorId }, todayIst());
    const days = books.flatMap((b) => [...b.stages.flatMap((s) => s.payments.map((p) => p.paidOn)), ...b.returns.flatMap((r) => r.payouts.map((p) => p.paidOn))]);
    return [...new Set(days.map(fyOf))].sort().reverse();
  }

  /** What one financial year's statement holds: payments made and payouts received (gross, TDS, net) per investment. */
  async statementData(investorId: string, fy: string): Promise<StatementData> {
    const range = fyRange(fy);
    if (!range) throw new ApiError('NOT_FOUND');
    const inv = (await this.pool.query('SELECT full_name, pan_number FROM irm.investors WHERE id = $1', [investorId])).rows[0];
    if (!inv) throw new ApiError('NOT_FOUND');
    const today = todayIst();
    const books = await loadBooks(this.pool, { investorId }, today);
    const inFy = (d: string) => d >= range.from && d <= range.to;
    const label = (r: { rowType: string; yearNo: number }) => (r.rowType === 'RETURN' ? `Year ${r.yearNo} return` : r.rowType === 'PRINCIPAL' ? 'Principal' : 'Refund');
    return {
      fy, ...range, investorName: inv.full_name, panMasked: `${String(inv.pan_number).slice(0, 2)}XXXXX${String(inv.pan_number).slice(-3)}`, madeOn: today,
      holdings: books.map((b) => ({
        projectName: b.projectName, dealCode: b.dealCode, sharePercent: b.sharePercent, committed: b.committed,
        payments: b.stages.flatMap((s) => s.payments.filter((p) => inFy(p.paidOn)).map((p) => ({ on: p.paidOn, label: `Stage ${s.stageNo} payment`, amount: p.amount })))
          .sort((x, y) => x.on.localeCompare(y.on)),
        payouts: b.returns.flatMap((r) => r.payouts.filter((p) => inFy(p.paidOn)).map((p) => ({ on: p.paidOn, label: label(r), gross: p.gross, tds: p.tds, net: p.net, utr: p.utr })))
          .sort((x, y) => x.on.localeCompare(y.on)),
      })).filter((h) => h.payments.length || h.payouts.length),
    };
  }

  async statementPdf(investorId: string, fy: string): Promise<{ body: Buffer; name: string }> {
    const d = await this.statementData(investorId, fy);
    return { body: await statementPdf(d), name: `SGK statement FY ${fy}.pdf` };
  }

}
