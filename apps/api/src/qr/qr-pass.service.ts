import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { RequestMeta, StaffContext } from '../auth/auth-context';
import { CLOCK, Clock } from '../availability/clock';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';
import { issuePass } from './qr-lifecycle';
import { parsePayload, passCode, passLink } from './qr-tokens';

const OPEN_NOT_CONFIRMED = ['UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED', 'AWAITING_CONFIRMATION'];

/** Phase 8 QR pass: partner view, staff verification, backfill. */
@Injectable()
export class QrPassService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
  ) {}

  /** The owner's pass, any time the booking is CONFIRMED (founder decision 1). */
  async forPartner(partnerId: string, reference: string) {
    const b = (await this.pool.query(
      `SELECT b.id, b.reference_id, b.status, b.booking_date::text AS date, c.code AS cabin_code, c.name AS cabin_name,
              s.code AS slot_code, to_char(s.start_time, 'HH24:MI') AS start, to_char(s.end_time, 'HH24:MI') AS "end"
         FROM booking.booking_references r JOIN booking.bookings b ON b.id = r.booking_id
         JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id
        WHERE r.reference_id = $1 AND b.growth_partner_id = $2`, [reference, partnerId])).rows[0];
    if (!b) throw new ApiError('NOT_FOUND');
    const pass = b.status === 'CONFIRMED'
      ? (await this.pool.query('SELECT public_token, signature_version, valid_from, valid_until FROM booking.qr_passes WHERE booking_id = $1 AND active', [b.id])).rows[0]
      : null;
    if (!pass) throw new ApiError('QR_NOT_ISSUED', { referenceId: b.reference_id, status: b.status });
    return {
      referenceId: b.reference_id, status: b.status, date: b.date,
      cabin: { code: b.cabin_code, name: b.cabin_name }, slot: { code: b.slot_code, start: b.start, end: b.end },
      link: passLink(this.config.publicWebUrl, passCode(this.config.qrSigningKeys, pass.signature_version, pass.public_token)),
      validFrom: pass.valid_from.toISOString(), validUntil: pass.valid_until.toISOString(),
    };
  }

  /**
   * Staff verification (Admin / Reception via checkin.create). Read-only: changes nothing on the booking.
   * VALID: Confirmed + inside the meeting-day window. QR_EXPIRED: Confirmed + outside it (reference only).
   * QR_NOT_ISSUED: an old pass whose booking is open but not Confirmed (reference + status).
   * QR_INVALID: everything else, with NO booking details.
   */
  async verify(payload: unknown, staff: StaffContext, meta: RequestMeta) {
    const base = { actorType: 'STAFF' as const, actorId: staff.staffId, actorRole: staff.role, ip: meta.ip, userAgent: meta.userAgent, requestId: meta.requestId };
    const fail = async (code: 'QR_INVALID' | 'QR_EXPIRED' | 'QR_NOT_ISSUED', reason: string, passId?: string, bookingId?: string, details?: Record<string, unknown>) => {
      await this.audit.record({ ...base, category: 'SECURITY', action: 'QR_VERIFY_FAILED', entityType: bookingId ? 'booking' : 'qr_pass', entityId: bookingId,
        metadata: { result: code, reason, passId: passId ?? null } });
      throw new ApiError(code, details);
    };
    const parsed = parsePayload(this.config.qrSigningKeys, payload);
    if (!parsed) return fail('QR_INVALID', 'MALFORMED_OR_BAD_SIGNATURE');
    const pass = (await this.pool.query(
      `SELECT id, booking_id, active, revoke_reason FROM booking.qr_passes WHERE public_token = $1 AND signature_version = $2`, [parsed.token, parsed.version])).rows[0];
    if (!pass) return fail('QR_INVALID', 'UNKNOWN_TOKEN');
    const b = (await this.pool.query(
      `SELECT b.id, b.reference_id, b.status, b.booking_date::text AS date, p.full_name AS partner, c.code AS cabin_code, c.name AS cabin_name,
              s.code AS slot_code, to_char(s.start_time, 'HH24:MI') AS start, to_char(s.end_time, 'HH24:MI') AS "end",
              (b.booking_date::timestamp AT TIME ZONE 'Asia/Kolkata') AS valid_from, ((b.booking_date + s.end_time) AT TIME ZONE 'Asia/Kolkata') AS valid_until
         FROM booking.bookings b JOIN partner.growth_partners p ON p.id = b.growth_partner_id
         JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id WHERE b.id = $1`, [pass.booking_id])).rows[0];
    if (!pass.active) {
      if (OPEN_NOT_CONFIRMED.includes(b.status)) return fail('QR_NOT_ISSUED', 'BOOKING_NOT_CONFIRMED', pass.id, b.id, { referenceId: b.reference_id, status: b.status });
      return fail('QR_INVALID', `REVOKED_${pass.revoke_reason}`, pass.id, b.id);
    }
    if (b.status !== 'CONFIRMED') return fail('QR_INVALID', 'NOT_CONFIRMED', pass.id, b.id); // unreachable while the database invariant holds
    const now = this.clock.now();
    if (now < b.valid_from || now >= b.valid_until) {
      return fail('QR_EXPIRED', 'OUTSIDE_MEETING_DAY', pass.id, b.id, {
        referenceId: b.reference_id, meetingDate: b.date, validFrom: b.valid_from.toISOString(), validUntil: b.valid_until.toISOString(),
      });
    }
    const guests = (await this.pool.query('SELECT name_as_entered FROM booking.booking_guests WHERE booking_id = $1 ORDER BY position', [b.id])).rows;
    await this.audit.record({ ...base, category: 'BUSINESS', action: 'QR_VERIFIED', entityType: 'booking', entityId: b.id,
      metadata: { result: 'VALID', passId: pass.id, referenceId: b.reference_id } });
    return {
      outcome: 'VALID',
      booking: {
        referenceId: b.reference_id, partnerName: b.partner, status: b.status, date: b.date,
        slot: { code: b.slot_code, start: b.start, end: b.end }, cabin: { code: b.cabin_code, name: b.cabin_name },
        guests: guests.map((g) => g.name_as_entered),
      },
      verifiedAt: now.toISOString(),
    };
  }

  /** P6-8 backfill: a pass for every upcoming CONFIRMED booking that has none. Safe to run again. */
  async backfill(): Promise<{ issued: number; skipped: number }> {
    const now = this.clock.now();
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT b.id FROM booking.bookings b JOIN master.slots s ON s.id = b.slot_id
        WHERE b.status = 'CONFIRMED' AND ((b.booking_date + s.end_time) AT TIME ZONE 'Asia/Kolkata') > $1
          AND NOT EXISTS (SELECT 1 FROM booking.qr_passes q WHERE q.booking_id = b.id AND q.active)`, [now]);
    let issued = 0;
    let skipped = 0;
    for (const r of rows) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM booking.bookings WHERE id = $1 FOR UPDATE', [r.id]);
        const still = (await client.query(
          `SELECT 1 FROM booking.bookings b WHERE b.id = $1 AND b.status = 'CONFIRMED' AND NOT EXISTS (SELECT 1 FROM booking.qr_passes q WHERE q.booking_id = b.id AND q.active)`,
          [r.id])).rows[0];
        if (still) {
          await issuePass(client, r.id, this.config.qrActiveVersion, { type: 'SYSTEM_JOB' }, 'BACKFILL', this.audit, now);
          issued++;
        } else skipped++;
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    }
    return { issued, skipped };
  }
}
