import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { DealStatus } from './deal-status';
import { addEvent, inTx } from './prm-gpl.service';
import { PrmMarksService, clearMark } from './prm-marks.service';
import { PRM_PERMISSION } from './prm-permissions';
import { PrmSettingsService, Slab } from './prm-settings.service';

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v === null || v === undefined ? null : String(v).slice(0, 10));
const todayIst = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;
export const PAYOUT_MODES = ['CASH', 'CHEQUE', 'DD', 'NEFT', 'RTGS', 'IMPS', 'UPI', 'OTHER'] as const;

/** Commission on an amount from the slab table: rate of the slab the amount falls in (above min, up to and including max). */
export function slabRate(slabs: Slab[], dealType: 'GPL' | 'GPI', amount: number): number | null {
  const s = slabs.find((x) => x.dealType === dealType && (amount > x.minAmount || x.minAmount === 0) && (x.maxAmount === null || amount <= x.maxAmount));
  return s ? s.ratePercent : null;
}

/** Gross, TDS and net (rupees, 2 decimals). */
export function commissionMath(base: number, ratePercent: number, tdsPercent: number) {
  const gross = round2((base * ratePercent) / 100);
  const tds = round2((gross * tdsPercent) / 100);
  return { gross, tds, net: round2(gross - tds) };
}

/** An investment earns commission on its phase payments once SGK has the investor's first payment after the go-ahead. */
export const GPI_EARNING: DealStatus[] = ['ADVANCE_DONE', 'AGREEMENT_DONE', 'CLOSED', 'COMMISSION_PAID'];
/**
 * A land deal earns on its project's phase payments from its Advance on: SGK pays only the Advance, then the land is
 * offered for investment and investor money pays for it (the user, 19 Dec 2026).
 */
export const GPL_EARNING: DealStatus[] = ['ADVANCE_DONE', 'REGISTRATION_DONE', 'AGREEMENT_DONE', 'CLOSED', 'COMMISSION_PAID'];

/** Who caused a money change: staff recording a payment, or the partner confirming the go-ahead. */
export interface MoneyActor { actorType: 'STAFF' | 'GROWTH_PARTNER'; actorId: string; actorRole?: string }
export const staffActor = (a: StaffContext): MoneyActor => ({ actorType: 'STAFF', actorId: a.staffId, actorRole: a.role });
type Actor = MoneyActor;

/**
 * GP PRM — commission follows the money (the user's decisions of 19 Dec 2026).
 *
 * An investor pays a project in phases. For each phase payment SGK receives (STAGE_PAYMENT, status SUCCESS):
 *   - the GPI partner earns their rate × the payment (rate fixed from the slab of the whole investment amount);
 *   - the GPL partner whose land the project is earns their rate × the land part of the payment (rate fixed from the slab
 *     of the final land price; the land parts together never pass the final land price);
 *   - the landowner is owed the land part − the GPL commission − the GPI commission on that part (gross, before TDS) − the
 *     Advance SGK already paid them, which SGK takes back from the first investor money until it is recovered.
 * The land price is the final price once the land deal is closed, before that the price the landowner accepted.
 * Each is a line that is Due at once and is paid with its own date and UTR. A deal reaches "Commission paid" when all of
 * its money has come in and every line is paid.
 */
@Injectable()
export class PrmMoneyService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly settings: PrmSettingsService,
    private readonly audit: AuditService,
    private readonly marks: PrmMarksService,
  ) {}

  private staffAudit(c: PoolClient, actor: Actor, meta: RequestMeta, action: string, dealId: string, extra: Record<string, unknown>) {
    return this.audit.record({
      category: 'BUSINESS', actorType: actor.actorType, actorId: actor.actorId, ...(actor.actorRole ? { actorRole: actor.actorRole } : {}), action, entityType: 'prm_deal', entityId: dealId,
      ...extra, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    }, c);
  }

  /** The project of an investment, or the project made from a land deal. */
  async projectOf(db: Pool | PoolClient, dealId: string): Promise<string | null> {
    const r = await db.query(
      `SELECT coalesce((SELECT project_id FROM prm.gpi_details WHERE deal_id = $1), (SELECT id FROM prm.projects WHERE source_deal_id = $1)) AS p`, [dealId]);
    return r.rows[0]?.p ?? null;
  }

  /**
   * Makes the commission and landowner lines for every received phase payment on a project that does not have them yet.
   * Safe to call any number of times; call it in the same transaction as whatever made a payment count.
   */
  async syncProject(c: PoolClient, projectId: string, actor: Actor, meta: RequestMeta): Promise<void> {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`prm-money-${projectId}`]);
    const p = (await c.query(
      `SELECT p.name, p.source_deal_id, sd.status AS gpl_status, coalesce(sd.final_amount, g.accepted_price) AS land_price, sd.deal_code AS gpl_code,
              (SELECT coalesce(sum(m.amount), 0) FROM prm.money_events m WHERE m.deal_id = sd.id AND m.kind = 'ADVANCE') AS advance
         FROM prm.projects p LEFT JOIN prm.deals sd ON sd.id = p.source_deal_id LEFT JOIN prm.gpl_details g ON g.deal_id = sd.id
        WHERE p.id = $1`, [projectId])).rows[0];
    if (!p) return;
    const events = (await c.query(
      `SELECT m.id, m.deal_id, m.stage_no, m.amount, m.paid_on, d.status, d.deal_code, g.amount AS invested
         FROM prm.money_events m JOIN prm.deals d ON d.id = m.deal_id JOIN prm.gpi_details g ON g.deal_id = d.id
        WHERE g.project_id = $1 AND m.kind = 'STAGE_PAYMENT' AND m.status = 'SUCCESS' AND NOT EXISTS (SELECT 1 FROM prm.money_events rv WHERE rv.reverses_id = m.id)
        ORDER BY m.paid_on, m.created_at, m.id`, [projectId])).rows.filter((e) => GPI_EARNING.includes(e.status));
    if (!events.length) return;

    const s = await this.settings.view();
    const gplId: string | null = p.source_deal_id;
    const gplOn = !!gplId && GPL_EARNING.includes(p.gpl_status);
    const landPrice = Number(p.land_price ?? 0);
    const dealIds = [...new Set(events.map((e) => e.deal_id as string)), ...(gplId ? [gplId] : [])];
    const lines = (await c.query('SELECT deal_id, source_event_id, gross FROM prm.commissions WHERE deal_id = ANY($1::uuid[])', [dealIds])).rows;
    // Deals paid the old way (one commission on the whole amount at Close) get no phase lines.
    const whole = new Set(lines.filter((l) => !l.source_event_id).map((l) => l.deal_id as string));
    const hasLine = (dealId: string, eventId: string) => lines.some((l) => l.deal_id === dealId && l.source_event_id === eventId);
    const land = gplOn ? (await c.query('SELECT source_event_id, land_part, advance_recovered FROM prm.landowner_payouts WHERE gpl_deal_id = $1', [gplId])).rows : [];
    let landUsed = land.reduce((a, r) => a + Number(r.land_part), 0);
    let advanceLeft = round2(Number(p.advance ?? 0) - land.reduce((a, r) => a + Number(r.advance_recovered), 0));

    let gplRate: number | null = null;
    if (gplOn) {
      gplRate = slabRate(s.slabs, 'GPL', landPrice);
      if (gplRate === null) throw new ApiError('VALIDATION_FAILED', { fields: { slabs: 'No GPL commission slab covers the land price; check PRM settings' } }, 'No GPL commission slab covers the land price. Check PRM settings.');
    }
    const insertLine = (dealId: string, e: Record<string, any>, base: number, rate: number, m: ReturnType<typeof commissionMath>, sourceDealId: string | null) => c.query(
      `INSERT INTO prm.commissions (deal_id, base_amount, rate_percent, gross, tds_percent, tds_amount, net, source_event_id, stage_no, source_deal_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [dealId, base, rate, m.gross, s.tdsPercent, m.tds, m.net, e.id, e.stage_no, sourceDealId]);

    for (const e of events) {
      const received = Number(e.amount);
      const gpiRate = slabRate(s.slabs, 'GPI', Number(e.invested));
      if (gpiRate === null) throw new ApiError('VALIDATION_FAILED', { fields: { slabs: 'No GPI commission slab covers this investment; check PRM settings' } }, 'No GPI commission slab covers this investment. Check PRM settings.');
      const gpi = commissionMath(received, gpiRate, s.tdsPercent);
      if (!whole.has(e.deal_id) && !hasLine(e.deal_id, e.id)) {
        await insertLine(e.deal_id, e, received, gpiRate, gpi, null);
        await this.staffAudit(c, actor, meta, 'PRM_COMMISSION_DUE', e.deal_id, {
          after: { stageNo: e.stage_no, base: received, ratePercent: gpiRate, ...gpi },
          metadata: { notice: `Commission due for phase ${e.stage_no} (${inr(received)} received): ${inr(gpi.net)} after TDS (gross ${inr(gpi.gross)}).` },
        });
      }
      if (!gplOn || land.some((r) => r.source_event_id === e.id)) continue;
      const landPart = round2(Math.min(received, landPrice - landUsed));
      if (landPart <= 0) continue; // the land is fully paid for: the rest of the money is not land money
      landUsed += landPart;
      const gpl = commissionMath(landPart, gplRate!, s.tdsPercent);
      if (!whole.has(gplId!) && !hasLine(gplId!, e.id)) {
        await insertLine(gplId!, e, landPart, gplRate!, gpl, e.deal_id);
        await this.staffAudit(c, actor, meta, 'PRM_COMMISSION_DUE', gplId!, {
          after: { stageNo: e.stage_no, fromInvestment: e.deal_code, base: landPart, ratePercent: gplRate, ...gpl },
          metadata: { notice: `An investor paid ${inr(landPart)} towards this land (phase ${e.stage_no} of ${e.deal_code}). Commission due: ${inr(gpl.net)} after TDS (gross ${inr(gpl.gross)}).` },
        });
      }
      const gpiOnLand = round2((gpi.gross * landPart) / received);
      const beforeAdvance = round2(landPart - gpl.gross - gpiOnLand);
      const recovered = round2(Math.max(0, Math.min(advanceLeft, beforeAdvance))); // SGK takes its Advance back first
      advanceLeft = round2(advanceLeft - recovered);
      await c.query(
        `INSERT INTO prm.landowner_payouts (gpl_deal_id, source_event_id, received, land_part, gpl_commission, gpi_commission, advance_recovered, amount)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [gplId, e.id, received, landPart, gpl.gross, gpiOnLand, recovered, round2(beforeAdvance - recovered)]);
    }
  }

  /** Is all of this deal's money in? GPI: its phases add up to the investment. GPL: the land parts add up to the land price. */
  private async fullyEarned(c: PoolClient, d: { id: string; deal_type: string; final_amount: unknown }): Promise<boolean> {
    if (d.deal_type === 'GPI') {
      const r = (await c.query(
        `SELECT g.amount, coalesce((SELECT sum(m.amount) FROM prm.money_events m WHERE m.deal_id = g.deal_id AND m.kind = 'STAGE_PAYMENT' AND m.status = 'SUCCESS' AND NOT EXISTS (SELECT 1 FROM prm.money_events rv WHERE rv.reverses_id = m.id)), 0) AS received
           FROM prm.gpi_details g WHERE g.deal_id = $1`, [d.id])).rows[0];
      return !!r && Number(r.received) >= Number(r.amount);
    }
    const base = Number((await c.query('SELECT coalesce(sum(land_part), 0) AS s FROM prm.landowner_payouts WHERE gpl_deal_id = $1', [d.id])).rows[0].s);
    return base >= Number(d.final_amount ?? 0) - 0.005;
  }

  /**
   * A closed deal becomes "Commission paid" when it has commission, none of it is still due, and no more money is to come
   * (a whole-deal line from before 19 Dec 2026 counts as all of it).
   */
  async settle(c: PoolClient, dealId: string, actor: Actor): Promise<DealStatus> {
    const d = (await c.query('SELECT id, status, deal_type, final_amount FROM prm.deals WHERE id = $1', [dealId])).rows[0];
    if (!d || d.status !== 'CLOSED') return d?.status;
    const r = (await c.query(
      `SELECT count(*) AS n, count(*) FILTER (WHERE status = 'DUE') AS due, bool_or(source_event_id IS NULL) AS whole FROM prm.commissions WHERE deal_id = $1`, [dealId])).rows[0];
    if (!Number(r.n) || Number(r.due) > 0) return 'CLOSED';
    if (!r.whole && !(await this.fullyEarned(c, d))) return 'CLOSED';
    await c.query(`UPDATE prm.deals SET status = 'COMMISSION_PAID', status_changed_at = now(), updated_at = now() WHERE id = $1`, [dealId]);
    await clearMark(c, dealId, 'PAYOUT');
    await addEvent(c, { dealId, event: 'COMMISSION_PAID', from: 'CLOSED', to: 'COMMISSION_PAID', partnerVisible: true, actorType: actor.actorType, actorId: actor.actorId });
    return 'COMMISSION_PAID';
  }

  /** Pays one Due commission line into the partner's bank account (or the nominee's after a recorded death). */
  async payout(actor: StaffContext, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const v = parsePayout(body);
    return inTx(this.pool, async (c) => {
      if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
      const d = (await c.query(`SELECT * FROM prm.deals WHERE id = $1 AND status <> 'DRAFT' FOR UPDATE`, [dealId])).rows[0];
      if (!d) throw new ApiError('NOT_FOUND');
      const due = (await c.query(`SELECT * FROM prm.commissions WHERE deal_id = $1 AND status = 'DUE' ORDER BY created_at FOR UPDATE`, [dealId])).rows;
      // Which line: the one named, or the only one that is due.
      const line = v.lineId ? due.find((l) => l.id === v.lineId) : due.length === 1 ? due[0] : null;
      if (!line) {
        throw new ApiError('VALIDATION_FAILED', { fields: { lineId: due.length ? 'Choose which commission line you paid' : 'No commission is due on this deal' } },
          due.length ? 'Choose which commission line you paid.' : 'No commission is due on this deal.');
      }
      const bank = await this.marks.payee(c, d.growth_partner_id);
      if (!bank) {
        const msg = 'No bank account to pay into yet (the partner\'s, or the nominee\'s after a recorded death).';
        throw new ApiError('VALIDATION_FAILED', { fields: { bank: msg } }, msg);
      }
      const snapshot = { paidTo: bank.paidTo, nomineeName: bank.nomineeName ?? null, holderName: bank.holderName, ifsc: bank.ifsc, bankName: bank.bankName, accountLast4: bank.accountNumber.slice(-4) };
      await c.query(`UPDATE prm.commissions SET status = 'PAID', paid_on = $2, utr = $3, paid_by = $4, bank_snapshot = $5 WHERE id = $1`,
        [line.id, v.paidOn, v.utr, actor.staffId, JSON.stringify(snapshot)]);
      await c.query(
        `INSERT INTO prm.money_events (deal_id, kind, stage_no, amount, paid_on, mode, reference, recorded_by) VALUES ($1, 'COMMISSION_PAYOUT', $2, $3, $4, $5, $6, $7)`,
        [dealId, line.stage_no, line.net, v.paidOn, v.mode, v.utr, actor.staffId],
      );
      const status = await this.settle(c, dealId, staffActor(actor));
      if (status !== 'COMMISSION_PAID') {
        await addEvent(c, { dealId, event: 'COMMISSION_PART_PAID', comment: `Commission${line.stage_no ? ` for phase ${line.stage_no}` : ''} paid: ${inr(Number(line.net))}.`, partnerVisible: true, actorType: 'STAFF', actorId: actor.staffId });
      }
      const what = line.stage_no ? ` for phase ${line.stage_no}` : '';
      await this.staffAudit(c, staffActor(actor), meta, 'PRM_COMMISSION_PAID', dealId, {
        after: { status, lineId: line.id, stageNo: line.stage_no, paidOn: v.paidOn, utr: v.utr, net: Number(line.net), bank: snapshot },
        metadata: { notice: `Commission${what} of ${inr(Number(line.net))} paid to your account ending ${snapshot.accountLast4} (UTR ${v.utr}).` },
      });
      return { status, lineId: line.id };
    });
  }

  /** Records SGK's payment to the landowner for one received phase payment (land deal screen). */
  async landownerPayout(actor: StaffContext, dealId: string, body: Record<string, unknown>, meta: RequestMeta) {
    const v = parsePayout(body);
    const id = typeof body.payoutId === 'string' ? body.payoutId : '';
    if (!UUID_RE.test(id)) throw new ApiError('VALIDATION_FAILED', { fields: { payoutId: 'Choose which landowner payment you made' } });
    return inTx(this.pool, async (c) => {
      if (!UUID_RE.test(dealId)) throw new ApiError('NOT_FOUND');
      const l = (await c.query(`SELECT * FROM prm.landowner_payouts WHERE id = $1 AND gpl_deal_id = $2 FOR UPDATE`, [id, dealId])).rows[0];
      if (!l) throw new ApiError('NOT_FOUND');
      if (l.status === 'PAID') throw new ApiError('VALIDATION_FAILED', { fields: { payoutId: 'This landowner payment is already recorded' } });
      await c.query(`UPDATE prm.landowner_payouts SET status = 'PAID', paid_on = $2, mode = $3, utr = $4, paid_by = $5 WHERE id = $1`, [id, v.paidOn, v.mode, v.utr, actor.staffId]);
      await c.query(
        `INSERT INTO prm.money_events (deal_id, kind, amount, paid_on, mode, reference, recorded_by) VALUES ($1, 'LANDOWNER_PAYOUT', $2, $3, $4, $5, $6)`,
        [dealId, l.amount, v.paidOn, v.mode, v.utr, actor.staffId],
      );
      await this.staffAudit(c, staffActor(actor), meta, 'PRM_LANDOWNER_PAID', dealId, {
        after: { payoutId: id, amount: Number(l.amount), paidOn: v.paidOn, mode: v.mode, utr: v.utr },
      });
      return { ok: true };
    });
  }

  /** The money part of a deal screen: its commission lines; for a land deal, staff also see the landowner payouts. */
  async dealMoney(dealId: string, viewer: { kind: 'PARTNER' } | { kind: 'STAFF'; actor: StaffContext }) {
    const staff = viewer.kind === 'STAFF';
    const has = (p: string) => staff && (viewer as { actor: StaffContext }).actor.permissions.includes(p);
    const [lines, d] = await Promise.all([
      this.pool.query(
        `SELECT c.*, m.paid_on AS received_on, sd.deal_code AS source_code FROM prm.commissions c
           LEFT JOIN prm.money_events m ON m.id = c.source_event_id LEFT JOIN prm.deals sd ON sd.id = c.source_deal_id
          WHERE c.deal_id = $1 ORDER BY coalesce(m.paid_on, c.created_at::date), c.created_at`, [dealId]),
      this.pool.query(
        `SELECT d.deal_type, coalesce(d.final_amount, gl.accepted_price) AS land_price, g.amount AS invested,
                (SELECT coalesce(sum(m.amount), 0) FROM prm.money_events m WHERE m.deal_id = d.id AND m.kind = 'STAGE_PAYMENT' AND m.status = 'SUCCESS' AND NOT EXISTS (SELECT 1 FROM prm.money_events rv WHERE rv.reverses_id = m.id)) AS received,
                (SELECT coalesce(sum(lp.land_part), 0) FROM prm.landowner_payouts lp WHERE lp.gpl_deal_id = d.id) AS land_received,
                (SELECT p.name FROM prm.projects p WHERE p.source_deal_id = d.id) AS project_name
           FROM prm.deals d LEFT JOIN prm.gpi_details g ON g.deal_id = d.id LEFT JOIN prm.gpl_details gl ON gl.deal_id = d.id WHERE d.id = $1`, [dealId]),
    ]);
    const x = d.rows[0];
    const items = lines.rows.map((r) => ({
      id: r.id, stageNo: r.stage_no, fromDealCode: r.source_code ?? null, receivedOn: day(r.received_on), base: num(r.base_amount), ratePercent: num(r.rate_percent),
      gross: num(r.gross), tdsPercent: num(r.tds_percent), tds: num(r.tds_amount), net: num(r.net), status: r.status as 'DUE' | 'PAID',
      paidOn: day(r.paid_on), utr: r.utr, accountLast4: r.bank_snapshot?.accountLast4 ?? null, wholeDeal: r.source_event_id === null,
    }));
    const sum = (f: (i: (typeof items)[number]) => boolean) => round2(items.filter(f).reduce((a, i) => a + (i.net ?? 0), 0));
    const gpl = x?.deal_type === 'GPL';
    const out = {
      lines: items,
      totals: { net: sum(() => true), paid: sum((i) => i.status === 'PAID'), due: sum((i) => i.status === 'DUE') },
      // How much of the money behind this commission has come in.
      progress: gpl
        ? { kind: 'LAND' as const, total: num(x?.land_price), received: num(x?.land_received), projectName: x?.project_name ?? null }
        : { kind: 'INVESTMENT' as const, total: num(x?.invested), received: num(x?.received), projectName: null },
    };
    if (!staff) return out;
    const lo = gpl ? (await this.pool.query(
      `SELECT lp.*, m.paid_on AS received_on, m.stage_no, d.deal_code AS from_code FROM prm.landowner_payouts lp
         JOIN prm.money_events m ON m.id = lp.source_event_id JOIN prm.deals d ON d.id = m.deal_id
        WHERE lp.gpl_deal_id = $1 ORDER BY m.paid_on, lp.created_at`, [dealId])).rows : [];
    return {
      ...out,
      landowner: gpl ? lo.map((r) => ({
        id: r.id, fromDealCode: r.from_code, stageNo: r.stage_no, receivedOn: day(r.received_on), received: num(r.received), landPart: num(r.land_part),
        gplCommission: num(r.gpl_commission), gpiCommission: num(r.gpi_commission), advanceRecovered: num(r.advance_recovered), amount: num(r.amount), status: r.status as 'DUE' | 'PAID',
        paidOn: day(r.paid_on), mode: r.mode, utr: r.utr,
      })) : null,
      canPayout: has(PRM_PERMISSION.commissionPayout),
    };
  }

  /** Money on a project for the staff project screen: received, commissions and what the landowner is owed / was paid. */
  async projectMoney(projectId: string) {
    const r = (await this.pool.query(
      `SELECT
         (SELECT coalesce(sum(m.amount), 0) FROM prm.money_events m JOIN prm.gpi_details g ON g.deal_id = m.deal_id
           WHERE g.project_id = $1 AND m.kind = 'STAGE_PAYMENT' AND m.status = 'SUCCESS' AND NOT EXISTS (SELECT 1 FROM prm.money_events rv WHERE rv.reverses_id = m.id)) AS received,
         (SELECT coalesce(sum(c.gross), 0) FROM prm.commissions c JOIN prm.gpi_details g ON g.deal_id = c.deal_id WHERE g.project_id = $1 AND c.source_event_id IS NOT NULL) AS gpi_gross,
         (SELECT coalesce(sum(c.gross), 0) FROM prm.commissions c JOIN prm.projects p ON p.source_deal_id = c.deal_id WHERE p.id = $1 AND c.source_event_id IS NOT NULL) AS gpl_gross,
         (SELECT coalesce(sum(lp.amount) FILTER (WHERE lp.status = 'DUE'), 0) FROM prm.landowner_payouts lp JOIN prm.projects p ON p.source_deal_id = lp.gpl_deal_id WHERE p.id = $1) AS lo_due,
         (SELECT coalesce(sum(lp.amount) FILTER (WHERE lp.status = 'PAID'), 0) FROM prm.landowner_payouts lp JOIN prm.projects p ON p.source_deal_id = lp.gpl_deal_id WHERE p.id = $1) AS lo_paid`,
      [projectId])).rows[0];
    return {
      received: Number(r.received), gpiCommission: Number(r.gpi_gross), gplCommission: Number(r.gpl_gross),
      landownerDue: Number(r.lo_due), landownerPaid: Number(r.lo_paid),
    };
  }
}

function parsePayout(body: Record<string, unknown>) {
  const paidOn = typeof body.paidOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.paidOn) ? body.paidOn : '';
  const utr = typeof body.utr === 'string' ? body.utr.trim().toUpperCase().slice(0, 40) : '';
  const mode = (PAYOUT_MODES as readonly string[]).includes(String(body.mode)) ? String(body.mode) : 'NEFT';
  const lineId = typeof body.lineId === 'string' && UUID_RE.test(body.lineId) ? body.lineId : null;
  const fields: Record<string, string> = {};
  if (!paidOn || Number.isNaN(Date.parse(paidOn)) || paidOn > todayIst()) fields.paidOn = 'Choose the payout date (not in the future)';
  if (!/^[A-Z0-9]{6,40}$/.test(utr)) fields.utr = 'Enter the UTR / transaction reference';
  if (Object.keys(fields).length) throw new ApiError('VALIDATION_FAILED', { fields });
  return { paidOn, utr, mode, lineId };
}
