import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { istInstant, istToday, isValidDate } from '../availability/business-time';
import { CLOCK, Clock } from '../availability/clock';
import { UUID_RE } from '../common/crypto';
import { shownMobile } from '../common/mobile';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { revokeActivePass } from '../qr/qr-lifecycle';
import { parsePayload } from '../qr/qr-tokens';
import { lockBooking } from '../workflow/workflow-common';

export const RECEPTION_STATUSES = ['CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'NO_SHOW'];
const LEADER_TITLE: Record<string, string> = { MD: 'Managing Director', CEO: 'Chief Executive Officer', BDM: 'Business Development Manager', NONE: 'No specific person' };

/** "+91 98765 ••345" — Reception lists never show a full mobile (R8). */
export const maskMobile = (m: string | null) => (m?.startsWith('+') ? `${m.slice(0, 3)} ${m.slice(3, 8)} ••${m.slice(-3)}` : null);

/** Masks a submitted search for the security audit record (R20): references / GP IDs kept, digits to the last 3, words to initial + length. */
export function maskQuery(q: string): string {
  return q.trim().split(/\s+/).map((t) => {
    if (/^SGK-GP-\d{4}-\d+$/i.test(t) || /^SGP-GP-\d+$/i.test(t)) return t.toUpperCase();
    const digits = t.replace(/\D/g, '');
    if (digits.length >= 4) return `${'•'.repeat(Math.max(0, digits.length - 3))}${digits.slice(-3)}`;
    return `${t.charAt(0)}…(${t.length})`;
  }).join(' ');
}

/**
 * Phase 10 — Reception (TS §26–28, §31; Schema V1.2 T14–T16; R1–R24). Every transition: one transaction that locks the
 * booking, checks its status, writes the record, changes the status, revokes the QR pass where needed and records the
 * audit event (which queues notifications through the Phase 9 outbox).
 */
@Injectable()
export class ReceptionService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {}

  private async grace(): Promise<number> {
    return Number((await this.pool.query(`SELECT value FROM platform.system_settings WHERE key = 'late_arrival_grace_minutes'`)).rows[0]?.value ?? 15);
  }

  private base = `SELECT b.id, b.reference_id, b.status, b.booking_date::text AS date, b.guest_count, b.requested_decision_maker AS dm, b.checked_in_at,
           c.code AS cabin_code, c.name AS cabin_name, c.capacity_total, s.code AS slot_code, to_char(s.start_time, 'HH24:MI') AS start, to_char(s.end_time, 'HH24:MI') AS "end",
           p.full_name AS partner_name, p.gp_id
      FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id
      JOIN partner.growth_partners p ON p.id = b.growth_partner_id`;

  private async guests(ids: string[]) {
    if (!ids.length) return new Map<string, Array<{ name: string; mobile: string }>>();
    const { rows } = await this.pool.query(
      `SELECT bg.booking_id, bg.name_as_entered AS name, g.mobile_e164 AS mobile FROM booking.booking_guests bg JOIN guest.guests g ON g.id = bg.guest_id
        WHERE bg.booking_id = ANY($1::uuid[]) ORDER BY bg.position`, [ids]);
    const m = new Map<string, Array<{ name: string; mobile: string }>>();
    for (const r of rows) m.set(r.booking_id, [...(m.get(r.booking_id) ?? []), { name: r.name, mobile: r.mobile }]);
    return m;
  }

  /** Lane, badge and allowed actions are worked out on the server from IST time (approved board, R21). */
  private card(b: Record<string, any>, now: Date, grace: number, alertSent: boolean, today: string) {
    const start = istInstant(b.date, b.start).getTime();
    const end = istInstant(b.date, b.end).getTime();
    const t = now.getTime();
    let lane = 'DONE';
    let badge = b.status;
    let detail: string | null = null;
    let actions: string[] = ['OPEN'];
    if (b.status === 'CONFIRMED') {
      lane = 'EXPECTED';
      if (b.date > today) badge = 'EXPECTED';
      else if (t >= end) { badge = 'SLOT_ENDED'; actions = ['NO_SHOW', 'OPEN']; }
      else if (t >= start + grace * 60_000) { badge = 'LATE'; detail = `${Math.floor((t - start) / 60_000)} min late`; actions = ['CHECK_IN', 'NO_SHOW', 'OPEN']; }
      else { badge = b.date === today && t >= start - 30 * 60_000 ? 'ARRIVING' : 'EXPECTED'; actions = b.date === today ? ['CHECK_IN', 'OPEN'] : ['OPEN']; }
    } else if (b.status === 'CHECKED_IN') {
      lane = 'IN_MEETING';
      const left = Math.ceil((end - t) / 60_000);
      badge = left <= 0 ? 'OVERRUN' : left <= 10 ? 'ALERT_10' : 'IN_MEETING';
      detail = left <= 0 ? `Overrun ${-left} min` : `${left} min left`;
      actions = ['COMPLETE', 'OPEN'];
    }
    return { lane, badge, detail, actions, partnerNotified: badge === 'ALERT_10' && alertSent };
  }

  // ------------------------------------------------------------------ board (GET /reception/today)
  async today(date: unknown) {
    const now = this.clock.now();
    const today = istToday(now);
    const d = isValidDate(date) ? date : today;
    const grace = await this.grace();
    const { rows } = await this.pool.query(`${this.base} WHERE b.booking_date = $1 AND b.status = ANY($2::booking.booking_status[]) ORDER BY s.start_time, c.display_order`,
      [d, RECEPTION_STATUSES]);
    const g = await this.guests(rows.map((r) => r.id));
    const alerts = new Set((await this.pool.query(
      `SELECT booking_id FROM platform.notifications WHERE booking_id = ANY($1::uuid[]) AND event_type = 'SLOT_ENDING_10_MIN' AND channel = 'IN_APP' AND status = 'SENT'`,
      [rows.map((r) => r.id)])).rows.map((r) => r.booking_id));
    // R15: outcome and follow-up appear only in TODAY's Done lane.
    const outcomes = d === today ? new Map((await this.pool.query(
      `SELECT mo.booking_id, o.label AS outcome, mo.follow_up_required, mo.follow_up_date::text AS fu_date, f.label AS owner
         FROM booking.meeting_outcomes mo JOIN master.reference_options o ON o.list_key = 'MEETING_OUTCOME' AND o.code = mo.outcome_code
         LEFT JOIN master.reference_options f ON f.list_key = 'FOLLOW_UP_OWNER' AND f.code = mo.follow_up_owner_code
        WHERE mo.booking_id = ANY($1::uuid[])`, [rows.map((r) => r.id)])).rows.map((r) => [r.booking_id, r])) : new Map();
    return {
      date: d, now: now.toISOString(), graceMinutes: grace,
      items: rows.map((b) => {
        const guests = g.get(b.id) ?? [];
        const o = outcomes.get(b.id);
        return {
          id: b.id, referenceId: b.reference_id, status: b.status, partnerName: b.partner_name, firstGuestName: guests[0]?.name ?? null, guestCount: b.guest_count,
          cabin: { code: b.cabin_code, name: b.cabin_name }, slot: { code: b.slot_code, start: b.start, end: b.end },
          ...this.card(b, now, grace, alerts.has(b.id), today),
          outcome: o ? { label: o.outcome, followUp: o.follow_up_required ? { date: o.fu_date, owner: o.owner } : null } : undefined,
        };
      }),
    };
  }

  // ------------------------------------------------------------------ search (R4, R20)
  async search(q: unknown, staff: StaffContext, meta: RequestMeta) {
    const term = typeof q === 'string' ? q.trim() : '';
    if (term.length < 2 || term.length > 80) throw new ApiError('VALIDATION_FAILED', { fields: { q: 'Enter at least 2 characters' } });
    const digits = term.replace(/\D/g, '');
    const args: unknown[] = [RECEPTION_STATUSES, `%${term}%`];
    let mobile = '';
    if (digits.length >= 4) { args.push(`%${digits}`); mobile = ` OR p.mobile_e164 LIKE $3 OR EXISTS (SELECT 1 FROM booking.booking_guests bg JOIN guest.guests gg ON gg.id = bg.guest_id WHERE bg.booking_id = b.id AND gg.mobile_e164 LIKE $3)`; }
    const { rows } = await this.pool.query(
      `${this.base} WHERE b.status = ANY($1::booking.booking_status[]) AND (b.reference_id ILIKE $2 OR p.gp_id ILIKE $2 OR p.full_name ILIKE $2
         OR EXISTS (SELECT 1 FROM booking.booking_guests bg WHERE bg.booking_id = b.id AND bg.name_as_entered ILIKE $2)${mobile})
        ORDER BY b.booking_date DESC, s.start_time LIMIT 20`, args);
    const g = await this.guests(rows.map((r) => r.id));
    const today = istToday(this.clock.now());
    await this.audit.record({ category: 'SECURITY', actorType: 'STAFF', actorId: staff.staffId, actorRole: staff.role, action: 'RECEPTION_SEARCH', entityType: 'reception_search',
      metadata: { query: maskQuery(term), results: rows.length }, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId });
    return {
      items: rows.map((b) => ({
        id: b.id, referenceId: b.reference_id, status: b.status, partnerName: b.partner_name, gpId: b.gp_id, date: b.date, notToday: b.date !== today,
        cabin: { code: b.cabin_code, name: b.cabin_name }, slot: { code: b.slot_code, start: b.start, end: b.end },
        guests: (g.get(b.id) ?? []).map((x) => ({ name: x.name, mobile: maskMobile(x.mobile) })),
      })),
    };
  }

  // ------------------------------------------------------------------ booking view (R22: no agenda; no KYC; no outcome)
  async view(id: string, opts: { fullGuestMobiles?: boolean } = {}) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const b = (await this.pool.query(`${this.base} WHERE b.id = $1 AND b.status = ANY($2::booking.booking_status[])`, [id, RECEPTION_STATUSES])).rows[0];
    if (!b) throw new ApiError('NOT_FOUND');
    const extra = (await this.pool.query(
      `SELECT o.label AS purpose, b.purpose_other_text, b.special_instructions FROM booking.bookings b
         LEFT JOIN master.reference_options o ON o.list_key = 'MEETING_PURPOSE' AND o.code = b.purpose_code WHERE b.id = $1`, [id])).rows[0];
    const prepare = (await this.pool.query(
      `SELECT o.label FROM booking.booking_special_requirements r JOIN master.reference_options o ON o.list_key = 'SPECIAL_REQUIREMENT' AND o.code = r.requirement_code
        WHERE r.booking_id = $1 ORDER BY o.display_order`, [id])).rows.map((r) => r.label);
    const ci = (await this.pool.query(
      `SELECT c.checked_in_at, c.guests_present, c.verification_method, u.full_name AS by_name, r.code AS by_role FROM booking.check_ins c
         JOIN identity.staff_users u ON u.id = c.checked_in_by JOIN identity.staff_user_roles ur ON ur.staff_user_id = u.id JOIN identity.roles r ON r.id = ur.role_id
        WHERE c.booking_id = $1`, [id])).rows[0];
    const now = this.clock.now();
    const today = istToday(now);
    const grace = await this.grace();
    const alertSent = !!(await this.pool.query(`SELECT 1 FROM platform.notifications WHERE booking_id = $1 AND event_type = 'SLOT_ENDING_10_MIN' AND channel = 'IN_APP' AND status = 'SENT'`, [id])).rows[0];
    const guests = (await this.guests([id])).get(id) ?? [];
    const card = this.card(b, now, grace, alertSent, today);
    return {
      id: b.id, referenceId: b.reference_id, status: b.status, partnerName: b.partner_name, gpId: b.gp_id, date: b.date, today: b.date === today,
      cabin: { code: b.cabin_code, name: b.cabin_name, capacityTotal: b.capacity_total }, slot: { code: b.slot_code, start: b.start, end: b.end },
      decisionMaker: LEADER_TITLE[b.dm] ?? b.dm, purpose: extra.purpose_other_text ? `Other · ${extra.purpose_other_text}` : extra.purpose,
      guestCount: b.guest_count,
      guests: guests.map((x) => ({ name: x.name, mobile: opts.fullGuestMobiles ? shownMobile(x.mobile) : maskMobile(x.mobile) })),
      toPrepare: prepare, specialInstructions: extra.special_instructions,
      checkIn: ci ? { at: ci.checked_in_at.toISOString(), by: ci.by_name, byRole: ci.by_role, guestsPresent: ci.guests_present, method: ci.verification_method } : null,
      graceMinutes: grace, noShowFrom: new Date(istInstant(b.date, b.start).getTime() + grace * 60_000).toISOString(),
      arrivingEarly: b.status === 'CONFIRMED' && b.date === today && istInstant(b.date, b.start).getTime() - now.getTime() > 30 * 60_000,
      ...card,
    };
  }

  /** The check-in pop-up shows the full guest mobile (V0.5, R8) — only for a booking that can be checked in now. */
  async checkInDetails(id: string) {
    const v = await this.view(id, { fullGuestMobiles: true });
    if (!v.actions.includes('CHECK_IN')) throw new ApiError('CHECKIN_WINDOW_CLOSED');
    return v;
  }

  private who(staff: StaffContext, meta: RequestMeta) {
    return { category: 'BUSINESS' as const, actorType: 'STAFF' as const, actorId: staff.staffId, actorRole: staff.role, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
  }

  // ------------------------------------------------------------------ check-in (T14; R6–R9; method per Schema V1.2)
  async checkIn(id: string, body: Record<string, unknown>, staff: StaffContext, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const errors: Record<string, string> = {};
    const method = body.method === 'QR_SCAN' ? 'QR_SCAN' : body.method === 'MANUAL_SEARCH' ? 'MANUAL_SEARCH' : null;
    if (!method) errors.method = 'Unknown check-in method';
    if (body.photoIdVerified !== true) errors.photoIdVerified = 'Confirm the photo ID was verified';
    if (body.cabinReady !== true) errors.cabinReady = 'Confirm the cabin is free and prepared';
    const guestsPresent = Number(body.guestsPresent);
    const notes = typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;
    if (notes && notes.length > 500) errors.notes = 'Use at most 500 characters';
    const qr = method === 'QR_SCAN' ? parsePayload(this.config.qrSigningKeys, body.qrPayload) : null;
    if (Object.keys(errors).length) throw new ApiError('VALIDATION_FAILED', { fields: errors });
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const b = await lockBooking(client, id);
      if (!RECEPTION_STATUSES.includes(b.status)) throw new ApiError('NOT_FOUND');
      if (b.status === 'CHECKED_IN' || b.status === 'COMPLETED') throw new ApiError('BOOKING_ALREADY_CHECKED_IN');
      if (b.status !== 'CONFIRMED') throw new ApiError('INVALID_STATE_TRANSITION');
      const now = this.clock.now();
      if (b.date_text !== istToday(now) || now.getTime() >= istInstant(b.date_text, b.slot_end ?? (await this.slotEnd(client, b.slot_id))).getTime()) throw new ApiError('CHECKIN_WINDOW_CLOSED');
      if (!Number.isInteger(guestsPresent) || guestsPresent < 1 || guestsPresent > b.guest_count) {
        throw new ApiError('VALIDATION_FAILED', { fields: { guestsPresent: `Enter 1 to ${b.guest_count}` } });
      }
      if (method === 'QR_SCAN') {
        // QR_SCAN is recorded only when the scanned pass is presented again and is this booking's active pass.
        const ok = qr && (await client.query(`SELECT 1 FROM booking.qr_passes WHERE public_token = $1 AND signature_version = $2 AND booking_id = $3 AND active`,
          [qr.token, qr.version, id])).rows[0];
        if (!ok) throw new ApiError('QR_INVALID');
      }
      await client.query(
        `INSERT INTO booking.check_ins (booking_id, checked_in_at, checked_in_by, cabin_confirmed_id, guests_present, photo_id_verified, cabin_ready, verification_method, reception_notes)
         VALUES ($1, $2, $3, $4, $5, true, true, $6, $7)`, [id, now, staff.staffId, b.cabin_id, guestsPresent, method, notes]);
      await client.query(`UPDATE booking.bookings SET status = 'CHECKED_IN', checked_in_at = $2, version = version + 1, updated_at = now() WHERE id = $1`, [id, now]);
      await revokeActivePass(client, id, 'CHECKED_IN', { type: 'STAFF', id: staff.staffId, role: staff.role }, this.audit, now);
      await this.audit.record({ ...this.who(staff, meta), action: 'BOOKING_CHECKED_IN', entityType: 'booking', entityId: id,
        before: { status: 'CONFIRMED' }, after: { status: 'CHECKED_IN' },
        metadata: { referenceId: b.reference_id, method, guestsPresent, cabinCode: b.cabin_code, photoIdVerified: true, cabinReady: true } }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      if ((e as { constraint?: string }).constraint === 'check_ins_booking_id_key') throw new ApiError('BOOKING_ALREADY_CHECKED_IN');
      throw e;
    } finally {
      client.release();
    }
    return this.view(id);
  }

  private async slotEnd(client: import('pg').PoolClient, slotId: string): Promise<string> {
    return (await client.query(`SELECT to_char(end_time, 'HH24:MI') AS e FROM master.slots WHERE id = $1`, [slotId])).rows[0].e;
  }

  // ------------------------------------------------------------------ no-show (T15; R10–R12; manual only)
  async noShow(id: string, staff: StaffContext, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const grace = await this.grace();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const b = await lockBooking(client, id);
      if (!RECEPTION_STATUSES.includes(b.status)) throw new ApiError('NOT_FOUND');
      if (b.status !== 'CONFIRMED') throw new ApiError('INVALID_STATE_TRANSITION');
      const now = this.clock.now();
      if (now.getTime() < istInstant(b.date_text, b.slot_start).getTime() + grace * 60_000) throw new ApiError('GRACE_NOT_ELAPSED');
      await client.query(`UPDATE booking.bookings SET status = 'NO_SHOW', no_show_at = $2, no_show_by = $3, version = version + 1, updated_at = now() WHERE id = $1`, [id, now, staff.staffId]);
      await revokeActivePass(client, id, 'NO_SHOW', { type: 'STAFF', id: staff.staffId, role: staff.role }, this.audit, now);
      await this.audit.record({ ...this.who(staff, meta), action: 'BOOKING_NO_SHOW', entityType: 'booking', entityId: id,
        before: { status: 'CONFIRMED' }, after: { status: 'NO_SHOW' }, metadata: { referenceId: b.reference_id, mode: 'MANUAL', graceMinutes: grace } }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    return this.view(id);
  }

  // ------------------------------------------------------------------ completion (T16; R13–R15)
  async complete(id: string, body: Record<string, unknown>, staff: StaffContext, meta: RequestMeta) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const errors: Record<string, string> = {};
    const code = typeof body.outcomeCode === 'string' ? body.outcomeCode : '';
    const outcome = (await this.pool.query(`SELECT code, requires_text FROM master.reference_options WHERE list_key = 'MEETING_OUTCOME' AND code = $1 AND is_active`, [code])).rows[0];
    if (!outcome) errors.outcomeCode = 'Choose an outcome';
    const notes = typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;
    if (notes && notes.length > 1000) errors.notes = 'Use at most 1,000 characters';
    if (outcome?.requires_text && !notes) errors.notes = 'Add a note for "Other"';
    const fu = body.followUpRequired === true;
    let fuDate: string | null = null;
    let owner: string | null = null;
    if (fu) {
      if (!isValidDate(body.followUpDate)) errors.followUpDate = 'Set a follow-up date';
      else if ((body.followUpDate as string) < istToday(this.clock.now())) errors.followUpDate = 'Choose today or a later date';
      else fuDate = body.followUpDate as string;
      const o = (await this.pool.query(`SELECT code FROM master.reference_options WHERE list_key = 'FOLLOW_UP_OWNER' AND code = $1 AND is_active`, [body.followUpOwnerCode])).rows[0];
      if (!o) errors.followUpOwnerCode = 'Choose the follow-up owner';
      else owner = o.code;
    }
    if (Object.keys(errors).length) throw new ApiError('VALIDATION_FAILED', { fields: errors });
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const b = await lockBooking(client, id);
      if (!RECEPTION_STATUSES.includes(b.status)) throw new ApiError('NOT_FOUND');
      if (b.status !== 'CHECKED_IN') throw new ApiError('INVALID_STATE_TRANSITION');
      const now = this.clock.now();
      await client.query(`UPDATE booking.bookings SET status = 'COMPLETED', completed_at = $2, version = version + 1, updated_at = now() WHERE id = $1`, [id, now]);
      await client.query(
        `INSERT INTO booking.meeting_outcomes (booking_id, outcome_code, notes, follow_up_required, follow_up_date, follow_up_owner_code, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [id, code, notes, fu, fuDate, owner, staff.staffId, now]);
      await this.audit.record({ ...this.who(staff, meta), action: 'MEETING_COMPLETED', entityType: 'booking', entityId: id,
        before: { status: 'CHECKED_IN' }, after: { status: 'COMPLETED' },
        metadata: { referenceId: b.reference_id, outcomeCode: code, followUpRequired: fu, followUpDate: fuDate, followUpOwnerCode: owner } }, client);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      if ((e as { constraint?: string }).constraint === 'meeting_outcomes_booking_id_key') throw new ApiError('INVALID_STATE_TRANSITION');
      throw e;
    } finally {
      client.release();
    }
    return this.view(id);
  }
}
