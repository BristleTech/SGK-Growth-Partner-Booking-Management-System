import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { DealStatus, PartnerGroup, QUEUE_CHIPS, STAFF_STATUS_LABEL, partnerGroup } from './deal-status';
import { PRM_PERMISSION } from './prm-permissions';
import { PrmSettingsService, Slab } from './prm-settings.service';

/** The PRM permission that acts on a deal in each open status ("Waiting on me" in the Review queue). */
const ACTION_FOR: Partial<Record<DealStatus, string>> = {
  SUBMITTED: PRM_PERMISSION.reviewInternal,
  RESUBMITTED: PRM_PERMISSION.reviewInternal,
  INTERNAL_REVIEW: PRM_PERMISSION.reviewInternal,
  LEGAL_REVIEW: PRM_PERMISSION.legalChecklist,
  AWAITING_FINAL_APPROVAL: PRM_PERMISSION.finalApprove,
  PARTNER_CONFIRMED: PRM_PERMISSION.recordPayments,
  ADVANCE_DONE: PRM_PERMISSION.recordRegistration,
  REGISTRATION_DONE: PRM_PERMISSION.recordRegistration,
  AGREEMENT_DONE: PRM_PERMISSION.close,
  CLOSED: PRM_PERMISSION.commissionPayout,
};
/** The partner's "Latest updates" line for each history event they can see. */
const UPDATE_TEXT: Record<string, string> = {
  SUBMITTED: 'You sent this project to SGK',
  RESUBMITTED: 'You sent your changes to SGK',
  REVIEW_STARTED: 'SGK started reviewing',
  INTERNAL_APPROVED: 'Passed internal review',
  CHANGES_REQUESTED: 'SGK asked for changes',
  LEGAL_COMMENT: 'New comment from SGK Legal',
  REJECTED: 'Not approved',
  WITHDRAWN: 'You withdrew this project',
  GO_AHEAD_SENT: 'Approved: SGK sent the go-ahead. Please confirm',
  PARTNER_CONFIRMED: 'You confirmed the go-ahead',
  APPOINTMENT_BOOKED: 'Office visit booked',
  APPOINTMENT_CANCELLED: 'Office visit cancelled',
  ADVANCE_RECORDED: 'Advance recorded',
  STAGE_PAYMENT_RECORDED: 'Payment received',
  REGISTRATION_RECORDED: 'Registration done',
  AGREEMENT_RECORDED: 'Agreement done',
  CLOSED: 'Deal closed; commission due',
  COMMISSION_PAID: 'Commission paid',
  RETURN_PAID: 'Return paid',
  SCHEDULE_CHANGED: 'Payment dates updated',
  GO_AHEAD_WITHDRAWN: 'Go-ahead withdrawn',
};
/** Deals still in the pipeline (for the "Pipeline value" tile). */
const OPEN: DealStatus[] = [
  'SUBMITTED', 'RESUBMITTED', 'INTERNAL_REVIEW', 'CHANGES_REQUESTED', 'LEGAL_REVIEW', 'AWAITING_FINAL_APPROVAL', 'GO_AHEAD_SENT',
  'PARTNER_CONFIRMED', 'ADVANCE_DONE', 'REGISTRATION_DONE', 'AGREEMENT_DONE',
];
/** Statuses where the deal waits on SGK (for "Waiting over 5 days"). */
const WAITING_ON_SGK: DealStatus[] = ['SUBMITTED', 'RESUBMITTED', 'INTERNAL_REVIEW', 'LEGAL_REVIEW', 'AWAITING_FINAL_APPROVAL'];

export interface QueueRow {
  id: string; dealCode: string; title: string; dealType: 'GPL' | 'GPI'; partnerName: string; partnerGpId: string | null;
  status: DealStatus; statusLabel: string; waitingDays: number | null; value: number | null;
}

/** Partner "Projects → Overview" and "My projects", and the staff Review queue (PRM screen designs). */
@Injectable()
export class PrmOverviewService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly settings: PrmSettingsService, private readonly audit: AuditService) {}

  // ---------- partner ----------
  async partnerOverview(partnerId: string): Promise<{
    whatsappOptIn: boolean | null; counts: Record<Exclude<PartnerGroup, 'WITHDRAWN'>, number>;
    commission: { due: number; dueProjects: number; paidNet: number; paidProjects: number }; slabs: Slab[]; tdsPercent: number;
    updates: Array<{ dealId: string; dealCode: string | null; text: string; at: string }>;
  }> {
    const [pref, deals, s, events, cm] = await Promise.all([
      this.pool.query('SELECT whatsapp_opt_in FROM prm.partner_preferences WHERE growth_partner_id = $1', [partnerId]),
      this.pool.query<{ status: DealStatus; n: string }>('SELECT status, count(*) AS n FROM prm.deals WHERE growth_partner_id = $1 GROUP BY status', [partnerId]),
      this.settings.view(),
      this.pool.query(
        `SELECT d.id, d.deal_code, e.event, e.created_at FROM prm.deal_events e JOIN prm.deals d ON d.id = e.deal_id
          WHERE d.growth_partner_id = $1 AND e.partner_visible ORDER BY e.id DESC LIMIT 5`, [partnerId],
      ),
      this.pool.query(
        `SELECT coalesce(sum(c.net) FILTER (WHERE c.status = 'DUE'), 0) AS due, count(*) FILTER (WHERE c.status = 'DUE') AS due_n,
                coalesce(sum(c.net) FILTER (WHERE c.status = 'PAID'), 0) AS paid, count(*) FILTER (WHERE c.status = 'PAID') AS paid_n
           FROM prm.commissions c JOIN prm.deals d ON d.id = c.deal_id WHERE d.growth_partner_id = $1`, [partnerId],
      ),
    ]);
    const c = cm.rows[0];
    const counts = { DRAFT: 0, IN_REVIEW: 0, ACTION_NEEDED: 0, IN_PROGRESS: 0, CLOSED: 0, NOT_APPROVED: 0 };
    for (const r of deals.rows) {
      const g = partnerGroup(r.status);
      if (g !== 'WITHDRAWN') counts[g] += Number(r.n);
    }
    return {
      whatsappOptIn: pref.rows[0] ? pref.rows[0].whatsapp_opt_in : null,
      counts,
      commission: { due: Number(c.due), dueProjects: Number(c.due_n), paidNet: Number(c.paid), paidProjects: Number(c.paid_n) },
      slabs: s.slabs,
      tdsPercent: s.tdsPercent,
      updates: events.rows.map((r) => ({ dealId: r.id, dealCode: r.deal_code, text: UPDATE_TEXT[r.event] ?? 'Updated', at: r.created_at.toISOString() })),
    };
  }

  async partnerDeals(partnerId: string): Promise<{ items: Array<{ id: string; dealCode: string | null; title: string; dealType: string; status: DealStatus; group: PartnerGroup; value: number | null; updatedAt: string }> }> {
    const { rows } = await this.pool.query(
      `SELECT d.id, d.deal_code, d.title, d.deal_type, d.status, d.updated_at, coalesce(d.final_amount, g.asking_price, i.amount) AS asking_price
         FROM prm.deals d LEFT JOIN prm.gpl_details g ON g.deal_id = d.id LEFT JOIN prm.gpi_details i ON i.deal_id = d.id WHERE d.growth_partner_id = $1 ORDER BY d.updated_at DESC`,
      [partnerId],
    );
    return {
      items: rows.map((r) => ({
        id: r.id, dealCode: r.deal_code, title: r.title, dealType: r.deal_type, status: r.status, group: partnerGroup(r.status),
        value: r.asking_price === null ? null : Number(r.asking_price), updatedAt: r.updated_at.toISOString(),
      })),
    };
  }

  /** The one-time "Send me WhatsApp updates" choice; the partner can change it later. */
  async setWhatsapp(partnerId: string, body: Record<string, unknown>, meta: RequestMeta): Promise<{ whatsappOptIn: boolean }> {
    if (typeof body.optIn !== 'boolean') throw new ApiError('VALIDATION_FAILED', { fields: { optIn: 'Must be true or false' } });
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const before = (await client.query('SELECT whatsapp_opt_in FROM prm.partner_preferences WHERE growth_partner_id = $1 FOR UPDATE', [partnerId])).rows[0];
      await client.query(
        `INSERT INTO prm.partner_preferences (growth_partner_id, whatsapp_opt_in) VALUES ($1, $2)
         ON CONFLICT (growth_partner_id) DO UPDATE SET whatsapp_opt_in = EXCLUDED.whatsapp_opt_in, updated_at = now()`,
        [partnerId, body.optIn],
      );
      await this.audit.record({
        category: 'BUSINESS', actorType: 'GROWTH_PARTNER', actorId: partnerId, action: 'PRM_WHATSAPP_CHOICE_CHANGED', entityType: 'growth_partner',
        entityId: partnerId, before: before ? { whatsappOptIn: before.whatsapp_opt_in } : null, after: { whatsappOptIn: body.optIn },
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return { whatsappOptIn: body.optIn };
  }

  // ---------- staff ----------
  /** Review queue: sent deals, oldest wait first. chip = WAITING_ON_ME or one of QUEUE_CHIPS; type = GPL / GPI; q = search. */
  async queue(actor: StaffContext, query: Record<string, unknown>): Promise<{
    tiles: { newThisWeek: number; waitingOverWeek: number; pipelineValue: number; commissionDue: number | null };
    chips: Record<string, number>; items: QueueRow[];
  }> {
    const chip = typeof query.chip === 'string' ? query.chip : '';
    const type = query.type === 'GPL' || query.type === 'GPI' ? query.type : null;
    const q = typeof query.q === 'string' ? query.q.trim().slice(0, 80) : '';
    const { rows } = await this.pool.query(
      `SELECT d.id, d.deal_code, d.title, d.deal_type, d.status, d.submitted_at, d.status_changed_at, g.full_name, g.gp_id, coalesce(d.final_amount, l.asking_price, i.amount) AS asking_price
         FROM prm.deals d JOIN partner.growth_partners g ON g.id = d.growth_partner_id LEFT JOIN prm.gpl_details l ON l.deal_id = d.id
         LEFT JOIN prm.gpi_details i ON i.deal_id = d.id
        WHERE d.status <> 'DRAFT'
        ORDER BY d.status_changed_at ASC`,
    );
    const due = (await this.pool.query(`SELECT coalesce(sum(net), 0) AS s FROM prm.commissions WHERE status = 'DUE'`)).rows[0].s;
    const now = Date.now();
    const mine = (s: DealStatus) => {
      const p = ACTION_FOR[s];
      return !!p && actor.permissions.includes(p);
    };
    const all: QueueRow[] = rows.map((r) => ({
      id: r.id, dealCode: r.deal_code, title: r.title, dealType: r.deal_type, partnerName: r.full_name, partnerGpId: r.gp_id,
      status: r.status, statusLabel: STAFF_STATUS_LABEL[r.status as DealStatus],
      waitingDays: WAITING_ON_SGK.includes(r.status) ? Math.floor((now - r.status_changed_at.getTime()) / 86_400_000) : null,
      value: r.asking_price === null ? null : Number(r.asking_price),
    }));
    const chips: Record<string, number> = { WAITING_ON_ME: all.filter((d) => mine(d.status)).length };
    for (const [k, list] of Object.entries(QUEUE_CHIPS)) chips[k] = all.filter((d) => list.includes(d.status)).length;
    let items = chip === 'WAITING_ON_ME' ? all.filter((d) => mine(d.status)) : QUEUE_CHIPS[chip] ? all.filter((d) => QUEUE_CHIPS[chip].includes(d.status)) : all;
    if (type) items = items.filter((d) => d.dealType === type);
    if (q) {
      const needle = q.toLowerCase();
      items = items.filter((d) => [d.dealCode, d.title, d.partnerName, d.partnerGpId ?? ''].some((v) => v.toLowerCase().includes(needle)));
    }
    return {
      tiles: {
        newThisWeek: rows.filter((r) => r.submitted_at && now - r.submitted_at.getTime() < 7 * 86_400_000).length,
        waitingOverWeek: all.filter((d) => (d.waitingDays ?? 0) > 7).length,
        // Asking price of every open land deal plus the amount of every open investment.
        pipelineValue: all.filter((d) => OPEN.includes(d.status)).reduce((sum, d) => sum + (d.value ?? 0), 0),
        commissionDue: Number(due),
      },
      chips,
      items,
    };
  }
}
