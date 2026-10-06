import { PoolClient } from 'pg';
import { ApiError } from '../errors/api-error';
import { revokeActivePass } from '../qr/qr-lifecycle';

/** Locks one booking row for the rest of the transaction and returns it (with its date as text). */
/**
 * Phase 12 (D-07): lock a booking row together with its reschedule ancestors, ALWAYS ORIGINAL FIRST.
 * Cancelling an original locks original → reschedule; confirming or closing a reschedule also touches its original.
 * Locking the ancestors first everywhere gives one lock order, so these can no longer deadlock.
 * Returns the locked row (id, status, reference_id) or undefined.
 */
export async function lockBookingRow(client: PoolClient, bookingId: string): Promise<{ id: string; status: string; reference_id: string } | undefined> {
  const chain: string[] = [];
  let cur: string | null = (await client.query('SELECT parent_booking_id FROM booking.bookings WHERE id = $1', [bookingId])).rows[0]?.parent_booking_id ?? null;
  while (cur && chain.length < 20) {
    chain.unshift(cur);
    cur = (await client.query('SELECT parent_booking_id FROM booking.bookings WHERE id = $1', [cur])).rows[0]?.parent_booking_id ?? null;
  }
  for (const a of chain) await client.query('SELECT id FROM booking.bookings WHERE id = $1 FOR UPDATE', [a]);
  return (await client.query('SELECT id, status, reference_id FROM booking.bookings WHERE id = $1 FOR UPDATE', [bookingId])).rows[0];
}

export async function lockBooking(client: PoolClient, bookingId: string) {
  // Lock the booking row on its own first. Locking inside a join (FOR UPDATE OF b) re-checks the join against the
  // OLD cabin/slot rows when another transaction changed them meanwhile, and would wrongly find nothing.
  const locked = await lockBookingRow(client, bookingId);
  if (!locked) throw new ApiError('NOT_FOUND');
  const { rows } = await client.query(
    `SELECT b.*, b.booking_date::text AS date_text, c.code AS cabin_code, c.capacity_total, c.has_presentation_screen,
            s.code AS slot_code, to_char(s.start_time, 'HH24:MI') AS slot_start
       FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id JOIN master.slots s ON s.id = b.slot_id
      WHERE b.id = $1`,
    [bookingId],
  );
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

/** Statuses that are still waiting for a decision (a pending reschedule is one of these). */
export const PENDING = ['UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED', 'AWAITING_CONFIRMATION'];

/**
 * T19 (Schema V1.2 §24): when a RESCHEDULE booking ends Rejected, Declined, Expired or Cancelled, the original stays
 * Confirmed and its held cell goes back to being its normal reservation. Call in the same transaction as the closing change.
 */
export async function restoreOriginalIfReschedule(
  client: PoolClient, bookingId: string, audit: { record: (e: any, c?: PoolClient) => Promise<unknown> }, outcome: string,
): Promise<void> {
  const child = (await client.query('SELECT parent_booking_id, reference_id FROM booking.bookings WHERE id = $1', [bookingId])).rows[0];
  if (!child?.parent_booking_id) return;
  const parent = (await client.query('SELECT id, status, reference_id FROM booking.bookings WHERE id = $1 FOR UPDATE', [child.parent_booking_id])).rows[0];
  if (parent?.status !== 'CONFIRMED') return;
  await client.query(
    `UPDATE booking.booking_resources SET resource_type = 'PRIMARY' WHERE booking_id = $1 AND active AND resource_type = 'RESCHEDULE_ORIGINAL'`, [parent.id]);
  await audit.record({
    category: 'BUSINESS', actorType: 'SYSTEM_JOB', action: 'RESCHEDULE_ABANDONED', entityType: 'booking', entityId: parent.id,
    metadata: { referenceId: parent.reference_id, rescheduleReferenceId: child.reference_id, outcome, originalStays: 'CONFIRMED' },
  }, client);
}

export interface CancelActor { type: 'GROWTH_PARTNER' | 'STAFF'; id: string; role?: string }

/**
 * Cancels a booking in the caller's transaction (TS §19, T13): status, release of every reservation and audit together.
 *  - P7-13 = A: cancelling an ORIGINAL with a pending reschedule cancels that reschedule too, releasing both cells.
 *  - T19: cancelling a RESCHEDULE booking leaves its original Confirmed with its own slot.
 */
export async function cancelWithCascade(
  client: PoolClient, b: { id: string; status: string; reference_id: string }, actor: CancelActor, now: Date,
  reason: { code: string | null; note: string | null }, audit: { record: (e: any, c?: PoolClient) => Promise<unknown> }, meta: { ip?: string | null; userAgent?: string | null; requestId?: string | null },
): Promise<string[]> {
  const who = actor.type === 'STAFF'
    ? { actorType: 'STAFF' as const, actorId: actor.id, actorRole: actor.role }
    : { actorType: 'GROWTH_PARTNER' as const, actorId: actor.id };
  const cancelled: string[] = [];
  const children = (await client.query(
    `SELECT id, status, reference_id FROM booking.bookings WHERE parent_booking_id = $1 AND status = ANY($2::booking.booking_status[]) FOR UPDATE`,
    [b.id, PENDING])).rows;
  const one = async (x: { id: string; status: string; reference_id: string }, cascade: string | null) => {
    const upd = await client.query(
      `UPDATE booking.bookings SET status = 'CANCELLED', cancelled_at = $2, cancelled_by_type = $3, cancelled_by_id = $4,
              cancellation_reason_code = $5, cancellation_note = $6, version = version + 1, updated_at = now()
        WHERE id = $1 AND status = $7 RETURNING id`,
      [x.id, now, actor.type, actor.id, reason.code, reason.note, x.status]);
    if (!upd.rows[0]) throw new ApiError('INVALID_STATE_TRANSITION');
    await releaseAll(client, x.id, 'CANCELLED', now);
    // Phase 8: a cancelled booking keeps no active QR pass (revoked in this same step).
    await revokeActivePass(client, x.id, 'CANCELLED', { type: actor.type, id: actor.id, role: actor.role ?? null }, audit, now);
    await audit.record({ category: 'BUSINESS', ...who, ...meta, action: 'BOOKING_CANCELLED', entityType: 'booking', entityId: x.id,
      before: { status: x.status }, after: { status: 'CANCELLED' },
      metadata: { referenceId: x.reference_id, withdrawn: actor.type === 'GROWTH_PARTNER' && x.status !== 'CONFIRMED', byAdmin: actor.type === 'STAFF',
        reasonCode: reason.code, note: reason.note, cascadeFromOriginal: cascade } }, client);
    cancelled.push(x.reference_id);
  };
  for (const c of children) await one(c, b.reference_id);
  await one(b, null);
  await restoreOriginalIfReschedule(client, b.id, audit, 'CANCELLED');
  return cancelled;
}
