import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { istInstant, istToday } from '../availability/business-time';
import { CLOCK, Clock } from '../availability/clock';
import { PG_POOL } from '../database/database.module';
import { ReportsService } from './reports.service';

/**
 * The approved V0.5 Admin dashboard (PRD §28), unchanged except today's Actual and Reserved utilisation, which use
 * exactly the Reports definitions (M8). The capacity card and today's cabins come from the existing Admin calendar.
 */
@Injectable()
export class DashboardService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, @Inject(CLOCK) private readonly clock: Clock, private readonly reports: ReportsService) {}

  async get() {
    const now = this.clock.now();
    const today = istToday(now);
    const c = (await this.pool.query(
      `SELECT count(*) FILTER (WHERE status = 'UNDER_REVIEW')::int AS under_review,
              count(*) FILTER (WHERE status IN ('AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED'))::int AS awaiting_leadership,
              count(*) FILTER (WHERE status = 'AWAITING_CONFIRMATION')::int AS awaiting_confirmation,
              count(*) FILTER (WHERE booking_date = $1 AND status IN ('CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'NO_SHOW'))::int AS todays_meetings,
              count(*) FILTER (WHERE booking_date = $1 AND status = 'CHECKED_IN')::int AS checked_in,
              count(*) FILTER (WHERE booking_date = $1 AND status = 'COMPLETED')::int AS completed_today,
              (SELECT count(*) FROM partner.growth_partners WHERE status = 'PENDING_ACTIVATION')::int AS pending_activation
         FROM booking.bookings`, [today])).rows[0];
    const line = `c.name || ' · ' || to_char(s.start_time, 'FMHH12:MI AM') || '–' || to_char(s.end_time, 'FMHH12:MI AM') || ' · ' || to_char(b.booking_date, 'Dy DD Mon')`;
    const review = (await this.pool.query(
      `SELECT b.id, b.reference_id, p.full_name, ${line} AS line FROM booking.bookings b JOIN partner.growth_partners p ON p.id = b.growth_partner_id
         JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id
        WHERE b.status = 'UNDER_REVIEW' ORDER BY b.booking_date, s.start_time LIMIT 4`)).rows;
    const confirm = (await this.pool.query(
      `SELECT b.id, b.reference_id, p.full_name, b.requested_decision_maker::text AS dm, ${line} AS line FROM booking.bookings b JOIN partner.growth_partners p ON p.id = b.growth_partner_id
         JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id
        WHERE b.status = 'AWAITING_CONFIRMATION' ORDER BY b.booking_date, s.start_time`)).rows;
    const activate = (await this.pool.query(
      `SELECT p.id, p.full_name, coalesce(p.category_other, k.label) AS category, (SELECT count(*) FROM partner.kyc_documents d WHERE d.growth_partner_id = p.id AND d.document_type IN ('AADHAAR', 'PAN', 'DRIVING_LICENCE', 'VOTER_ID'))::int AS kyc
         FROM partner.growth_partners p LEFT JOIN master.categories k ON k.id = p.category_id WHERE p.status = 'PENDING_ACTIVATION' ORDER BY p.registered_at`)).rows;
    const due = (await this.pool.query(
      `SELECT b.id, b.reference_id, p.full_name, c.name AS cabin, to_char(s.start_time, 'HH24:MI') AS start, to_char(s.end_time, 'HH24:MI') AS "end"
         FROM booking.bookings b JOIN partner.growth_partners p ON p.id = b.growth_partner_id JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id
        WHERE b.status = 'CONFIRMED' AND b.booking_date = $1 ORDER BY s.start_time`, [today])).rows
      .filter((x) => istInstant(today, x.start).getTime() - now.getTime() <= 30 * 60_000 && istInstant(today, x.end).getTime() > now.getTime());
    const LEADER: Record<string, string> = { MD: 'MD', CEO: 'CEO', BDM: 'BDM' };
    const util = (await this.reports.run('utilisation', { from: today, to: today })) as unknown as { total: { actualPct: number | null; reservedPct: number | null; available: number }; definition: string };
    return {
      date: today, now: now.toISOString(),
      counts: { underReview: c.under_review, awaitingLeadership: c.awaiting_leadership, awaitingConfirmation: c.awaiting_confirmation,
        pendingActivation: c.pending_activation, todaysMeetings: c.todays_meetings, checkedIn: c.checked_in, completedToday: c.completed_today },
      utilisationToday: { actualPct: util.total.actualPct, reservedPct: util.total.reservedPct, available: util.total.available, definition: util.definition },
      needsAttention: [
        ...review.map((x) => ({ kind: 'REVIEW', title: `Review ${x.full_name}`, line: x.line, bookingId: x.id, referenceId: x.reference_id })),
        ...confirm.map((x) => ({ kind: 'CONFIRM', title: `Confirm ${x.full_name}`, line: `${LEADER[x.dm] ? `${LEADER[x.dm]} approved` : 'Ready to confirm'} · ${x.line}`, bookingId: x.id, referenceId: x.reference_id })),
        ...activate.map((x) => ({ kind: 'ACTIVATE', title: `Activate ${x.full_name}`, line: `${x.category ?? 'Growth Partner'} · ${x.kyc} KYC documents`, partnerId: x.id })),
        ...due.map((x) => ({ kind: 'CHECK_IN', title: `Check-in due · ${x.full_name}`, line: `${x.cabin} · ${x.start}–${x.end}`, bookingId: x.id, referenceId: x.reference_id })),
      ],
    };
  }
}
