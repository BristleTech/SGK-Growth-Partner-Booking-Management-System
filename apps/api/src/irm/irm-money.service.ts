import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { PrmGpiService } from '../prm/prm-gpi.service';
import { addEvent, inTx } from '../prm/prm-gpl.service';
import { PrmMoneyService, staffActor } from '../prm/prm-money.service';
import { Book, irmSettings, loadBooks } from './irm-book';
import { Upload } from './irm-files.service';
import { STAGE_LABEL, StageStatus, dayText, inr, round2, todayIst, ymd } from './irm-status';

const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const reasonOf = (v: unknown) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, 500) : '');

/**
 * IRM staff money (screen A05 "Collections"): what each investor owes per phase, recording a payment from one investor,
 * undoing a wrong payment (a reversal, never an edit), and Admin's extension or "Defaulted" for one investor's phase.
 */
@Injectable()
export class IrmMoneyService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly gpi: PrmGpiService,
    private readonly money: PrmMoneyService,
    private readonly audit: AuditService,
  ) {}

  private staffAudit(c: PoolClient, actor: StaffContext, meta: RequestMeta, action: string, entityType: string, entityId: string, extra: Record<string, unknown>) {
    return this.audit.record({
      category: 'BUSINESS', actorType: 'STAFF', actorId: actor.staffId, actorRole: actor.role, action, entityType, entityId,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }

  private async holding(db: Pool | PoolClient, holdingId: string) {
    if (!UUID_RE.test(holdingId)) throw new ApiError('NOT_FOUND');
    const h = (await db.query('SELECT h.*, i.full_name FROM irm.holdings h JOIN irm.investors i ON i.id = h.investor_id WHERE h.id = $1', [holdingId])).rows[0];
    if (!h) throw new ApiError('NOT_FOUND');
    return h as { id: string; investor_id: string; deal_id: string; co_investor_id: string; full_name: string };
  }

  /** A05: one row per investor per phase, with filters and the totals at the top. */
  async collections(q: Record<string, unknown>) {
    const today = todayIst();
    const settings = await irmSettings(this.pool);
    const books = await loadBooks(this.pool, {}, today, settings);
    const status = typeof q.status === 'string' ? q.status : '';
    const project = typeof q.projectId === 'string' && UUID_RE.test(q.projectId) ? q.projectId : '';
    const search = typeof q.q === 'string' ? q.q.trim().toLowerCase() : '';
    // The last reminder each investor got for each phase (jobs and "Remind now", Phase 4).
    const reminded = new Map((await this.pool.query(
      `SELECT holding_id, row_ref, max(sent_on) AS last FROM irm.reminders_sent WHERE row_ref LIKE 'stage:%' GROUP BY holding_id, row_ref`)).rows
      .map((r) => [`${r.holding_id}:${r.row_ref}`, ymd(r.last)]));
    const rows = books.flatMap((b) => b.stages.map((s) => ({
      holdingId: b.holdingId, investorId: b.investorId, investorName: b.investorName, dealId: b.dealId, dealCode: b.dealCode, projectId: b.projectId, projectName: b.projectName,
      gpName: b.gpName, stageNo: s.stageNo, part: s.part, received: s.received, balance: s.balance, dueDate: s.dueDate, endDate: s.endDate, extended: s.extended,
      status: s.status, statusLabel: STAGE_LABEL[s.status], daysOverdue: s.daysOverdue, payments: s.payments,
      lastRemindedOn: reminded.get(`${b.holdingId}:stage:${s.stageNo}`) ?? null,
    })));
    const open: StageStatus[] = ['DUE', 'PART_PAID', 'OVERDUE', 'DEFAULTED'];
    const filtered = rows.filter((r) => (status === 'OPEN' ? open.includes(r.status) : !status || r.status === status)
      && (!project || r.projectId === project)
      && (!search || r.investorName.toLowerCase().includes(search) || (r.dealCode ?? '').toLowerCase().includes(search)));
    const month = today.slice(0, 7);
    const sum = (xs: typeof rows) => round2(xs.reduce((a, r) => a + r.balance, 0));
    const people = (xs: typeof rows) => new Set(xs.map((r) => r.investorId)).size;
    const dueNow = rows.filter((r) => r.status === 'DUE' || r.status === 'PART_PAID');
    const overdue = rows.filter((r) => r.status === 'OVERDUE');
    const atRisk = overdue.filter((r) => r.daysOverdue >= settings.atRiskDays);
    return {
      today, atRiskDays: settings.atRiskDays,
      summary: {
        dueNow: sum(dueNow), dueNowInvestors: people(dueNow),
        overdue: sum(overdue), overdueCount: overdue.length, overdueInvestors: people(overdue),
        atRisk: sum(atRisk), atRiskInvestors: people(atRisk),
        defaulted: sum(rows.filter((r) => r.status === 'DEFAULTED')),
        receivedThisMonth: round2(rows.flatMap((r) => r.payments).filter((p) => p.paidOn.startsWith(month)).reduce((a, p) => a + p.amount, 0)),
      },
      projects: [...new Map(books.map((b) => [b.projectId, b.projectName])).entries()].map(([id, name]) => ({ id, name })),
      items: filtered.sort((a, b) => (a.status === 'OVERDUE' ? -1 : 0) - (b.status === 'OVERDUE' ? -1 : 0) || a.endDate.localeCompare(b.endDate)),
    };
  }

  /** Records one investor's payment for one phase (irm.payment.record); same rules and effects as in PRM. */
  async recordPayment(actor: StaffContext, holdingId: string, body: Record<string, unknown>, file: Upload | undefined, meta: RequestMeta) {
    const h = await this.holding(this.pool, holdingId);
    return this.gpi.recordStagePayment(actor, h.deal_id, { ...body, coInvestorId: h.co_investor_id }, file, meta);
  }

  /**
   * Undoes a received phase payment that was recorded by mistake (irm.payment.record): a REVERSAL row points at it, so
   * it stops counting. Its commission and landowner lines go if still unpaid; if either was already paid the reversal is
   * refused (Accounts must sort that out first).
   */
  async reversePayment(actor: StaffContext, eventId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const reason = reasonOf(body.reason);
    if (!reason) throw new ApiError('VALIDATION_FAILED', { fields: { reason: 'Write why this payment is being reversed' } });
    if (!UUID_RE.test(eventId)) throw new ApiError('NOT_FOUND');
    return inTx(this.pool, async (c) => {
      const m = (await c.query('SELECT * FROM prm.money_events WHERE id = $1', [eventId])).rows[0];
      if (!m) throw new ApiError('NOT_FOUND');
      await c.query('SELECT 1 FROM prm.deals WHERE id = $1 FOR UPDATE', [m.deal_id]);
      await c.query('SELECT 1 FROM prm.money_events WHERE id = $1 FOR UPDATE', [eventId]);
      if (m.kind !== 'STAGE_PAYMENT' || m.status !== 'SUCCESS') throw new ApiError('INVALID_STATE_TRANSITION', {}, 'Only a received phase payment can be reversed.');
      if ((await c.query('SELECT 1 FROM prm.money_events WHERE reverses_id = $1', [eventId])).rowCount) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'This payment is already reversed.');
      const projectId = await this.money.projectOf(c, m.deal_id);
      if (projectId) await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`prm-money-${projectId}`]);
      const lines = (await c.query('SELECT * FROM prm.commissions WHERE source_event_id = $1 FOR UPDATE', [eventId])).rows;
      const land = (await c.query('SELECT * FROM prm.landowner_payouts WHERE source_event_id = $1 FOR UPDATE', [eventId])).rows;
      if (lines.some((l) => l.status === 'PAID') || land.some((l) => l.status === 'PAID')) {
        throw new ApiError('INVALID_STATE_TRANSITION', { paidLines: true },
          'Commission or the landowner\'s money for this payment is already paid out. Settle that with Accounts before reversing it.');
      }
      for (const l of lines) {
        await c.query('DELETE FROM prm.commissions WHERE id = $1', [l.id]);
        await this.staffAudit(c, actor, meta, 'PRM_COMMISSION_CANCELLED', 'prm_deal', l.deal_id, {
          before: { lineId: l.id, stageNo: l.stage_no, gross: Number(l.gross), net: Number(l.net) }, after: { reason, reversedPayment: eventId },
        });
      }
      for (const l of land) {
        await c.query('DELETE FROM prm.landowner_payouts WHERE id = $1', [l.id]);
        await this.staffAudit(c, actor, meta, 'PRM_LANDOWNER_LINE_CANCELLED', 'prm_deal', l.gpl_deal_id, {
          before: { lineId: l.id, landPart: Number(l.land_part), amount: Number(l.amount) }, after: { reason, reversedPayment: eventId },
        });
      }
      const today = todayIst();
      const rev = (await c.query(
        `INSERT INTO prm.money_events (deal_id, kind, stage_no, co_investor_id, amount, paid_on, mode, reference, note, recorded_by, status, reverses_id)
         VALUES ($1, 'REVERSAL', $2, $3, $4, $5, $6, $7, $8, $9, 'SUCCESS', $10) RETURNING id`,
        [m.deal_id, m.stage_no, m.co_investor_id, m.amount, today, m.mode, m.reference, reason, actor.staffId, eventId])).rows[0];
      const who = m.co_investor_id ? (await c.query('SELECT full_name FROM prm.co_investors WHERE id = $1', [m.co_investor_id])).rows[0]?.full_name : null;
      const notice = `Payment of ${inr(Number(m.amount))} for phase ${m.stage_no}${who ? ` from ${who}` : ''} (${ymd(m.paid_on)}) was reversed: ${reason}`;
      await addEvent(c, { dealId: m.deal_id, event: 'STAGE_PAYMENT_REVERSED', comment: notice, partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      await this.staffAudit(c, actor, meta, 'IRM_PAYMENT_REVERSED', 'prm_deal', m.deal_id, {
        before: { eventId, amount: Number(m.amount), stageNo: m.stage_no, coInvestorId: m.co_investor_id }, after: { reversalId: rev.id, reason, commissionLinesRemoved: lines.length, landownerLinesRemoved: land.length },
        metadata: { notice },
      });
      // Tell the investors whose money it was.
      const hs = (await c.query(`SELECT investor_id FROM irm.holdings WHERE deal_id = $1 AND ($2::uuid IS NULL OR co_investor_id = $2)`, [m.deal_id, m.co_investor_id])).rows;
      for (const x of hs) {
        await this.staffAudit(c, actor, meta, 'IRM_PAYMENT_REVERSED', 'irm_investor', x.investor_id, {
          after: { eventId, reversalId: rev.id }, metadata: { dealId: m.deal_id, investorNotice: { headline: 'Payment entry corrected', message: `A payment entry for phase ${m.stage_no} was corrected by SGK. Reason: ${reason}` } },
        });
      }
      return { reversalId: rev.id };
    });
  }

  /** Admin moves one investor's last date for a phase (irm.dates.change). The new date shows to the investor. */
  async extendStage(actor: StaffContext, holdingId: string, stageNo: number, body: Record<string, unknown>, meta: RequestMeta) {
    const reason = reasonOf(body.reason);
    const fields: Record<string, string> = {};
    if (!isDay(body.newEndDate)) fields.newEndDate = 'Choose the new last date';
    if (!reason) fields.reason = 'Write why the date is moved';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return this.decide(actor, holdingId, stageNo, meta, async (c, h, s) => {
      if (s.status === 'PAID') throw new ApiError('INVALID_STATE_TRANSITION', {}, 'This phase is already paid.');
      if ((body.newEndDate as string) < s.dueDate) throw new ApiError('VALIDATION_FAILED', { fields: { newEndDate: 'The last date cannot be before the due date' } });
      await c.query('INSERT INTO irm.stage_overrides (holding_id, stage_no, new_end_date, defaulted, reason, decided_by) VALUES ($1, $2, $3, false, $4, $5)',
        [h.id, stageNo, body.newEndDate, reason, actor.staffId]);
      await this.staffAudit(c, actor, meta, 'IRM_STAGE_EXTENDED', 'irm_investor', h.investor_id, {
        before: { endDate: s.endDate, status: s.status }, after: { holdingId: h.id, stageNo, newEndDate: body.newEndDate, reason },
        metadata: { dealId: h.deal_id, investorNotice: { headline: 'Payment date moved', message: `The last date for your phase ${stageNo} payment is now ${dayText(String(body.newEndDate))}.` } },
      });
    });
  }

  /** Admin marks one investor's phase Defaulted (irm.dates.change), with a reason. Moving the date again lifts it. */
  async defaultStage(actor: StaffContext, holdingId: string, stageNo: number, body: Record<string, unknown>, meta: RequestMeta) {
    const reason = reasonOf(body.reason);
    if (!reason) throw new ApiError('VALIDATION_FAILED', { fields: { reason: 'Write why this is marked defaulted' } });
    return this.decide(actor, holdingId, stageNo, meta, async (c, h, s) => {
      if (s.status === 'PAID') throw new ApiError('INVALID_STATE_TRANSITION', {}, 'This phase is already paid.');
      if (s.status !== 'OVERDUE') throw new ApiError('INVALID_STATE_TRANSITION', {}, 'Only an overdue phase can be marked defaulted.');
      await c.query('INSERT INTO irm.stage_overrides (holding_id, stage_no, new_end_date, defaulted, reason, decided_by) VALUES ($1, $2, $3, true, $4, $5)',
        [h.id, stageNo, s.extended ? s.endDate : null, reason, actor.staffId]);
      await this.staffAudit(c, actor, meta, 'IRM_STAGE_DEFAULTED', 'irm_investor', h.investor_id, {
        before: { status: s.status }, after: { holdingId: h.id, stageNo, reason }, metadata: { dealId: h.deal_id },
      });
    });
  }

  private async decide(actor: StaffContext, holdingId: string, stageNo: number, meta: RequestMeta,
    fn: (c: PoolClient, h: { id: string; investor_id: string; deal_id: string }, s: Book['stages'][number]) => Promise<void>) {
    return inTx(this.pool, async (c) => {
      const h = await this.holding(c, holdingId);
      await c.query('SELECT 1 FROM irm.holdings WHERE id = $1 FOR UPDATE', [h.id]);
      const book = (await loadBooks(c, { holdingIds: [h.id] }, todayIst()))[0];
      const s = book?.stages.find((x) => x.stageNo === stageNo);
      if (!s) throw new ApiError('NOT_FOUND');
      await fn(c, h, s);
      return { ok: true };
    });
  }

  /** Every payment and reversal for one investor's holding (Investor 360 and the investor's own receipts). */
  static paymentsSql = `SELECT m.id, m.kind, m.stage_no, m.amount, m.paid_on, m.mode, m.reference, m.receipt_file_id, m.status, m.note, m.reverses_id, m.co_investor_id, m.created_at
                          FROM prm.money_events m WHERE m.deal_id = $1 AND (m.co_investor_id = $2 OR m.co_investor_id IS NULL)
                           AND m.kind IN ('STAGE_PAYMENT', 'REVERSAL') ORDER BY m.paid_on, m.created_at`;

  /**
   * "Remind now" (A05 Collections, Phase 4): the same reminder the 09:00 job sends, at once, to the investor with a copy
   * to the Growth Partner (no amount in the copy). Once a day per investor and phase.
   */
  async remindNow(actor: StaffContext, body: Record<string, unknown>, meta: RequestMeta) {
    const holdingId = typeof body.holdingId === 'string' && UUID_RE.test(body.holdingId) ? body.holdingId : null;
    const stageNo = Number(body.stageNo);
    if (!holdingId || !Number.isInteger(stageNo)) throw new ApiError('NOT_FOUND');
    const today = todayIst();
    const b = (await loadBooks(this.pool, { holdingIds: [holdingId] }, today))[0];
    const s = b?.stages.find((x) => x.stageNo === stageNo);
    if (!b || !s) throw new ApiError('NOT_FOUND');
    if (!['DUE', 'PART_PAID', 'OVERDUE'].includes(s.status)) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'Only a due, part-paid or overdue phase can be reminded.');
    return inTx(this.pool, async (c) => {
      const ins = await c.query(
        `INSERT INTO irm.reminders_sent (holding_id, row_ref, reminder_key, sent_on) VALUES ($1, $2, 'MANUAL', $3) ON CONFLICT DO NOTHING RETURNING holding_id`,
        [holdingId, `stage:${stageNo}`, today]);
      if (!ins.rowCount) throw new ApiError('INVALID_STATE_TRANSITION', {}, 'A reminder for this phase was already sent today.');
      const late = s.status === 'OVERDUE';
      const first = b.investorName.split(' ')[0];
      const headline = late ? `Phase ${stageNo} payment is overdue` : `Phase ${stageNo} payment is due`;
      await this.staffAudit(c, actor, meta, 'IRM_STAGE_REMINDER', 'irm_investor', b.investorId, {
        after: { holdingId, stageNo, key: 'MANUAL' },
        metadata: { dealId: b.dealId, investorNotice: { headline, message: `${first}, ${inr(s.balance)} for ${b.projectName} phase ${stageNo} ${late ? `was due by ${dayText(s.endDate)}` : `is due; the last date is ${dayText(s.endDate)}`}. Please pay or call the SGK investor desk.` } },
      });
      await this.staffAudit(c, actor, meta, 'IRM_STAGE_REMINDER_GP', 'irm_holding', holdingId, {
        after: { stageNo, key: 'MANUAL' },
        metadata: { irmNotice: { headline, message: `${b.investorName}'s phase ${stageNo} payment for ${b.projectName} ${late ? 'is overdue' : 'is due'}. SGK sent a reminder.`, partners: true, partnerDealIds: [b.dealId] } },
      });
      return { ok: true, remindedOn: today };
    });
  }

}

export { staffActor };
