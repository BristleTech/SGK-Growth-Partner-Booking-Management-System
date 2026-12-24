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
      gpName: b.gpName, stageNo: s.stageNo, part: s.part, received: s.received, balance: s.balance, dueDate: s.dueDate, endDate: s.endDate, extended: s.extended, dueMoved: s.dueMoved,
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

  /** The dates typed by Admin; without newDueDate the due date stays as it is. */
  private dates(body: Record<string, unknown>) {
    const reason = reasonOf(body.reason);
    const fields: Record<string, string> = {};
    if (body.newDueDate !== undefined && !isDay(body.newDueDate)) fields.newDueDate = 'Choose the new due date';
    if (!isDay(body.newEndDate)) fields.newEndDate = 'Choose the new last date';
    if (!reason) fields.reason = 'Write why the date is moved';
    if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
    return { due: body.newDueDate as string | undefined, end: body.newEndDate as string, reason };
  }

  /** Moves the dates of one investor's phase and tells the investor. Returns the new due date, or null if nothing changed. */
  private async moveStage(c: PoolClient, actor: StaffContext, meta: RequestMeta, b: Book, s: Book['stages'][number], to: { due?: string; end: string; reason: string }) {
    const due = to.due ?? s.dueDate;
    if (to.end < due) throw new ApiError('VALIDATION_FAILED', { fields: { newEndDate: 'The last date cannot be before the due date' } });
    if (due === s.dueDate && to.end === s.endDate && !s.defaulted) return null;
    if (due !== s.dueDate) {
      const before = b.stages.find((x) => x.stageNo === s.stageNo - 1);
      const after = b.stages.find((x) => x.stageNo === s.stageNo + 1);
      if (before && due < before.dueDate) throw new ApiError('VALIDATION_FAILED', { fields: { newDueDate: `Phase ${before.stageNo} is due on ${dayText(before.dueDate)}. Phase ${s.stageNo} cannot be due before it.` } });
      if (after && due > after.dueDate) throw new ApiError('VALIDATION_FAILED', { fields: { newDueDate: `Phase ${after.stageNo} is due on ${dayText(after.dueDate)}. Move phase ${after.stageNo} first.` } });
    }
    await c.query('INSERT INTO irm.stage_overrides (holding_id, stage_no, new_due_date, new_end_date, defaulted, reason, decided_by) VALUES ($1, $2, $3, $4, false, $5, $6)',
      [b.holdingId, s.stageNo, due === s.originalDueDate ? null : due, to.end, to.reason, actor.staffId]);
    // The investment's overdue alert (PRM) may go out again for the new date.
    await c.query('UPDATE prm.investment_stages SET overdue_notified_at = NULL WHERE deal_id = $1 AND stage_no = $2', [b.dealId, s.stageNo]);
    const message = due === s.dueDate ? `The last date for your phase ${s.stageNo} payment is now ${dayText(to.end)}.`
      : `Your phase ${s.stageNo} payment for ${b.projectName} is now due on ${dayText(due)} (it was ${dayText(s.dueDate)}). The last date is ${dayText(to.end)}.`;
    await this.staffAudit(c, actor, meta, 'IRM_STAGE_EXTENDED', 'irm_investor', b.investorId, {
      before: { dueDate: s.dueDate, endDate: s.endDate, status: s.status }, after: { holdingId: b.holdingId, stageNo: s.stageNo, newDueDate: due, newEndDate: to.end, reason: to.reason },
      metadata: { dealId: b.dealId, investorNotice: { headline: 'Payment date moved', message } },
    });
    return due;
  }

  /** Admin moves one investor's due date and last date for a phase, also before it is due (irm.dates.change). Investor and Growth Partner are told. */
  async extendStage(actor: StaffContext, holdingId: string, stageNo: number, body: Record<string, unknown>, meta: RequestMeta) {
    const to = this.dates(body);
    return this.decide(actor, holdingId, stageNo, meta, async (c, h, s, b) => {
      if (s.status === 'PAID') throw new ApiError('INVALID_STATE_TRANSITION', {}, 'This phase is already paid.');
      const due = await this.moveStage(c, actor, meta, b, s, to);
      if (!due) throw new ApiError('VALIDATION_FAILED', { fields: { newEndDate: 'These are the current dates' } });
      await this.staffAudit(c, actor, meta, 'IRM_STAGE_EXTENDED_GP', 'irm_holding', h.id, {
        after: { stageNo, newDueDate: due, newEndDate: to.end },
        metadata: { irmNotice: { headline: 'Payment date moved', message: `${b.investorName}'s phase ${stageNo} payment for ${b.projectName} is now due on ${dayText(due)}. The last date is ${dayText(to.end)}.`, partners: true, partnerDealIds: [b.dealId] } },
      });
    });
  }

  /**
   * Moves one payment phase of a whole project (irm.dates.change): every investor who has not fully paid it, and the
   * project's own schedule so new investments get the same dates. Investors marked Defaulted keep their dates. All or nothing.
   */
  async moveProjectStage(actor: StaffContext, projectId: string, stageNo: number, body: Record<string, unknown>, meta: RequestMeta) {
    if (!UUID_RE.test(projectId)) throw new ApiError('NOT_FOUND');
    const to = this.dates({ ...body, newDueDate: body.newDueDate ?? '' });
    const due = to.due as string;
    if (to.end < due) throw new ApiError('VALIDATION_FAILED', { fields: { newEndDate: 'The last date cannot be before the due date' } });
    return inTx(this.pool, async (c) => {
      const project = (await c.query('SELECT id, name FROM prm.projects WHERE id = $1 FOR UPDATE', [projectId])).rows[0];
      if (!project) throw new ApiError('NOT_FOUND');
      const plan = (await c.query('SELECT stage_no, due_date, end_date FROM prm.project_stages WHERE project_id = $1 ORDER BY stage_no', [projectId])).rows
        .map((r) => ({ stageNo: Number(r.stage_no), dueDate: ymd(r.due_date), endDate: ymd(r.end_date) }));
      const mine = plan.find((x) => x.stageNo === stageNo);
      if (!mine) throw new ApiError('NOT_FOUND');
      const prev = plan.find((x) => x.stageNo === stageNo - 1);
      const next = plan.find((x) => x.stageNo === stageNo + 1);
      if (prev && due < prev.dueDate) throw new ApiError('VALIDATION_FAILED', { fields: { newDueDate: `Phase ${prev.stageNo} is due on ${dayText(prev.dueDate)}. Phase ${stageNo} cannot be due before it.` } });
      if (next && due > next.dueDate) throw new ApiError('VALIDATION_FAILED', { fields: { newDueDate: `Phase ${next.stageNo} is due on ${dayText(next.dueDate)}. Move phase ${next.stageNo} first.` } });
      const ids = (await c.query(
        `SELECT h.id FROM irm.holdings h JOIN prm.gpi_details g ON g.deal_id = h.deal_id WHERE g.project_id = $1 AND h.status = 'ACTIVE' ORDER BY h.id FOR UPDATE OF h`, [projectId])).rows.map((r) => r.id as string);
      const books = ids.length ? await loadBooks(c, { holdingIds: ids }, todayIst()) : [];
      const moved: Book[] = [];
      for (const b of books) {
        const s = b.stages.find((x) => x.stageNo === stageNo);
        if (!s || s.part <= 0 || s.status === 'PAID' || s.status === 'DEFAULTED') continue;
        try {
          if (await this.moveStage(c, actor, meta, b, s, to)) moved.push(b);
        } catch (e) {
          const f = e instanceof ApiError ? (e.details as { fields?: Record<string, string> } | undefined)?.fields : undefined;
          if (!f) throw e;
          throw new ApiError('VALIDATION_FAILED', { fields: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, `${b.investorName}: ${v}`])) });
        }
      }
      if (!moved.length && mine.dueDate === due && mine.endDate === to.end) throw new ApiError('VALIDATION_FAILED', { fields: { newDueDate: 'These are the current dates' } });
      await c.query('UPDATE prm.project_stages SET due_date = $3, end_date = $4 WHERE project_id = $1 AND stage_no = $2', [projectId, stageNo, due, to.end]);
      await this.staffAudit(c, actor, meta, 'IRM_PROJECT_STAGE_MOVED', 'irm_project', projectId, {
        before: mine, after: { stageNo, dueDate: due, endDate: to.end, reason: to.reason, investors: moved.length },
        ...(moved.length ? { metadata: { irmNotice: {
          headline: 'Payment date moved', message: `Phase ${stageNo} payments for ${project.name} are now due on ${dayText(due)}. The last date is ${dayText(to.end)}. SGK told your investors.`,
          partners: true, partnerDealIds: [...new Set(moved.map((b) => b.dealId))],
        } } } : {}),
      });
      return { ok: true, investors: moved.length };
    });
  }

  /** Admin marks one investor's phase Defaulted (irm.dates.change), with a reason. Moving the date again lifts it. */
  async defaultStage(actor: StaffContext, holdingId: string, stageNo: number, body: Record<string, unknown>, meta: RequestMeta) {
    const reason = reasonOf(body.reason);
    if (!reason) throw new ApiError('VALIDATION_FAILED', { fields: { reason: 'Write why this is marked defaulted' } });
    return this.decide(actor, holdingId, stageNo, meta, async (c, h, s) => {
      if (s.status === 'PAID') throw new ApiError('INVALID_STATE_TRANSITION', {}, 'This phase is already paid.');
      if (s.status !== 'OVERDUE') throw new ApiError('INVALID_STATE_TRANSITION', {}, 'Only an overdue phase can be marked defaulted.');
      await c.query('INSERT INTO irm.stage_overrides (holding_id, stage_no, new_due_date, new_end_date, defaulted, reason, decided_by) VALUES ($1, $2, $3, $4, true, $5, $6)',
        [h.id, stageNo, s.dueMoved ? s.dueDate : null, s.extended ? s.endDate : null, reason, actor.staffId]);
      await this.staffAudit(c, actor, meta, 'IRM_STAGE_DEFAULTED', 'irm_investor', h.investor_id, {
        before: { status: s.status }, after: { holdingId: h.id, stageNo, reason }, metadata: { dealId: h.deal_id },
      });
    });
  }

  private async decide(actor: StaffContext, holdingId: string, stageNo: number, meta: RequestMeta,
    fn: (c: PoolClient, h: { id: string; investor_id: string; deal_id: string }, s: Book['stages'][number], b: Book) => Promise<void>) {
    return inTx(this.pool, async (c) => {
      const h = await this.holding(c, holdingId);
      await c.query('SELECT 1 FROM irm.holdings WHERE id = $1 FOR UPDATE', [h.id]);
      const book = (await loadBooks(c, { holdingIds: [h.id] }, todayIst()))[0];
      const s = book?.stages.find((x) => x.stageNo === stageNo);
      if (!s) throw new ApiError('NOT_FOUND');
      await fn(c, h, s, book);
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
