import { PoolClient } from 'pg';
import { newToken } from './qr-tokens';

type Audit = { record: (e: any, c?: PoolClient) => Promise<unknown> };
export type QrActor = { type: 'STAFF' | 'GROWTH_PARTNER' | 'SYSTEM_JOB'; id?: string | null; role?: string | null };

const who = (a: QrActor) =>
  a.type === 'STAFF' ? { actorType: 'STAFF' as const, actorId: a.id ?? undefined, actorRole: a.role ?? undefined }
  : a.type === 'GROWTH_PARTNER' ? { actorType: 'GROWTH_PARTNER' as const, actorId: a.id ?? undefined }
  : { actorType: 'SYSTEM_JOB' as const };

/** The Q1 window from the booking's CURRENT date and slot: start of the booking date (IST) → end of the booked slot (IST). */
const WINDOW_SQL = `
  SELECT (b.booking_date::timestamp AT TIME ZONE 'Asia/Kolkata') AS valid_from,
         ((b.booking_date + s.end_time) AT TIME ZONE 'Asia/Kolkata') AS valid_until
    FROM booking.bookings b JOIN master.slots s ON s.id = b.slot_id WHERE b.id = $1`;

/**
 * Revokes the booking's active pass (if any), in the caller's transaction. Never deletes; the token is never audited.
 * Reasons: CANCELLED, RESCHEDULED, SENT_BACK_TO_LEADERSHIP, REPLACED.
 */
export async function revokeActivePass(client: PoolClient, bookingId: string, reason: string, actor: QrActor, audit: Audit, now: Date): Promise<boolean> {
  const { rows } = await client.query<{ id: string }>(
    `UPDATE booking.qr_passes SET active = false, revoked_at = $3, revoke_reason = $2 WHERE booking_id = $1 AND active RETURNING id`,
    [bookingId, reason, now]);
  for (const r of rows) {
    await audit.record({ category: 'BUSINESS', ...who(actor), action: 'QR_PASS_REVOKED', entityType: 'booking', entityId: bookingId,
      metadata: { passId: r.id, reason } }, client);
  }
  return rows.length > 0;
}

/** Issues a NEW pass for a booking that is CONFIRMED in this transaction (any earlier active pass is replaced). */
export async function issuePass(client: PoolClient, bookingId: string, version: number, actor: QrActor, how: string, audit: Audit, now: Date): Promise<string> {
  await revokeActivePass(client, bookingId, 'REPLACED', actor, audit, now);
  const w = (await client.query(WINDOW_SQL, [bookingId])).rows[0];
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO booking.qr_passes (booking_id, public_token, signature_version, issued_at, issued_by_type, issued_by_id, valid_from, valid_until)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [bookingId, newToken(), version, now, actor.type, actor.id ?? null, w.valid_from, w.valid_until]);
  await audit.record({ category: 'BUSINESS', ...who(actor), action: 'QR_PASS_ISSUED', entityType: 'booking', entityId: bookingId,
    metadata: { passId: rows[0].id, signatureVersion: version, how } }, client);
  return rows[0].id;
}

/** Keeps the stored window in step with the booking's current date and slot (moves that leave it Confirmed). */
export async function syncPassWindow(client: PoolClient, bookingId: string): Promise<void> {
  const w = (await client.query(WINDOW_SQL, [bookingId])).rows[0];
  await client.query(`UPDATE booking.qr_passes SET valid_from = $2, valid_until = $3 WHERE booking_id = $1 AND active`, [bookingId, w.valid_from, w.valid_until]);
}
