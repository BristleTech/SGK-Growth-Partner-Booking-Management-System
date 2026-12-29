import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { AvailabilityService } from '../availability/availability.service';
import { istInstant } from '../availability/business-time';
import { CLOCK, Clock } from '../availability/clock';
import { OCCUPIED_CELLS, OccupiedCellsSource, cellKey } from '../availability/occupied-cells';
import { UUID_RE } from '../common/crypto';
import { maskMobile, normaliseIndianMobile } from '../common/mobile';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { ensureActivePartner } from '../partners/active-partner';
import { lockBookingRow } from '../workflow/workflow-common';
import { bookingView } from '../workflow/booking-view';
import { cancelWithCascade } from '../workflow/workflow-common';
import { CELL_LOCK_SQL, DECISION_MAKERS, PARTNER_CANCELLABLE, cellTakenInTx, loadBookingRules, partnerDayLockKey, partnerDayTakenInTx } from './booking-rules';

const EMAIL_RE = /^\S+@\S+\.\S+$/;

interface GuestInput { name: string; mobile: string; email: string | null }

/** Booking submission, partner lists and partner withdraw/cancel (PRD §10–§13, §21; Schema V1.2 §21.1, §25). */
@Injectable()
export class BookingsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(OCCUPIED_CELLS) private readonly occupied: OccupiedCellsSource,
    private readonly availability: AvailabilityService,
    private readonly audit: AuditService,
  ) {}

  private async options(listKey: string, q: Pool | PoolClient = this.pool) {
    const { rows } = await q.query(
      `SELECT code, label, requires_text, requires_presentation_screen FROM master.reference_options WHERE list_key = $1 AND is_active`, [listKey]);
    return new Map(rows.map((r) => [r.code as string, r]));
  }

  /** Field checks that need no database lock (P5-1, P5-2, P5-4, C25, C27, C47). */
  /** `q`: pass the caller's transaction client when called inside a transaction (Phase 12, D-05: no second pool connection). */
  async validate(body: Record<string, unknown>, partnerMobile: string, q: Pool | PoolClient = this.pool) {
    const errors: Record<string, string> = {};
    const purposes = await this.options('MEETING_PURPOSE', q);
    const specials = await this.options('SPECIAL_REQUIREMENT', q);

    const rawGuests = Array.isArray(body.guests) ? body.guests : [];
    const guests: GuestInput[] = [];
    if (rawGuests.length === 0) errors.guests = 'Add at least one guest. Every booking needs a guest.';
    const seen = new Set<string>();
    rawGuests.forEach((g: Record<string, unknown>, i: number) => {
      const name = typeof g?.name === 'string' ? g.name.trim() : '';
      const mobile = normaliseIndianMobile(g?.mobile);
      const email = typeof g?.email === 'string' && g.email.trim() ? g.email.trim() : null;
      if (name.length < 2 || name.length > 120) errors[`guests.${i}.name`] = 'Enter the guest’s name';
      if (!mobile) errors[`guests.${i}.mobile`] = 'Enter a valid 10-digit Indian mobile number';
      else if (mobile === partnerMobile) errors[`guests.${i}.mobile`] = 'A guest cannot use your own mobile number'; // P5-4
      else if (seen.has(mobile)) errors[`guests.${i}.mobile`] = 'This guest is already added';
      if (email && (!EMAIL_RE.test(email) || email.length > 254)) errors[`guests.${i}.email`] = 'Enter a valid email address';
      if (mobile) seen.add(mobile);
      guests.push({ name, mobile: mobile ?? '', email });
    });

    const purposeCode = typeof body.purposeCode === 'string' ? body.purposeCode : '';
    const purpose = purposes.get(purposeCode);
    const purposeOther = typeof body.purposeOtherText === 'string' ? body.purposeOtherText.trim() : '';
    if (!purpose) errors.purposeCode = 'Choose the purpose of your meeting';
    else if (purpose.requires_text && (purposeOther.length < 2 || purposeOther.length > 120)) errors.purposeOtherText = 'Describe the purpose in a few words';

    const agenda = typeof body.agenda === 'string' ? body.agenda.trim() : '';
    if (agenda.length < 50) errors.agenda = 'Write at least 50 characters';
    else if (agenda.length > 1000) errors.agenda = 'Use at most 1,000 characters';

    const dm = body.requestedDecisionMaker as string;
    if (!DECISION_MAKERS.includes(dm as never)) errors.requestedDecisionMaker = 'Choose who you would like to meet';

    const reqs = Array.isArray(body.specialRequirements) ? body.specialRequirements.map(String) : [];
    if (new Set(reqs).size !== reqs.length || reqs.some((r) => !specials.has(r))) errors.specialRequirements = 'Choose from the listed requirements';
    const note = typeof body.specialInstructions === 'string' ? body.specialInstructions.trim() : '';
    if (note.length > 500) errors.specialInstructions = 'Use at most 500 characters';

    if (Object.keys(errors).length) throw new ApiError('VALIDATION_FAILED', { fields: errors });
    return { guests, purposeCode, purposeOther: purpose?.requires_text ? purposeOther : null, agenda, dm, reqs, note: note || null, specials };
  }

  /**
   * Submission. Without `staff` the partner books for themself (Phase 5). With `staff` it is an Admin manual booking
   * for an ACTIVE partner (P7-1, P7-3 = A): the same rules, the hold owned by that staff member, no overrides,
   * starting Under review.
   */
  async submit(partnerId: string, body: Record<string, unknown>, meta: RequestMeta, staff?: StaffContext) {
    await ensureActivePartner(this.pool, partnerId);
    const partner = (await this.pool.query('SELECT mobile_e164 FROM partner.growth_partners WHERE id = $1', [partnerId])).rows[0];
    const v = await this.validate(body, partner.mobile_e164);
    if (typeof body.holdId !== 'string' || !UUID_RE.test(body.holdId)) throw new ApiError('REVIEW_HOLD_EXPIRED');
    const now = this.clock.now();
    // Every availability rule again at submission (TS §14), using the Phase 4 engine, before taking a connection.
    const pre = (await this.pool.query(
      `SELECT r.booking_date::text AS date, c.code AS cabin, s.code AS slot FROM booking.booking_resources r
         JOIN master.cabins c ON c.id = r.cabin_id JOIN master.slots s ON s.id = r.slot_id WHERE r.id = $1`, [body.holdId])).rows[0];
    if (pre) {
      if (await this.occupied.partnerDayTaken(partnerId, pre.date)) throw new ApiError('ONE_BOOKING_PER_DAY');
      const grid = await this.availability.dayGrid(pre.date, partnerId, staff ? { ignoreResourceId: body.holdId } : {});
      const cell = grid.grid.find((g) => g.cabin.code === pre.cabin)?.slots.find((x) => x.code === pre.slot);
      if (cell && cell.state === 'UNAVAILABLE') {
        const own = (await this.pool.query('SELECT active, hold_expires_at, hold_owner_gp_id, hold_owner_staff_id FROM booking.booking_resources WHERE id = $1', [body.holdId])).rows[0];
        const mine = staff ? own.hold_owner_staff_id === staff.staffId : own.hold_owner_gp_id === partnerId;
        if (mine && (!own.active || own.hold_expires_at <= now)) throw new ApiError('REVIEW_HOLD_EXPIRED');
        if (!mine) throw new ApiError('HOLD_NOT_OWNED');
        throw new ApiError('SLOT_NO_LONGER_AVAILABLE');
      }
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const hold = (await client.query(
        `SELECT r.id, r.hold_owner_gp_id, r.hold_owner_staff_id, r.active, r.hold_expires_at, r.booking_date::text AS date, r.cabin_id, r.slot_id,
                c.code AS cabin, c.capacity_total, c.has_presentation_screen, s.code AS slot, to_char(s.start_time, 'HH24:MI') AS start
           FROM booking.booking_resources r JOIN master.cabins c ON c.id = r.cabin_id JOIN master.slots s ON s.id = r.slot_id
          WHERE r.id = $1 AND r.resource_type = 'REVIEW_HOLD' FOR UPDATE OF r`,
        [body.holdId],
      )).rows[0];
      if (!hold) throw new ApiError('REVIEW_HOLD_EXPIRED');
      if (staff ? hold.hold_owner_staff_id !== staff.staffId : hold.hold_owner_gp_id !== partnerId) throw new ApiError('HOLD_NOT_OWNED');
      if (!hold.active || hold.hold_expires_at <= now) throw new ApiError('REVIEW_HOLD_EXPIRED');

      await client.query(CELL_LOCK_SQL, [cellKey(hold.date, hold.cabin, hold.slot)]);
      await client.query(CELL_LOCK_SQL, [partnerDayLockKey(partnerId, hold.date)]);
      // Re-checked under the lock, on this connection.
      if (await partnerDayTakenInTx(client, partnerId, hold.date)) throw new ApiError('ONE_BOOKING_PER_DAY');
      if (await cellTakenInTx(client, hold.date, hold.cabin_id, hold.slot_id, now, partnerId, hold.id)) throw new ApiError('SLOT_NO_LONGER_AVAILABLE');

      // Head-count: Growth Partner (1) + guests ≤ cabin capacity; MD/CEO/BDM never counted (C25, C28, C30).
      if (1 + v.guests.length > hold.capacity_total) {
        throw new ApiError('CABIN_CAPACITY_EXCEEDED', { maxGuests: hold.capacity_total - 1 });
      }
      if (!hold.has_presentation_screen && v.reqs.some((r) => v.specials.get(r)?.requires_presentation_screen)) {
        throw new ApiError('SPECIAL_REQUIREMENT_NOT_AVAILABLE_IN_CABIN');
      }

      const n = String((await client.query(`SELECT nextval('booking.booking_number_seq') AS n`)).rows[0].n);
      const year = Number(hold.date.slice(0, 4));
      const reference = `SGK-GP-${year}-${n.padStart(6, '0')}`;
      const leadership = v.dm === 'NONE' ? 'NOT_REQUIRED' : 'PENDING';
      const b = (await client.query<{ id: string }>(
        `INSERT INTO booking.bookings (booking_number, reference_id, reference_year, growth_partner_id, booking_date, cabin_id, slot_id,
           purpose_code, purpose_other_text, agenda, requested_decision_maker, special_instructions, status, leadership_decision,
           guest_count, created_by_type, created_by_id, submitted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'UNDER_REVIEW', $13, $14, $16, $17, $15) RETURNING id`,
        [n, reference, year, partnerId, hold.date, hold.cabin_id, hold.slot_id, v.purposeCode, v.purposeOther, v.agenda, v.dm, v.note,
         leadership, v.guests.length, now, staff ? 'ADMIN' : 'GROWTH_PARTNER', staff ? staff.staffId : partnerId],
      )).rows[0];
      await client.query(
        `INSERT INTO booking.booking_references (reference_id, booking_id, booking_number, reference_year) VALUES ($1, $2, $3, $4)`,
        [reference, b.id, n, year],
      );
      await this.linkGuests(client, b.id, v.guests, now);
      for (const r of v.reqs) await client.query('INSERT INTO booking.booking_special_requirements (booking_id, requirement_code) VALUES ($1, $2)', [b.id, r]);
      await client.query(
        `INSERT INTO booking.booking_decisions (booking_id, requested_role, decision, decision_at) VALUES ($1, $2, $3, $4)`,
        [b.id, v.dm, leadership, now],
      );
      // The hold becomes the booking's reservation of the cell — same row, so the cell is never free in between.
      await client.query(
        `UPDATE booking.booking_resources SET resource_type = 'PRIMARY', booking_id = $2, hold_expires_at = NULL WHERE id = $1`,
        [hold.id, b.id],
      );
      await this.audit.record({
        category: 'BUSINESS', ...(staff ? { actorType: 'STAFF' as const, actorId: staff.staffId, actorRole: staff.role } : { actorType: 'GROWTH_PARTNER' as const, actorId: partnerId }),
        action: staff ? 'BOOKING_CREATED_MANUAL' : 'BOOKING_SUBMITTED', entityType: 'booking', entityId: b.id,
        after: { referenceId: reference, date: hold.date, cabinCode: hold.cabin, slotCode: hold.slot, status: 'UNDER_REVIEW', leadershipDecision: leadership, guestCount: v.guests.length },
        metadata: staff ? { forPartnerId: partnerId } : undefined,
        ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId,
      }, client);
      await client.query('COMMIT');
      return this.detail(partnerId, reference);
    } catch (e) {
      await client.query('ROLLBACK');
      if ((e as { code?: string }).code === '23505') throw new ApiError('SLOT_NO_LONGER_AVAILABLE');
      throw e;
    } finally {
      client.release();
    }
  }

  /** Reusable Guest records matched by +91 mobile (C14). A different name never overwrites the record (P5-5). */
  async linkGuests(client: PoolClient, bookingId: string, guests: GuestInput[], now: Date): Promise<void> {
    for (const [i, g] of guests.entries()) {
      await client.query(
        `INSERT INTO guest.guests (mobile_e164, full_name, email, first_seen_at, last_seen_at) VALUES ($1, $2, $3, $4, $4)
         ON CONFLICT (mobile_e164) DO NOTHING`,
        [g.mobile, g.name, g.email, now],
      );
      const rec = (await client.query('SELECT id, full_name, deleted_at FROM guest.guests WHERE mobile_e164 = $1 FOR UPDATE', [g.mobile])).rows[0];
      // A guest in the recycle bin who comes on a new booking is a guest again (0073).
      if (rec.deleted_at) {
        await client.query('UPDATE guest.guests SET deleted_at = NULL, deleted_by = NULL WHERE id = $1', [rec.id]);
        await this.audit.record({
          category: 'BUSINESS', actorType: 'SYSTEM_JOB', action: 'GUEST_RESTORED', entityType: 'guest', entityId: rec.id, metadata: { reason: 'NEW_BOOKING', bookingId },
        }, client);
      }
      const differs = rec.full_name.trim().toLowerCase() !== g.name.toLowerCase();
      await client.query(
        `UPDATE guest.guests SET last_seen_at = $2,
                name_history = CASE WHEN $3 THEN name_history || jsonb_build_array(jsonb_build_object('name', $4::text, 'bookingId', $5::text, 'at', $6::text)) ELSE name_history END
          WHERE id = $1`,
        [rec.id, now, differs, g.name, bookingId, now.toISOString()],
      );
      await client.query(
        `INSERT INTO booking.booking_guests (booking_id, guest_id, position, name_as_entered, email_as_entered, name_differs) VALUES ($1, $2, $3, $4, $5, $6)`,
        [bookingId, rec.id, i + 1, g.name, g.email, differs],
      );
    }
  }

  private slotStartsAt(date: string, start: string): Date {
    return istInstant(date, start);
  }

  async list(partnerId: string) {
    const { rows } = await this.pool.query(
      `SELECT b.reference_id, b.status, b.booking_date::text AS date, c.code AS cabin_code, c.name AS cabin_name, s.code AS slot_code,
              to_char(s.start_time, 'HH24:MI') AS start, to_char(s.end_time, 'HH24:MI') AS "end", b.requested_decision_maker, b.guest_count,
              b.submitted_at, (SELECT name_as_entered FROM booking.booking_guests g WHERE g.booking_id = b.id ORDER BY position LIMIT 1) AS first_guest,
              o.label AS purpose_label, b.created_by_type
         FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id
         LEFT JOIN master.reference_options o ON o.list_key = 'MEETING_PURPOSE' AND o.code = b.purpose_code
        WHERE b.growth_partner_id = $1 ORDER BY b.booking_date, s.start_time`,
      [partnerId],
    );
    const now = this.clock.now();
    return {
      items: rows.map((r) => ({
        referenceId: r.reference_id, status: r.status, date: r.date, cabin: { code: r.cabin_code, name: r.cabin_name },
        slot: { code: r.slot_code, start: r.start, end: r.end }, decisionMaker: r.requested_decision_maker, guestCount: r.guest_count,
        firstGuestName: r.first_guest, purposeLabel: r.purpose_label, submittedAt: r.submitted_at.toISOString(),
        upcoming: this.slotStartsAt(r.date, r.start) > now,
        createdBySgk: r.created_by_type === 'ADMIN',
      })),
    };
  }

  private async load(partnerId: string, reference: string) {
    const { rows } = await this.pool.query(
      `SELECT b.*, b.booking_date::text AS date_text FROM booking.booking_references r JOIN booking.bookings b ON b.id = r.booking_id
        WHERE r.reference_id = $1 AND b.growth_partner_id = $2`,
      [reference, partnerId],
    );
    if (!rows[0]) throw new ApiError('NOT_FOUND');
    return rows[0];
  }

  async detail(partnerId: string, reference: string) {
    const b = await this.load(partnerId, reference);
    const cabin = (await this.pool.query('SELECT code, name, descriptor, capacity_total, has_presentation_screen, facilities FROM master.cabins WHERE id = $1', [b.cabin_id])).rows[0];
    const slot = (await this.pool.query(`SELECT code, to_char(start_time, 'HH24:MI') AS start, to_char(end_time, 'HH24:MI') AS "end" FROM master.slots WHERE id = $1`, [b.slot_id])).rows[0];
    const guests = (await this.pool.query(
      `SELECT g.name_as_entered, g.email_as_entered, x.mobile_e164 FROM booking.booking_guests g JOIN guest.guests x ON x.id = g.guest_id
        WHERE g.booking_id = $1 ORDER BY g.position`, [b.id])).rows;
    const reqs = (await this.pool.query(
      `SELECT o.code, o.label FROM booking.booking_special_requirements r JOIN master.reference_options o ON o.list_key = 'SPECIAL_REQUIREMENT' AND o.code = r.requirement_code
        WHERE r.booking_id = $1 ORDER BY o.display_order`, [b.id])).rows;
    const purpose = (await this.options('MEETING_PURPOSE')).get(b.purpose_code);
    const date: string = b.date_text;
    const started = this.slotStartsAt(date, slot.start) <= this.clock.now();
    const workflow = await bookingView(this.pool, b.id, 'PARTNER');
    return {
      referenceId: b.reference_id,
      status: b.status,
      leadershipDecision: b.leadership_decision,
      date,
      slot,
      cabin: { code: cabin.code, name: cabin.name, descriptor: cabin.descriptor, capacityTotal: cabin.capacity_total, hasPresentationScreen: cabin.has_presentation_screen, facilities: cabin.facilities },
      guests: guests.map((g) => ({ name: g.name_as_entered, email: g.email_as_entered, mobileMasked: maskMobile(g.mobile_e164) })),
      purpose: { code: b.purpose_code, label: purpose?.label ?? b.purpose_code, otherText: b.purpose_other_text },
      agenda: b.agenda,
      decisionMaker: b.requested_decision_maker,
      specialRequirements: reqs,
      specialInstructions: b.special_instructions,
      submittedAt: b.submitted_at.toISOString(),
      cancelledAt: b.cancelled_at ? b.cancelled_at.toISOString() : null,
      expiredAt: b.expired_at ? b.expired_at.toISOString() : null,
      canCancel: (PARTNER_CANCELLABLE as readonly string[]).includes(b.status) && !started,
      // Phase 6: the open suggested slot (with expiry and the leader's note) and any rejection reason.
      suggestedSlot: workflow.suggestedSlot,
      rejectionReason: workflow.rejectionReason,
      rejectedBy: workflow.rejectedBy,
      declinedAt: workflow.declinedAt,
      // Phase 7: reschedule links, who created / cancelled it, and whether it can be rescheduled now.
      rescheduleOf: workflow.rescheduleOf,
      rescheduledTo: workflow.rescheduledTo,
      pendingReschedule: workflow.pendingReschedule,
      createdBySgk: workflow.createdBySgk,
      cancelledBySgk: workflow.cancelledBySgk,
      cancellationReason: workflow.cancelledBySgk ? workflow.cancellationReason : null,
      canReschedule: b.status === 'CONFIRMED' && !started && !workflow.pendingReschedule,
      hasQrPass: workflow.hasQrPass,
    };
  }

  /** Partner withdraw (pending) / cancel (confirmed) until the slot starts (P5-8 = A, PRD §21). */
  async cancel(partnerId: string, reference: string, meta: RequestMeta) {
    const b = await this.load(partnerId, reference);
    const rules = await loadBookingRules((sql) => this.pool.query(sql));
    const slot = (await this.pool.query(`SELECT to_char(start_time, 'HH24:MI') AS start FROM master.slots WHERE id = $1`, [b.slot_id])).rows[0];
    const date: string = b.date_text;
    if (!(PARTNER_CANCELLABLE as readonly string[]).includes(b.status)) throw new ApiError('INVALID_STATE_TRANSITION');
    if (this.slotStartsAt(date, slot.start).getTime() - rules.cancellationCutoffMinutes * 60_000 <= this.clock.now().getTime()) {
      throw new ApiError('CANCELLATION_NOT_ALLOWED');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const locked = (await lockBookingRow(client, b.id))!; // D-07: original before reschedule, one lock order
      if (locked.status !== b.status) throw new ApiError('INVALID_STATE_TRANSITION');
      // P7-13 = A: a pending reschedule of this booking is cancelled with it; T19 for a reschedule booking.
      await cancelWithCascade(client, locked, { type: 'GROWTH_PARTNER', id: partnerId }, this.clock.now(), { code: null, note: null }, this.audit,
        { ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId });
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return { status: 'CANCELLED' };
  }
}
