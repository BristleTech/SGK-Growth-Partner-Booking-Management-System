import { PoolClient } from 'pg';
import { ApiError } from '../errors/api-error';

/** Locks one booking row for the rest of the transaction and returns it (with its date as text). */
export async function lockBooking(client: PoolClient, bookingId: string) {
  const { rows } = await client.query(
    `SELECT b.*, b.booking_date::text AS date_text, c.code AS cabin_code, c.capacity_total, c.has_presentation_screen,
            s.code AS slot_code, to_char(s.start_time, 'HH24:MI') AS slot_start
       FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id
      WHERE b.id = $1 FOR UPDATE OF b`,
    [bookingId],
  );
  if (!rows[0]) throw new ApiError('NOT_FOUND');
  return rows[0];
}

/** Rejection reason (P6-2): one of the 4 approved reasons; "Other" requires a message. Returns the stored text. */
export async function rejectionText(client: PoolClient, body: Record<string, unknown>): Promise<{ code: string; text: string; message: string | null }> {
  const code = typeof body.reasonCode === 'string' ? body.reasonCode : '';
  const r = (await client.query(
    `SELECT code, label, requires_text FROM master.reference_options WHERE list_key = 'REJECTION_REASON' AND code = $1 AND is_active`, [code],
  )).rows[0];
  if (!r) throw new ApiError('REASON_REQUIRED');
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (r.requires_text && !message) throw new ApiError('VALIDATION_FAILED', { fields: { message: 'Add a message for the partner' } });
  if (message.length > 500) throw new ApiError('VALIDATION_FAILED', { fields: { message: 'Use at most 500 characters' } });
  return { code: r.code, text: message ? `${r.label} — ${message}` : r.label, message: message || null };
}

export function optionalNote(body: Record<string, unknown>): string | null {
  const n = typeof body.note === 'string' ? body.note.trim() : '';
  if (n.length > 500) throw new ApiError('VALIDATION_FAILED', { fields: { note: 'Use at most 500 characters' } });
  return n || null;
}

export async function releaseAll(client: PoolClient, bookingId: string, reason: string, now: Date): Promise<void> {
  await client.query(
    `UPDATE booking.booking_resources SET active = false, released_at = $3, release_reason = $2::booking.release_reason WHERE booking_id = $1 AND active`,
    [bookingId, reason, now],
  );
}

export const LEADER_ROLES = ['MD', 'CEO', 'BDM'] as const;
