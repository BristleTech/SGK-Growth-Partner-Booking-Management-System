import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { UUID_RE } from '../common/crypto';
import { PG_POOL } from '../database/database.module';
import { ApiError } from '../errors/api-error';

/** Admin guest directory (PRD §28, C24, P7-11 = A): search, detail, bookings and name history. Read-only. */
@Injectable()
export class GuestsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async list(q: unknown) {
    const term = typeof q === 'string' ? q.trim() : '';
    const args: unknown[] = [];
    let where = 'WHERE g.deleted_at IS NULL'; // deleted guests are in the recycle bin (0073)
    if (term) {
      args.push(`%${term}%`);
      const digits = term.replace(/\D/g, '');
      where += ` AND (g.full_name ILIKE $1 OR EXISTS (SELECT 1 FROM booking.booking_guests bg WHERE bg.guest_id = g.id AND bg.name_as_entered ILIKE $1)`;
      if (digits.length >= 3) {
        args.push(`%${digits}%`);
        where += ` OR g.mobile_e164 LIKE $2`;
      }
      where += ')';
    }
    const { rows } = await this.pool.query(
      `SELECT g.id, g.full_name, g.mobile_e164, g.email, g.last_seen_at, jsonb_array_length(g.name_history) > 0 AS name_differs,
              (SELECT count(*)::int FROM booking.booking_guests bg WHERE bg.guest_id = g.id) AS bookings,
              (SELECT count(DISTINCT b.growth_partner_id)::int FROM booking.booking_guests bg JOIN booking.bookings b ON b.id = bg.booking_id WHERE bg.guest_id = g.id) AS partners
         FROM guest.guests g ${where} ORDER BY g.last_seen_at DESC LIMIT 200`, args);
    return { items: rows.map((r) => ({ id: r.id, name: r.full_name, mobile: r.mobile_e164, email: r.email, lastSeenAt: r.last_seen_at.toISOString(),
      bookings: r.bookings, partners: r.partners, nameDiffers: r.name_differs })) };
  }

  async detail(id: string) {
    if (!UUID_RE.test(id)) throw new ApiError('NOT_FOUND');
    const g = (await this.pool.query('SELECT * FROM guest.guests WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
    if (!g) throw new ApiError('NOT_FOUND');
    const bookings = (await this.pool.query(
      `SELECT b.id, b.reference_id, b.status, b.booking_date::text AS date, c.name AS cabin, to_char(s.start_time, 'HH24:MI') AS start,
              p.full_name AS partner, bg.name_as_entered, bg.name_differs
         FROM booking.booking_guests bg JOIN booking.bookings b ON b.id = bg.booking_id JOIN master.cabins c ON c.id = b.cabin_id
         JOIN master.slots s ON s.id = b.slot_id JOIN partner.growth_partners p ON p.id = b.growth_partner_id
        WHERE bg.guest_id = $1 ORDER BY b.booking_date DESC, s.start_time DESC`, [id])).rows;
    const refs = new Map(bookings.map((b) => [b.id, b.reference_id]));
    return {
      id: g.id, name: g.full_name, mobile: g.mobile_e164, email: g.email,
      firstSeenAt: g.first_seen_at.toISOString(), lastSeenAt: g.last_seen_at.toISOString(),
      nameHistory: (g.name_history as Array<{ name: string; bookingId: string; at: string }>).map((h) => ({ name: h.name, at: h.at, referenceId: refs.get(h.bookingId) ?? null })),
      bookings: bookings.map((b) => ({ id: b.id, referenceId: b.reference_id, status: b.status, date: b.date, cabin: b.cabin, start: b.start,
        partnerName: b.partner, nameAsEntered: b.name_as_entered, nameDiffers: b.name_differs })),
    };
  }
}
