import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { DEAL_STATUSES, DealStatus, STAFF_STATUS_LABEL } from './deal-status';

const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);

/**
 * GP PRM reports (permission prm.reports): pipeline, review ageing, Growth Partner performance, investments,
 * ROI (return) schedule and commission. Figures only; no KYC, Aadhaar, PAN or bank numbers. The screen exports them
 * to PDF / Excel / Word with the same helper as the booking reports.
 */
@Injectable()
export class PrmReportsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async run(query: Record<string, unknown>) {
    const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const from = isDay(query.from) ? query.from : `${today.slice(0, 4)}-01-01`;
    const to = isDay(query.to) ? query.to : today;
    if (from > to) throw new ApiError('VALIDATION_FAILED', { fields: { to: 'The end date must be on or after the start date' } });
    if (query.type !== undefined && query.type !== '' && query.type !== 'GPL' && query.type !== 'GPI') {
      throw new ApiError('VALIDATION_FAILED', { fields: { type: 'Must be GPL or GPI' } });
    }
    const type = query.type === 'GPL' || query.type === 'GPI' ? query.type : null;
    const range = [from, to, type];
    // Deals sent in the period (by first submission date, IST), of the chosen type (GPL / GPI / both).
    const inRange = `d.submitted_at IS NOT NULL AND (d.submitted_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date
                     AND ($3::varchar IS NULL OR d.deal_type::text = $3::varchar)`;
    const gpiOnly = `($3::varchar IS NULL OR $3::varchar = 'GPI')`;

    const [pipeline, ageing, gp, inv, roi, comm] = await Promise.all([
      this.pool.query(
        `SELECT d.status, d.deal_type, count(*) AS n, coalesce(sum(coalesce(d.final_amount, g.asking_price, i.amount)), 0) AS value
           FROM prm.deals d LEFT JOIN prm.gpl_details g ON g.deal_id = d.id LEFT JOIN prm.gpi_details i ON i.deal_id = d.id
          WHERE ${inRange} GROUP BY d.status, d.deal_type`, range),
      // How long each deal waits at each review step (from its history), for deals sent in the period.
      this.pool.query(
        `WITH steps AS (
           SELECT e.deal_id, e.to_status, e.created_at,
                  lead(e.created_at) OVER (PARTITION BY e.deal_id ORDER BY e.id) AS left_at
             FROM prm.deal_events e WHERE e.to_status IS NOT NULL)
         SELECT s.to_status AS status, count(*) AS n,
                avg(extract(epoch FROM (coalesce(s.left_at, now()) - s.created_at)) / 86400) AS avg_days,
                max(extract(epoch FROM (coalesce(s.left_at, now()) - s.created_at)) / 86400) AS max_days,
                count(*) FILTER (WHERE s.left_at IS NULL) AS open_now
           FROM steps s JOIN prm.deals d ON d.id = s.deal_id
          WHERE ${inRange} AND s.to_status IN ('SUBMITTED', 'RESUBMITTED', 'INTERNAL_REVIEW', 'LEGAL_REVIEW', 'AWAITING_FINAL_APPROVAL', 'GO_AHEAD_SENT', 'PARTNER_CONFIRMED')
          GROUP BY s.to_status`, range),
      this.pool.query(
        `SELECT p.gp_id, p.full_name,
                count(*) FILTER (WHERE d.deal_type = 'GPL') AS gpl, count(*) FILTER (WHERE d.deal_type = 'GPI') AS gpi,
                count(*) FILTER (WHERE d.status IN ('CLOSED', 'COMMISSION_PAID')) AS closed,
                count(*) FILTER (WHERE d.status = 'REJECTED') AS rejected,
                coalesce(sum((SELECT sum(c.net) FROM prm.commissions c WHERE c.deal_id = d.id)), 0) AS commission_net
           FROM prm.deals d JOIN partner.growth_partners p ON p.id = d.growth_partner_id
          WHERE ${inRange} GROUP BY p.gp_id, p.full_name ORDER BY count(*) DESC, p.full_name`, range),
      this.pool.query(
        `SELECT pr.name, pr.status, pr.project_value, pr.tenure_months,
                coalesce(sum(i.amount) FILTER (WHERE d.status NOT IN ('DRAFT', 'REJECTED', 'WITHDRAWN')), 0) AS committed,
                count(d.id) FILTER (WHERE d.status NOT IN ('DRAFT', 'REJECTED', 'WITHDRAWN')) AS investments,
                coalesce((SELECT sum(m.amount) FROM prm.money_events m JOIN prm.gpi_details gi ON gi.deal_id = m.deal_id
                           WHERE gi.project_id = pr.id AND m.kind = 'STAGE_PAYMENT' AND m.status = 'SUCCESS' AND NOT EXISTS (SELECT 1 FROM prm.money_events rv WHERE rv.reverses_id = m.id) AND m.paid_on BETWEEN $1::date AND $2::date), 0) AS received
           FROM prm.projects pr LEFT JOIN prm.gpi_details i ON i.project_id = pr.id LEFT JOIN prm.deals d ON d.id = i.deal_id
          WHERE ${gpiOnly}
          GROUP BY pr.id ORDER BY pr.name`, range),
      this.pool.query(
        `SELECT d.deal_code, pr.name AS project, r.year_no, r.due_date, r.amount,
                coalesce(m.paid_on, (SELECT max(ip.paid_on) FROM irm.payouts ip WHERE ip.return_id = r.id AND ip.kind = 'PAYOUT')) AS paid_on,
                (m.id IS NOT NULL OR coalesce((SELECT sum(ip.gross) FROM irm.payouts ip WHERE ip.return_id = r.id AND ip.kind = 'PAYOUT' AND NOT EXISTS (SELECT 1 FROM irm.payouts ir WHERE ir.reverses_id = ip.id)), 0) >= r.amount - 0.005) AS paid
           FROM prm.investment_returns r JOIN prm.deals d ON d.id = r.deal_id JOIN prm.gpi_details i ON i.deal_id = d.id
           JOIN prm.projects pr ON pr.id = i.project_id LEFT JOIN prm.money_events m ON m.return_id = r.id AND m.status = 'SUCCESS'
          WHERE ${gpiOnly} AND d.status NOT IN ('DRAFT', 'REJECTED', 'WITHDRAWN') AND r.due_date BETWEEN $1::date AND $2::date
          ORDER BY r.due_date, d.deal_code`, range),
      this.pool.query(
        `SELECT d.deal_code, d.deal_type, p.gp_id, p.full_name, c.stage_no, c.base_amount, c.rate_percent, c.gross, c.tds_amount, c.net, c.status, c.paid_on,
                c.created_at
           FROM prm.commissions c JOIN prm.deals d ON d.id = c.deal_id JOIN partner.growth_partners p ON p.id = d.growth_partner_id
          WHERE ((c.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date OR c.paid_on BETWEEN $1::date AND $2::date)
            AND ($3::varchar IS NULL OR d.deal_type::text = $3::varchar)
          ORDER BY c.created_at`, range),
    ]);

    const byStatus = new Map<string, { gpl: number; gpi: number; value: number }>();
    for (const r of pipeline.rows) {
      const x = byStatus.get(r.status) ?? { gpl: 0, gpi: 0, value: 0 };
      if (r.deal_type === 'GPL') x.gpl += n(r.n); else x.gpi += n(r.n);
      x.value += n(r.value);
      byStatus.set(r.status, x);
    }
    // In workflow order (Submitted → … → Commission paid, then Rejected / Withdrawn), as the deal moves.
    const order = (st: string) => { const i = (DEAL_STATUSES as readonly string[]).indexOf(st); return i < 0 ? 999 : i; };
    const pipelineRows = [...byStatus.entries()].sort((a, b) => order(a[0]) - order(b[0])).map(([status, x]) => ({ status, label: STAFF_STATUS_LABEL[status as DealStatus], ...x }));
    const total = pipelineRows.reduce((a, r) => a + r.gpl + r.gpi, 0);
    const comms = comm.rows.map((r) => ({
      dealCode: r.deal_code, dealType: r.deal_type, gpId: r.gp_id, partnerName: r.full_name, stageNo: r.stage_no ?? null, base: n(r.base_amount), ratePercent: n(r.rate_percent),
      gross: n(r.gross), tds: n(r.tds_amount), net: n(r.net), status: r.status, paidOn: day(r.paid_on), closedOn: day(r.created_at),
    }));
    const roiRows = roi.rows.map((r) => ({ dealCode: r.deal_code, project: r.project, yearNo: r.year_no, dueDate: day(r.due_date), amount: n(r.amount), paid: r.paid, paidOn: day(r.paid_on),
      overdue: !r.paid && day(r.due_date)! < today }));
    return {
      from, to, type,
      kpis: {
        dealsSent: total,
        closed: pipelineRows.filter((r) => r.status === 'CLOSED' || r.status === 'COMMISSION_PAID').reduce((a, r) => a + r.gpl + r.gpi, 0),
        pipelineValue: pipelineRows.filter((r) => !['CLOSED', 'COMMISSION_PAID', 'REJECTED', 'WITHDRAWN'].includes(r.status)).reduce((a, r) => a + r.value, 0),
        commissionDue: comms.filter((c) => c.status === 'DUE').reduce((a, c) => a + c.net, 0),
        commissionPaid: comms.filter((c) => c.status === 'PAID').reduce((a, c) => a + c.net, 0),
        returnsDue: roiRows.filter((r) => !r.paid).reduce((a, r) => a + r.amount, 0),
      },
      pipeline: pipelineRows,
      ageing: ageing.rows.map((r) => ({
        status: r.status, label: STAFF_STATUS_LABEL[r.status as DealStatus], deals: n(r.n), openNow: n(r.open_now),
        avgDays: Math.round(n(r.avg_days) * 10) / 10, maxDays: Math.round(n(r.max_days) * 10) / 10,
      })),
      partners: gp.rows.map((r) => ({ gpId: r.gp_id, name: r.full_name, gpl: n(r.gpl), gpi: n(r.gpi), closed: n(r.closed), rejected: n(r.rejected), commissionNet: n(r.commission_net) })),
      investments: inv.rows.map((r) => ({
        project: r.name, status: r.status, projectValue: n(r.project_value), committed: n(r.committed), investments: n(r.investments),
        open: Math.max(0, n(r.project_value) - n(r.committed)), received: n(r.received), tenureMonths: r.tenure_months,
      })),
      returns: roiRows,
      commissions: comms,
    };
  }
}
