import { Inject, Injectable, Logger } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { CLOCK, Clock } from '../availability/clock';
import { PG_POOL } from '../database/database.module';
import { Book, irmSettings, loadBooks } from '../irm/irm-book';
import { loadPipelines, neededAtPercent, reached, remindAtPercent } from '../irm/irm-pipeline';
import { IRM_PERMISSION } from '../irm/irm-permissions';
import { approvalExpiring, approvalLate } from '../irm/irm-approvals.service';
import { addDays, bankHoldApplies, dayText, daysBetween, inr, todayIst, ymd } from '../irm/irm-status';
import { IrmNotice } from '../notifications/notification.service';

/** BR-PAY-04 reminder keys (stored in irm.reminders_sent) and BR-RET-06. */
export const STAGE_KEYS = ['STAGE_BEFORE_DUE', 'STAGE_DUE', 'STAGE_BEFORE_END', 'STAGE_OVERDUE', 'STAGE_OVERDUE_AGAIN'] as const;

interface Schedule { beforeDue: number; beforeEnd: number; repeat: number; returnBeforeDue: number; chunkHours: number; workLate: number }

/**
 * IRM jobs (Architecture §6), one BullMQ job `irm-jobs` every 15 minutes that does each part once on its day (IST):
 *   00:30 nightly — holdings Completed when every row is settled; "bank account needed" notice for returns held for bank
 *   09:00 reminders — stage reminders (BR-PAY-04) to the investor with a copy to the Growth Partner; return reminders
 *         (BR-RET-06); a daily Overdue list to Accounts; approval late / expiring-in-60-days alerts to Admin
 *         work linked to payments: when work reaches the point, the reminder for the next payment phase; Admin is warned
 *         about phases still unpaid when their work starts, and about work running late before a due date
 *   Monday 09:00 — returns due in the next 30 days, to Accounts
 *   03:00 cleanup — abandoned chunk uploads older than 48 h
 * Safe to run twice: each investor reminder is a row in irm.reminders_sent (unique per holding, row, key and day) and
 * each list or alert a row in irm.job_marks, written in the same transaction as the notice.
 */
@Injectable()
export class IrmJobsService {
  private readonly logger = new Logger('IrmJobs');
  constructor(@Inject(PG_POOL) private readonly pool: Pool, @Inject(CLOCK) private readonly clock: Clock, private readonly audit: AuditService) {}

  private async ready(): Promise<boolean> {
    return !!(await this.pool.query(`SELECT to_regclass('irm.job_marks') AS t`)).rows[0].t;
  }

  async run(): Promise<Record<string, number>> {
    if (!(await this.ready())) return {};
    const now = this.clock.now();
    const today = todayIst(now);
    const ist = new Date(now.getTime() + 5.5 * 3_600_000);
    const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    const out: Record<string, number> = {};
    if (minutes >= 30 && !(await this.marked('nightly', today))) out.nightly = await this.nightly(today);
    if (minutes >= 3 * 60 && !(await this.marked('cleanup', today))) out.cleanup = await this.cleanup(now, today);
    if (minutes >= 9 * 60) {
      if (!(await this.marked('reminders', today))) {
        out.reminders = await this.reminders(today);
        await this.tx((c) => this.mark(c, 'reminders', today));
      }
      if (!(await this.marked('work-payments', today))) {
        out.workPayments = await this.workPayments(today);
        await this.tx((c) => this.mark(c, 'work-payments', today));
      }
      out.approvals = await this.approvalAlerts(today);
      if (ist.getUTCDay() === 1 && !(await this.marked('accounts-weekly', today))) out.weekly = await this.weekly(today);
    }
    const sent = Object.entries(out).filter(([, n]) => n > 0);
    if (sent.length) this.logger.log(`IRM jobs: ${sent.map(([k, n]) => `${k} ${n}`).join(', ')}`);
    return out;
  }

  private async schedule(): Promise<Schedule> {
    const { rows } = await this.pool.query<{ key: string; value: unknown }>(`SELECT key, value FROM platform.system_settings WHERE key LIKE 'irm\\_%'`);
    const v = Object.fromEntries(rows.map((r) => [r.key, Number(r.value)]));
    return {
      beforeDue: v.irm_stage_remind_before_due_days || 7, beforeEnd: v.irm_stage_remind_before_end_days || 3, repeat: v.irm_overdue_repeat_days || 7,
      returnBeforeDue: v.irm_return_remind_before_due_days || 7, chunkHours: v.irm_chunk_keep_hours || 48, workLate: v.irm_work_late_alert_days || 30,
    };
  }

  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }

  /** Claims a job mark; false if it was already done (another run got there first). */
  private async mark(c: PoolClient, key: string, on: string): Promise<boolean> {
    return !!(await c.query('INSERT INTO irm.job_marks (job_key, run_on) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING job_key', [key, on])).rowCount;
  }

  private async marked(key: string, on: string): Promise<boolean> {
    return !!(await this.pool.query('SELECT 1 FROM irm.job_marks WHERE job_key = $1 AND run_on = $2', [key, on])).rowCount;
  }

  private async remind(c: PoolClient, holdingId: string, rowRef: string, key: string, on: string): Promise<boolean> {
    return !!(await c.query(
      'INSERT INTO irm.reminders_sent (holding_id, row_ref, reminder_key, sent_on) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING holding_id',
      [holdingId, rowRef, key, on])).rowCount;
  }

  private job(c: PoolClient, action: string, entityType: string, entityId: string | null, after: Record<string, unknown>, metadata: Record<string, unknown>) {
    return this.audit.record({ category: 'BUSINESS', actorType: 'SYSTEM_JOB', action, entityType, entityId, after, metadata }, c);
  }

  /** Investor notice (with the amount) and, when asked, a Growth Partner copy without amounts. */
  private async tell(c: PoolClient, b: Book, action: string, key: string, investor: { headline: string; message: string }, partner: string | null, staff?: IrmNotice) {
    await this.job(c, action, 'irm_investor', b.investorId, { holdingId: b.holdingId, key }, { dealId: b.dealId, investorNotice: investor });
    if (partner) {
      await this.job(c, `${action}_GP`, 'irm_holding', b.holdingId, { key }, { irmNotice: { headline: investor.headline, message: partner, partners: true, partnerDealIds: [b.dealId] } satisfies IrmNotice });
    }
    if (staff) await this.job(c, `${action}_STAFF`, 'irm_holding', b.holdingId, { key }, { irmNotice: staff });
  }

  private async books(today: string): Promise<Book[]> {
    const all = await loadBooks(this.pool, {}, today);
    return all.filter((b) => b.holdingStatus === 'ACTIVE' || b.holdingStatus === 'REFUNDING');
  }

  // ---------------------------------------------------------------- 09:00 reminders
  /** BR-PAY-04 and BR-RET-06. Returns how many reminders went out. */
  async reminders(today: string): Promise<number> {
    const sch = await this.schedule();
    const books = await this.books(today);
    let n = 0;
    const overdueReturns: Array<{ b: Book; label: string; amount: number; days: number }> = [];
    for (const b of books) {
      const first = b.investorName.split(' ')[0];
      for (const s of b.stages) {
        if (s.part <= 0 || s.status === 'PAID' || s.status === 'DEFAULTED') continue;
        const ref = `stage:${s.stageNo}`;
        const amount = inr(s.balance);
        const overdueFrom = addDays(s.endDate, 1);
        let key: (typeof STAGE_KEYS)[number] | null = null;
        if (today === addDays(s.dueDate, -sch.beforeDue)) key = 'STAGE_BEFORE_DUE';
        else if (today === s.dueDate) key = 'STAGE_DUE';
        else if (today === addDays(s.endDate, -sch.beforeEnd) && today > s.dueDate) key = 'STAGE_BEFORE_END';
        else if (today === overdueFrom) key = 'STAGE_OVERDUE';
        else if (today > overdueFrom && daysBetween(overdueFrom, today) % sch.repeat === 0) key = 'STAGE_OVERDUE_AGAIN';
        if (!key) continue;
        const msg: Record<typeof key, { headline: string; investor: string; partner: string }> = {
          STAGE_BEFORE_DUE: { headline: `Phase ${s.stageNo} payment due on ${dayText(s.dueDate)}`, investor: `${first}, your phase ${s.stageNo} payment of ${amount} for ${b.projectName} is due on ${dayText(s.dueDate)}. Last date ${dayText(s.endDate)}.`, partner: `${b.investorName}'s phase ${s.stageNo} payment for ${b.projectName} is due on ${dayText(s.dueDate)}.` },
          STAGE_DUE: { headline: `Phase ${s.stageNo} payment is due today`, investor: `${first}, your phase ${s.stageNo} payment of ${amount} for ${b.projectName} is due today. Last date ${dayText(s.endDate)}.`, partner: `${b.investorName}'s phase ${s.stageNo} payment for ${b.projectName} is due today.` },
          STAGE_BEFORE_END: { headline: `${sch.beforeEnd} days left for your phase ${s.stageNo} payment`, investor: `${first}, ${amount} for ${b.projectName} phase ${s.stageNo} is still open. The last date is ${dayText(s.endDate)}.`, partner: `${b.investorName}'s phase ${s.stageNo} payment for ${b.projectName} closes on ${dayText(s.endDate)}.` },
          STAGE_OVERDUE: { headline: `Phase ${s.stageNo} payment is overdue`, investor: `${first}, ${amount} for ${b.projectName} phase ${s.stageNo} was due by ${dayText(s.endDate)}. Please pay or call the SGK investor desk. No late fee is charged.`, partner: `${b.investorName}'s phase ${s.stageNo} payment for ${b.projectName} is overdue.` },
          STAGE_OVERDUE_AGAIN: { headline: `Phase ${s.stageNo} payment still overdue`, investor: `${first}, ${amount} for ${b.projectName} phase ${s.stageNo} is ${daysBetween(s.endDate, today)} days past the last date. Please pay or call the SGK investor desk.`, partner: `${b.investorName}'s phase ${s.stageNo} payment for ${b.projectName} is still overdue.` },
        };
        const m = msg[key];
        const staff: IrmNotice | undefined = key === 'STAGE_OVERDUE' ? {
          headline: `Overdue: ${b.investorName} phase ${s.stageNo}`, message: `${b.investorName} (${b.projectName}) has not paid ${amount} for phase ${s.stageNo}, due by ${dayText(s.endDate)}.`,
          staffPerm: IRM_PERMISSION.paymentRecord, staffHref: '/admin/irm/collections', staffEmail: true,
        } : undefined;
        const sent = await this.tx(async (c) => {
          if (!(await this.remind(c, b.holdingId, ref, key!, today))) return false;
          await this.tell(c, b, 'IRM_STAGE_REMINDER', key!, { headline: m.headline, message: m.investor }, m.partner, staff);
          if (staff) await this.job(c, 'IRM_STAGE_OVERDUE_ADMIN', 'irm_holding', b.holdingId, { key }, { irmNotice: { ...staff, staffPerm: IRM_PERMISSION.projectSetup, staffEmail: false } satisfies IrmNotice });
          return true;
        });
        if (sent) n++;
      }
      for (const r of b.returns) {
        if (r.part <= 0 || r.status === 'SETTLED') continue;
        const label = r.rowType === 'RETURN' ? `year ${r.yearNo} return` : r.rowType === 'PRINCIPAL' ? 'principal return' : 'refund';
        if (today === addDays(r.dueDate, -sch.returnBeforeDue)) {
          const bank = b.bankVerified ? '' : ' Your bank account is not verified yet: add or confirm it in Profile so the payout is not held.';
          const sent = await this.tx(async (c) => {
            if (!(await this.remind(c, b.holdingId, `return:${r.id}`, 'RETURN_BEFORE_DUE', today))) return false;
            await this.tell(c, b, 'IRM_RETURN_REMINDER', 'RETURN_BEFORE_DUE', { headline: `Your ${label} is due on ${dayText(r.dueDate)}`, message: `${first}, SGK will pay your ${label} of ${inr(r.balance)} for ${b.projectName}, due on ${dayText(r.dueDate)}.${bank}` }, null);
            return true;
          });
          if (sent) n++;
        }
        if (r.status === 'OVERDUE') overdueReturns.push({ b, label, amount: r.balance, days: r.daysOverdue });
      }
    }
    // BR-RET-06: Accounts are told every day about each Overdue return (one list a day).
    if (overdueReturns.length) {
      const sent = await this.tx(async (c) => {
        if (!(await this.mark(c, 'returns-overdue', today))) return false;
        const lines = overdueReturns.slice(0, 15).map((o) => `${o.b.investorName} · ${o.b.projectName} · ${o.label} ${inr(o.amount)} · ${o.days} days`);
        const more = overdueReturns.length > 15 ? `\n… and ${overdueReturns.length - 15} more` : '';
        await this.job(c, 'IRM_RETURNS_OVERDUE_LIST', 'irm_job', null, { count: overdueReturns.length }, {
          irmNotice: { headline: `${overdueReturns.length} overdue return${overdueReturns.length === 1 ? '' : 's'} to pay`, message: `${lines.join('\n')}${more}`, staffPerm: IRM_PERMISSION.payoutRecord, staffHref: '/admin/irm/payouts', staffEmail: true } satisfies IrmNotice,
        });
        return true;
      });
      if (sent) n++;
    }
    return n;
  }

  // ---------------------------------------------------------------- 09:00 work linked to payments
  /**
   * For projects whose work is linked to the payment phases (irm.development_phases):
   *  - the investor's next payment is reminded once when work reaches its point (phase 3 at the end of development phase 1,
   *    phase 4 at the end of phase 2, …), with a Growth Partner copy without the amount. The due date stays as it is;
   *  - Admin is warned once per phase when its work starts and investors still owe it. The work is never stopped;
   *  - Admin is warned once per due date when it is near and the work has not reached the point, to consider moving it.
   * Projects on hold or cancelled are skipped.
   */
  async workPayments(today: string): Promise<number> {
    const linked = (await this.pool.query(
      `SELECT p.id, p.name FROM prm.projects p JOIN irm.project_settings s ON s.project_id = p.id
        WHERE s.status IN ('ACTIVE', 'COMPLETED') AND EXISTS (SELECT 1 FROM irm.development_phases d WHERE d.project_id = p.id) ORDER BY p.name`)).rows as Array<{ id: string; name: string }>;
    if (!linked.length) return 0;
    const sch = await this.schedule();
    const pipelines = await loadPipelines(this.pool, linked.map((p) => p.id), today);
    const books = (await this.books(today)).filter((b) => b.holdingStatus === 'ACTIVE');
    let n = 0;
    for (const p of linked) {
      const pl = pipelines.get(p.id)!;
      const percents = pl.development!.map((d) => d.percent);
      for (const { stageNo } of pl.development!) {
        const owing = books.filter((b) => b.projectId === p.id)
          .flatMap((b) => b.stages.filter((s) => s.stageNo === stageNo && s.part > 0 && s.status !== 'PAID' && s.status !== 'DEFAULTED').map((s) => ({ b, s })));
        if (!owing.length) continue;
        const remindAt = remindAtPercent(percents, stageNo);
        if (remindAt !== null && reached(pl.exactProgress, remindAt)) {
          for (const { b, s } of owing) {
            // From a week before the due date the date reminders take over.
            if (today >= addDays(s.dueDate, -sch.beforeDue)) continue;
            const sent = await this.tx(async (c) => {
              if ((await c.query(`SELECT 1 FROM irm.reminders_sent WHERE holding_id = $1 AND row_ref = $2 AND reminder_key = 'STAGE_WORK'`, [b.holdingId, `stage:${stageNo}`])).rowCount) return false;
              if (!(await this.remind(c, b.holdingId, `stage:${stageNo}`, 'STAGE_WORK', today))) return false;
              await this.tell(c, b, 'IRM_STAGE_REMINDER', 'STAGE_WORK', {
                headline: `Work is ${pl.progress}% done: phase ${stageNo} payment is next`,
                message: `${b.investorName.split(' ')[0]}, work on ${b.projectName} has reached ${pl.progress}%. Your phase ${stageNo} payment of ${inr(s.balance)} is next, due on ${dayText(s.dueDate)}. Last date ${dayText(s.endDate)}.`,
              }, `Work on ${b.projectName} has reached ${pl.progress}%. ${b.investorName}'s phase ${stageNo} payment is next, due on ${dayText(s.dueDate)}.`);
              return true;
            });
            if (sent) n++;
          }
        }
        const total = inr(Math.round(owing.reduce((a, x) => a + x.s.balance, 0) * 100) / 100);
        const who = `${owing.length} investor${owing.length === 1 ? '' : 's'}`;
        const neededAt = neededAtPercent(percents, stageNo);
        if (pl.exactProgress > 0 && reached(pl.exactProgress, neededAt)) {
          const names = owing.slice(0, 15).map(({ b, s }) => `${b.investorName} · ${inr(s.balance)} · due ${dayText(s.dueDate)}`).join('\n');
          if (await this.warnOnce(`work-unpaid:${stageNo}:${p.id}`, null, today, 'IRM_WORK_UNPAID_ALERT', p.id, {
            headline: `Phase ${stageNo} unpaid while work goes on`.slice(0, 150),
            message: `Work on ${p.name} is ${pl.progress}% done, and ${who} still owe ${total} for payment phase ${stageNo}. The work is not stopped.\n${names}${owing.length > 15 ? `\n… and ${owing.length - 15} more` : ''}`,
            staffPerm: IRM_PERMISSION.projectSetup, staffHref: `/admin/irm/projects/${p.id}`, staffEmail: true,
          })) n++;
        }
        if (remindAt !== null && !reached(pl.exactProgress, remindAt)) {
          for (const due of [...new Set(owing.map((x) => x.s.dueDate))]) {
            if (today > due || today < addDays(due, -sch.workLate)) continue;
            if (await this.warnOnce(`work-late:${stageNo}:${p.id}`, due, today, 'IRM_WORK_LATE_ALERT', p.id, {
              headline: `Work is behind the phase ${stageNo} payment`,
              message: `Phase ${stageNo} of ${p.name} is due on ${dayText(due)}, but the work is ${pl.progress}% done (the reminder point is ${remindAt}%). Move the payment date if investors should wait. If you do nothing, the date stays.`,
              staffPerm: IRM_PERMISSION.datesChange, staffHref: `/admin/irm/projects/${p.id}`, staffEmail: true,
            })) n++;
          }
        }
      }
    }
    return n;
  }

  /** One staff warning per key (and per `on` date when given), ever. */
  private warnOnce(key: string, on: string | null, today: string, action: string, projectId: string, notice: IrmNotice): Promise<boolean> {
    return this.tx(async (c) => {
      if (!on && (await c.query('SELECT 1 FROM irm.job_marks WHERE job_key = $1', [key])).rowCount) return false;
      if (!(await this.mark(c, key, on ?? today))) return false;
      await this.job(c, action, 'irm_project', projectId, { key }, { irmNotice: notice });
      return true;
    });
  }

  // ---------------------------------------------------------------- Monday 09:00 Accounts list
  async weekly(today: string): Promise<number> {
    const until = addDays(today, 30);
    const due = (await this.books(today)).flatMap((b) => b.returns.filter((r) => r.part > 0 && r.status !== 'SETTLED' && r.dueDate >= today && r.dueDate <= until).map((r) => ({ b, r })))
      .sort((x, y) => x.r.dueDate.localeCompare(y.r.dueDate));
    return this.tx(async (c) => {
      if (!(await this.mark(c, 'accounts-weekly', today))) return 0;
      const total = due.reduce((t, x) => t + x.r.balance, 0);
      const lines = due.slice(0, 20).map(({ b, r }) => `${dayText(r.dueDate)} · ${b.investorName} · ${b.projectName} · ${inr(r.balance)}${b.bankVerified ? '' : ' · bank not verified'}`);
      await this.job(c, 'IRM_ACCOUNTS_WEEKLY', 'irm_job', null, { count: due.length, total }, {
        irmNotice: {
          headline: due.length ? `Returns due in the next 30 days: ${due.length} (${inr(total)})` : 'No returns due in the next 30 days',
          message: due.length ? `${lines.join('\n')}${due.length > 20 ? `\n… and ${due.length - 20} more` : ''}` : 'Nothing to pay to investors before ' + dayText(until) + '.',
          staffPerm: IRM_PERMISSION.payoutRecord, staffHref: '/admin/irm/payouts', staffEmail: true,
        } satisfies IrmNotice,
      });
      return 1;
    });
  }

  // ---------------------------------------------------------------- approval alerts
  async approvalAlerts(today: string): Promise<number> {
    const rows = (await this.pool.query(
      `SELECT a.id, a.name, a.status, a.expected_on, a.valid_until, a.project_id, p.name AS project_name FROM irm.approvals a JOIN prm.projects p ON p.id = a.project_id`)).rows;
    let n = 0;
    for (const a of rows) {
      const late = approvalLate(a, today);
      const expiring = approvalExpiring(a, today);
      if (!late && !expiring) continue;
      // Once per expected date (or validity date): a new date gives a new alert.
      const key = late ? `approval-late:${a.id}` : `approval-expiring:${a.id}`;
      const on = ymd(late ? a.expected_on : a.valid_until);
      const sent = await this.tx(async (c) => {
        if (!(await this.mark(c, key, on))) return false;
        const pms = (await c.query('SELECT staff_user_id FROM irm.project_managers WHERE project_id = $1 AND removed_at IS NULL', [a.project_id])).rows.map((r) => r.staff_user_id);
        await this.job(c, late ? 'IRM_APPROVAL_LATE_ALERT' : 'IRM_APPROVAL_EXPIRY_ALERT', 'irm_project', a.project_id, { approvalId: a.id }, {
          irmNotice: {
            headline: late ? `Approval late: ${a.name}` : `Approval expires soon: ${a.name}`,
            message: late ? `${a.name} for ${a.project_name} was expected by ${dayText(on)} and is not approved yet.` : `${a.name} for ${a.project_name} is valid until ${dayText(on)}. Start the renewal.`,
            staffPerm: IRM_PERMISSION.projectSetup, staffIds: pms, staffHref: `/admin/irm/approvals?projectId=${a.project_id}`, staffEmail: true,
          } satisfies IrmNotice,
        });
        return true;
      });
      if (sent) n++;
    }
    return n;
  }

  // ---------------------------------------------------------------- 00:30 nightly
  async nightly(today: string): Promise<number> {
    const s = await irmSettings(this.pool);
    const books = await this.books(today);
    let n = 0;
    for (const b of books) {
      // Completed: every stage paid, and every return row (with the principal) settled.
      const stagesDone = b.stages.every((x) => x.part <= 0 || x.status === 'PAID');
      const returns = b.returns.filter((r) => r.part > 0);
      const done = b.holdingStatus === 'ACTIVE' && stagesDone && returns.length > 0 && returns.some((r) => r.rowType === 'PRINCIPAL') && returns.every((r) => r.status === 'SETTLED');
      if (done) {
        const changed = await this.tx(async (c) => {
          const u = await c.query(`UPDATE irm.holdings SET status = 'COMPLETED' WHERE id = $1 AND status = 'ACTIVE' RETURNING id`, [b.holdingId]);
          if (!u.rowCount) return false;
          await this.job(c, 'IRM_HOLDING_COMPLETED', 'irm_investor', b.investorId, { holdingId: b.holdingId, status: 'COMPLETED' }, {
            dealId: b.dealId, investorNotice: { headline: `${b.projectName} is complete`, message: `Every payment and return for ${b.projectName} is settled. Thank you for investing with SGK. Your statements stay in Documents.` },
          });
          return true;
        });
        if (changed) n++;
        continue;
      }
      // A return now On hold only because the bank account is not verified: tell the investor once per return.
      if (b.bankVerified) continue;
      for (const r of b.returns) {
        if (r.part <= 0 || r.status === 'SETTLED' || !bankHoldApplies(false, r.dueDate, today, s.bankHoldDays)) continue;
        const sent = await this.tx(async (c) => {
          if (!(await this.remind(c, b.holdingId, `return:${r.id}`, 'BANK_NEEDED', r.dueDate))) return false;
          await this.tell(c, b, 'IRM_BANK_NEEDED', 'BANK_NEEDED', {
            headline: 'Add your bank account to get paid', message: `Your payout of ${inr(r.balance)} for ${b.projectName}, due ${dayText(r.dueDate)}, is on hold until SGK verifies your bank account. Open Profile and add or confirm it.`,
          }, null);
          return true;
        });
        if (sent) n++;
      }
    }
    await this.tx((c) => this.mark(c, 'nightly', today));
    return n;
  }

  // ---------------------------------------------------------------- 03:00 cleanup
  /** Deletes the parts of uploads abandoned for more than 48 h (the phone keeps its copy and can start again). */
  async cleanup(now: Date, today: string): Promise<number> {
    const sch = await this.schedule();
    return this.tx(async (c) => {
      if (!(await this.mark(c, 'cleanup', today))) return 0;
      const gone = (await c.query(
        `UPDATE irm.media SET removed_at = $1, failure_reason = 'Upload not finished in time' WHERE processing = 'UPLOADING' AND removed_at IS NULL AND created_at < $1::timestamptz - make_interval(hours => $2) RETURNING id`,
        [now, sch.chunkHours])).rows.map((r) => r.id);
      if (gone.length) await c.query('DELETE FROM irm.media_chunks WHERE media_id = ANY($1::uuid[])', [gone]);
      return gone.length;
    });
  }
}
