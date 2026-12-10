import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { Range, parseRange } from './report-range';

export const EXPORT_FORMATS = ['PDF', 'EXCEL', 'WORD'];

/** Approved definitions (P11-1), shown under each report as "How this is counted". */
export const DEFINITIONS: Record<string, string> = {
  bookings: 'Total bookings: requests by submission date (includes manual and reschedule bookings), with a breakdown by current status. Confirmed meetings (confirmed, checked in, completed or no-show), completed meetings and no-shows: by meeting date. The original of a rescheduled booking is not counted as a meeting; Declined and Rescheduled appear only in the status breakdown. Cancellations, rejections and expiries: by the date each happened.',
  utilisation: 'Available cabin-slots = working days in the range × 7 slots × 5 cabins, minus holidays and cells blocked by SGK admin. Actual utilisation = cabin-slots checked in or completed ÷ available. Reserved utilisation = cabin-slots confirmed, checked in, completed or no-show ÷ available. By meeting date. The two measures are different — do not compare one with the other.',
  'gp-activity': 'Active Growth Partners. Submitted: requests by submission date. Confirmed, completed and no-shows: meetings by meeting date. Cancellations: by cancellation date. Last meeting: the latest meeting date (confirmed or later) up to the end of the range.',
  'decision-makers': 'Requests by submission date, per requested decision maker. For MD, CEO and BDM requests: the leader’s first decision (approved, not approved, new time suggested).',
  purposes: 'Requests by submission date, per meeting purpose.',
  'kyc-pipeline': 'Registrations received and resubmissions: in the range. Pending activation, Active and Rejected: current totals. Median days to activation: registration → activation, for partners activated in the range.',
  turnaround: 'Calendar hours, IST; median and 90th percentile. Approval: leader requests whose first leader decision is in the range — sent to the leader → first decision. Confirmation: bookings confirmed in the range — submitted → confirmed; split into “No specific person” (submitted → confirmed) and leader requests (leader approval → confirmed). Fewer than 3 bookings: not enough data.',
  'guests-outcomes': 'Completed meetings by meeting date. Guests present: from check-in. Distinct guests: different guest records. Outcomes and follow-ups: counts only — no guest names, mobile numbers or meeting notes.',
};
const FILTERS: Record<string, { cabin: boolean; dm: boolean }> = {
  bookings: { cabin: true, dm: true }, utilisation: { cabin: true, dm: false }, 'gp-activity': { cabin: false, dm: false },
  'decision-makers': { cabin: true, dm: false }, purposes: { cabin: true, dm: true }, 'kyc-pipeline': { cabin: false, dm: false },
  turnaround: { cabin: true, dm: true }, 'guests-outcomes': { cabin: true, dm: true },
};
const MEETING = `('CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'NO_SHOW')`;
const ALL_STATUSES = ['UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED', 'AWAITING_CONFIRMATION', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'NO_SHOW',
  'CANCELLED', 'REJECTED', 'DECLINED', 'EXPIRED', 'RESCHEDULED'];
const n = (v: unknown) => Number(v ?? 0);
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const hours = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);

/**
 * Phase 11 reports (PRD §33, TS §41; M1–M17 as approved). Read-only transaction with a 5-second statement timeout;
 * reads only the `reporting` views/function and reference data — never changes anything.
 */
@Injectable()
export class ReportsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  list() {
    return Object.keys(DEFINITIONS).map((key) => ({ key, filters: FILTERS[key], definition: DEFINITIONS[key] }));
  }

  /** Runs report SQL in a READ ONLY transaction with statement_timeout = 5 s. */
  async readOnly<T>(fn: (c: PoolClient) => Promise<T>, timeoutMs = 5000): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN READ ONLY');
      await c.query(`SET LOCAL statement_timeout = ${Math.floor(timeoutMs)}`);
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      if ((e as { code?: string }).code === '57014') throw new ApiError('REPORT_TIMEOUT');
      throw e;
    } finally {
      c.release();
    }
  }

  /**
   * Report export (bug sheet Dec 2026; replaces "no export" from P11 — needs founder sign-off before release). The file
   * is built in the browser from the reports the Admin is looking at; this records who exported what, in which format,
   * for which range and filters. Nothing is returned and nothing else changes.
   */
  async logExport(body: Record<string, unknown>, staff: StaffContext, meta: RequestMeta): Promise<void> {
    const format = typeof body.format === 'string' ? body.format : '';
    if (!EXPORT_FORMATS.includes(format)) throw new ApiError('VALIDATION_FAILED', { fields: { format: 'Choose PDF, Excel or Word' } });
    const r = parseRange(body, { cabin: true, dm: true });
    await this.audit.record({
      category: 'SECURITY', actorType: 'STAFF', actorId: staff.staffId, actorRole: staff.role, action: 'REPORT_EXPORTED', entityType: 'report',
      metadata: { format, from: r.from, to: r.to, cabin: r.cabin, decisionMaker: r.dm }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
    });
  }

  async run(key: string, q: Record<string, unknown>) {
    if (!DEFINITIONS[key]) throw new ApiError('NOT_FOUND');
    const r = parseRange(q, FILTERS[key]);
    const data = await this.readOnly((c) => this.compute(c, key, r));
    return { key, range: { from: r.from, to: r.to }, filters: { cabin: r.cabin, decisionMaker: r.dm }, definition: DEFINITIONS[key], ...data };
  }

  /** Filter clause on reporting.booking_facts aliased f. Parameters start at $3 ($1 = from, $2 = to). */
  private filt(r: Range, args: unknown[]) {
    let w = '';
    if (r.cabin) { args.push(r.cabin); w += ` AND f.cabin_code = $${args.length}`; }
    if (r.dm) { args.push(r.dm); w += ` AND f.decision_maker = $${args.length}`; }
    return w;
  }

  async compute(c: PoolClient, key: string, r: Range): Promise<Record<string, unknown>> {
    const args: unknown[] = [r.from, r.to];
    const w = this.filt(r, args);
    const q = async (sql: string) => (await c.query(sql, args)).rows;
    switch (key) {
      case 'bookings': {
        const daily = await q(`WITH per AS (SELECT f.submitted_day AS d, count(*)::int AS n FROM reporting.booking_facts f
                                               WHERE f.submitted_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kolkata')
                                                 AND f.submitted_at < ($2::date::timestamp AT TIME ZONE 'Asia/Kolkata' + interval '1 day')${w} GROUP BY 1)
                               SELECT g::date::text AS day, coalesce(per.n, 0) AS n FROM generate_series($1::date, $2::date, interval '1 day') g
                                 LEFT JOIN per ON per.d = g::date ORDER BY 1`);
        const byStatus = Object.fromEntries((await q(`SELECT f.status, count(*)::int AS n FROM reporting.booking_facts f WHERE f.submitted_day BETWEEN $1 AND $2${w} GROUP BY 1`)).map((x) => [x.status, x.n]));
        const m = (await q(`SELECT count(*) FILTER (WHERE f.status IN ${MEETING})::int AS confirmed, count(*) FILTER (WHERE f.status = 'COMPLETED')::int AS completed,
                                   count(*) FILTER (WHERE f.status = 'NO_SHOW')::int AS no_shows
                              FROM reporting.booking_facts f WHERE f.meeting_day BETWEEN $1 AND $2${w}`))[0];
        const cx = (await q(`SELECT count(*)::int AS total, count(*) FILTER (WHERE f.cancelled_by_type = 'GROWTH_PARTNER')::int AS by_partner,
                                    count(*) FILTER (WHERE f.cancelled_by_type = 'STAFF')::int AS by_sgk,
                                    count(*) FILTER (WHERE x.cancelled_from_status = 'CONFIRMED')::int AS after_confirmation
                               FROM reporting.booking_facts f LEFT JOIN reporting.exit_facts x ON x.booking_id = f.id
                              WHERE f.status = 'CANCELLED' AND f.cancelled_day BETWEEN $1 AND $2${w}`))[0];
        const rj = (await q(`SELECT count(*)::int AS total, count(*) FILTER (WHERE f.rejected_by_role IN ('MD', 'CEO', 'BDM'))::int AS by_leader,
                                    count(*) FILTER (WHERE f.rejected_by_role = 'ADMIN')::int AS by_admin
                               FROM reporting.booking_facts f WHERE f.status = 'REJECTED' AND f.rejected_day BETWEEN $1 AND $2${w}`))[0];
        const ex = (await q(`SELECT count(*)::int AS total, count(*) FILTER (WHERE x.expiry_rule = 'AT_SLOT_START')::int AS pending,
                                    count(*) FILTER (WHERE x.expiry_rule = 'SUGGESTED_SLOT_NOT_ANSWERED')::int AS unanswered_suggestion
                               FROM reporting.booking_facts f LEFT JOIN reporting.exit_facts x ON x.booking_id = f.id
                              WHERE f.status = 'EXPIRED' AND f.expired_day BETWEEN $1 AND $2${w}`))[0];
        return {
          totalBookings: daily.reduce((a, d) => a + d.n, 0), daily,
          byStatus: ALL_STATUSES.map((s) => ({ status: s, n: byStatus[s] ?? 0 })),
          confirmedMeetings: m.confirmed, completedMeetings: m.completed, noShows: m.no_shows, noShowRate: pct(m.no_shows, m.completed + m.no_shows),
          cancelled: { total: cx.total, byPartner: cx.by_partner, bySgk: cx.by_sgk, afterConfirmation: cx.after_confirmation, beforeConfirmation: cx.total - cx.after_confirmation },
          rejected: { total: rj.total, byLeader: rj.by_leader, byAdmin: rj.by_admin },
          expired: { total: ex.total, pending: ex.pending, unansweredSuggestion: ex.unanswered_suggestion },
        };
      }
      case 'utilisation': {
        const cw = r.cabin ? ` AND c.code = $3` : '';
        const cells = await q(`WITH avail AS (SELECT * FROM reporting.available_cells($1, $2)),
                                    av AS (SELECT cabin_id, slot_id, count(*)::int AS available FROM avail GROUP BY 1, 2),
                                    used AS (SELECT f.cabin_id, f.slot_id,
                                                    count(*) FILTER (WHERE f.status IN ('CHECKED_IN', 'COMPLETED'))::int AS actual,
                                                    count(*) FILTER (WHERE f.status IN ${MEETING})::int AS reserved
                                               FROM reporting.booking_facts f JOIN avail a ON a.day = f.meeting_day AND a.cabin_id = f.cabin_id AND a.slot_id = f.slot_id
                                              WHERE f.meeting_day BETWEEN $1 AND $2 GROUP BY 1, 2)
                               SELECT c.code AS cabin, c.name AS cabin_name, c.display_order AS co, s.code AS slot, to_char(s.start_time, 'HH24:MI') AS start,
                                      to_char(s.end_time, 'HH24:MI') AS "end", s.display_order AS so,
                                      coalesce(av.available, 0) AS available, coalesce(used.actual, 0) AS actual, coalesce(used.reserved, 0) AS reserved
                                 FROM master.cabins c CROSS JOIN master.slots s
                                 LEFT JOIN av ON av.cabin_id = c.id AND av.slot_id = s.id
                                 LEFT JOIN used ON used.cabin_id = c.id AND used.slot_id = s.id
                                WHERE c.is_active AND s.is_active${cw}`);
        const roll = (k: 'cabin' | 'slot') => {
          const m = new Map<string, { key: string; label: string; order: number; available: number; actual: number; reserved: number; start?: string; end?: string }>();
          for (const x of cells) {
            const id = x[k];
            const e = m.get(id) ?? { key: id, label: k === 'cabin' ? x.cabin_name : x.slot, order: k === 'cabin' ? x.co : x.so, available: 0, actual: 0, reserved: 0, start: x.start, end: x.end };
            e.available += x.available; e.actual += x.actual; e.reserved += x.reserved;
            m.set(id, e);
          }
          return [...m.values()].sort((a, b) => a.order - b.order).map(({ order: _o, ...e }) => ({ ...e, actualPct: pct(e.actual, e.available), reservedPct: pct(e.reserved, e.available) }));
        };
        const tot = cells.reduce((a, x) => ({ available: a.available + x.available, actual: a.actual + x.actual, reserved: a.reserved + x.reserved }), { available: 0, actual: 0, reserved: 0 });
        return { total: { ...tot, actualPct: pct(tot.actual, tot.available), reservedPct: pct(tot.reserved, tot.available) }, byCabin: roll('cabin'), bySlot: roll('slot') };
      }
      case 'gp-activity': {
        const rows = await q(`SELECT p.full_name AS name, p.gp_id,
            (SELECT count(*) FROM reporting.booking_facts f WHERE f.growth_partner_id = p.id AND f.submitted_day BETWEEN $1 AND $2)::int AS submitted,
            (SELECT count(*) FROM reporting.booking_facts f WHERE f.growth_partner_id = p.id AND f.meeting_day BETWEEN $1 AND $2 AND f.status IN ${MEETING})::int AS confirmed,
            (SELECT count(*) FROM reporting.booking_facts f WHERE f.growth_partner_id = p.id AND f.meeting_day BETWEEN $1 AND $2 AND f.status = 'COMPLETED')::int AS completed,
            (SELECT count(*) FROM reporting.booking_facts f WHERE f.growth_partner_id = p.id AND f.meeting_day BETWEEN $1 AND $2 AND f.status = 'NO_SHOW')::int AS no_shows,
            (SELECT count(*) FROM reporting.booking_facts f WHERE f.growth_partner_id = p.id AND f.status = 'CANCELLED' AND f.cancelled_day BETWEEN $1 AND $2)::int AS cancelled,
            (SELECT max(f.meeting_day)::text FROM reporting.booking_facts f WHERE f.growth_partner_id = p.id AND f.status IN ${MEETING} AND f.meeting_day <= $2) AS last_meeting
           FROM partner.growth_partners p WHERE p.status = 'ACTIVE' ORDER BY 3 DESC, 4 DESC, p.full_name`);
        return { partners: rows.map((x) => ({ name: x.name, gpId: x.gp_id, submitted: x.submitted, confirmed: x.confirmed, completed: x.completed, noShows: x.no_shows, cancelled: x.cancelled, lastMeeting: x.last_meeting })) };
      }
      case 'decision-makers': {
        const rows = await q(`SELECT f.decision_maker AS dm, count(*)::int AS requests,
                                     count(*) FILTER (WHERE d.first_decision = 'APPROVED')::int AS approved,
                                     count(*) FILTER (WHERE d.first_decision = 'REJECTED')::int AS not_approved,
                                     count(*) FILTER (WHERE d.first_decision = 'NEW_SLOT_SUGGESTED')::int AS suggested
                                FROM reporting.booking_facts f LEFT JOIN reporting.decision_facts d ON d.booking_id = f.id
                               WHERE f.submitted_day BETWEEN $1 AND $2${w} GROUP BY 1`);
        const by = Object.fromEntries(rows.map((x) => [x.dm, x]));
        return { rows: ['MD', 'CEO', 'BDM', 'NONE'].map((dm) => {
          const x = by[dm] ?? { requests: 0, approved: 0, not_approved: 0, suggested: 0 };
          return dm === 'NONE' ? { decisionMaker: dm, requests: n(x.requests) } : { decisionMaker: dm, requests: n(x.requests), approved: n(x.approved), notApproved: n(x.not_approved), newTimeSuggested: n(x.suggested) };
        }) };
      }
      case 'purposes': {
        const rows = await q(`SELECT o.code, o.label, o.display_order, (SELECT count(*) FROM reporting.booking_facts f WHERE f.purpose_code = o.code AND f.submitted_day BETWEEN $1 AND $2${w})::int AS requests
                                FROM master.reference_options o WHERE o.list_key = 'MEETING_PURPOSE' ORDER BY o.display_order`);
        return { rows: rows.map((x) => ({ code: x.code, label: x.label, requests: x.requests })) };
      }
      case 'kyc-pipeline': {
        const x = (await q(`SELECT (SELECT count(*) FROM partner.growth_partners WHERE (registered_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2)::int AS received,
                                   (SELECT count(*) FROM platform.audit_events WHERE action = 'PARTNER_RESUBMITTED' AND (occurred_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2)::int AS resubmissions,
                                   (SELECT count(*) FROM partner.growth_partners WHERE status = 'PENDING_ACTIVATION')::int AS pending,
                                   (SELECT count(*) FROM partner.growth_partners WHERE status = 'ACTIVE')::int AS active,
                                   (SELECT count(*) FROM partner.growth_partners WHERE status = 'REJECTED')::int AS rejected,
                                   (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM activated_at - registered_at) / 86400)
                                      FROM partner.growth_partners WHERE activated_at IS NOT NULL AND (activated_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2) AS median_days,
                                   (SELECT count(*) FROM partner.growth_partners WHERE activated_at IS NOT NULL AND (activated_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2)::int AS activated`))[0];
        return { received: x.received, resubmissions: x.resubmissions, current: { pendingActivation: x.pending, active: x.active, rejected: x.rejected },
          activatedInRange: x.activated, medianDaysToActivation: x.activated >= 1 && x.median_days !== null ? Math.round(Number(x.median_days) * 10) / 10 : null };
      }
      case 'turnaround': {
        const stat = async (from: string, cond: string) => {
          const x = (await q(`SELECT count(*)::int AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY h) AS median, percentile_cont(0.9) WITHIN GROUP (ORDER BY h) AS p90
                                FROM (SELECT extract(epoch FROM ${from}) / 3600 AS h FROM reporting.booking_facts f
                                        LEFT JOIN reporting.decision_facts d ON d.booking_id = f.id WHERE ${cond}${w}) t WHERE h IS NOT NULL`))[0];
          return x.n >= 3 ? { bookings: x.n, medianHours: hours(x.median), p90Hours: hours(x.p90) } : { bookings: x.n, medianHours: null, p90Hours: null, notEnoughData: true };
        };
        return {
          approval: await stat(`d.first_decision_at - f.routed_at`, `f.decision_maker <> 'NONE' AND (d.first_decision_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2 AND f.routed_at IS NOT NULL`),
          confirmation: await stat(`f.confirmed_at - f.submitted_at`, `f.confirmed_day BETWEEN $1 AND $2`),
          confirmationNoSpecificPerson: await stat(`f.confirmed_at - f.submitted_at`, `f.confirmed_day BETWEEN $1 AND $2 AND f.decision_maker = 'NONE'`),
          confirmationAfterLeaderApproval: await stat(`f.confirmed_at - d.approved_at`, `f.confirmed_day BETWEEN $1 AND $2 AND f.decision_maker <> 'NONE' AND d.approved_at IS NOT NULL`),
        };
      }
      case 'guests-outcomes': {
        const g = (await q(`SELECT count(*)::int AS meetings, coalesce(sum(f.guests_present), 0)::int AS guests_present,
                                   (SELECT count(DISTINCT bg.guest_id) FROM booking.booking_guests bg JOIN reporting.booking_facts f2 ON f2.id = bg.booking_id
                                     WHERE f2.status = 'COMPLETED' AND f2.meeting_day BETWEEN $1 AND $2${w.replace(/f\./g, 'f2.')})::int AS distinct_guests
                              FROM reporting.booking_facts f WHERE f.status = 'COMPLETED' AND f.meeting_day BETWEEN $1 AND $2${w}`))[0];
        const outcomes = await q(`SELECT o.code, o.label, o.display_order,
                                         (SELECT count(*) FROM reporting.booking_facts f WHERE f.outcome_code = o.code AND f.status = 'COMPLETED' AND f.meeting_day BETWEEN $1 AND $2${w})::int AS meetings,
                                         (SELECT count(*) FROM reporting.booking_facts f WHERE f.outcome_code = o.code AND f.follow_up_required AND f.status = 'COMPLETED' AND f.meeting_day BETWEEN $1 AND $2${w})::int AS follow_ups
                                    FROM master.reference_options o WHERE o.list_key = 'MEETING_OUTCOME' ORDER BY o.display_order`);
        const owners = await q(`SELECT o.code, o.label, (SELECT count(*) FROM reporting.booking_facts f WHERE f.follow_up_owner_code = o.code AND f.status = 'COMPLETED' AND f.meeting_day BETWEEN $1 AND $2${w})::int AS follow_ups
                                  FROM master.reference_options o WHERE o.list_key = 'FOLLOW_UP_OWNER' ORDER BY o.display_order`);
        return { meetings: g.meetings, guestsPresent: g.guests_present, distinctGuests: g.distinct_guests,
          outcomes: outcomes.map((x) => ({ code: x.code, label: x.label, meetings: x.meetings, followUpRequired: x.follow_ups })),
          followUpOwners: owners.map((x) => ({ code: x.code, label: x.label, followUps: x.follow_ups })) };
      }
      default:
        throw new ApiError('NOT_FOUND');
    }
  }
}
