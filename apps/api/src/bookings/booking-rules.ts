/** Statuses that hold a cell (TS §2.1, Schema V1.2 §3.1). Also what counts for one-booking-per-day (C48, P5-3). */
export const HOLDING_STATUSES = [
  'UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED', 'AWAITING_CONFIRMATION', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'NO_SHOW',
] as const;
/** Requests waiting for a decision. */
export const PENDING_STATUSES = ['UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED', 'AWAITING_CONFIRMATION'] as const;
/** Pending statuses that expire when the slot starts (PRD §22, Schema T12; P5-9). NEW_SLOT_SUGGESTED follows C43 (Phase 6). */
export const EXPIRES_AT_SLOT_START = ['UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'AWAITING_CONFIRMATION'] as const;
/** Statuses the partner may withdraw (pending) or cancel (confirmed) until the slot starts (P5-8). */
export const PARTNER_CANCELLABLE = [...PENDING_STATUSES, 'CONFIRMED'] as const;

export const DECISION_MAKERS = ['MD', 'CEO', 'BDM', 'NONE'] as const;

export interface BookingRules {
  reviewHoldMinutes: number;
  oneBookingPerDay: boolean;
  cancellationCutoffMinutes: number;
}

export async function loadBookingRules(query: (sql: string) => Promise<{ rows: Array<{ key: string; value: unknown }> }>): Promise<BookingRules> {
  const { rows } = await query(
    "SELECT key, value FROM platform.system_settings WHERE key IN ('review_hold_minutes', 'one_booking_per_gp_per_day', 'cancellation_cutoff_minutes')",
  );
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, unknown>;
  return {
    reviewHoldMinutes: (v.review_hold_minutes as number) ?? 5,
    oneBookingPerDay: (v.one_booking_per_gp_per_day as boolean) ?? true,
    cancellationCutoffMinutes: (v.cancellation_cutoff_minutes as number) ?? 0,
  };
}

/** Per-cell lock shared by blocks, holds and bookings (Schema V1.2 §9). The key text matches Phase 4 blocks. */
export const CELL_LOCK_SQL = 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))';
export const partnerDayLockKey = (partnerId: string, date: string) => `gpday|${partnerId}|${date}`;

import type { PoolClient } from 'pg';

/**
 * In-transaction checks, run on the SAME connection after the per-cell lock is taken (no second pool connection,
 * so many simultaneous requests can never exhaust the pool while waiting for each other).
 */
export async function cellTakenInTx(
  client: PoolClient, date: string, cabinId: string, slotId: string, now: Date, allowOwnHoldOf?: string, ignoreResourceId?: string,
): Promise<'BLOCKED' | 'OCCUPIED' | null> {
  const blk = await client.query(
    'SELECT 1 FROM booking.cabin_blocks WHERE booking_date = $1 AND cabin_id = $2 AND slot_id = $3 AND released_at IS NULL', [date, cabinId, slotId]);
  if (blk.rows[0]) return 'BLOCKED';
  const res = await client.query(
    `SELECT id, resource_type, hold_owner_gp_id FROM booking.booking_resources
      WHERE booking_date = $1 AND cabin_id = $2 AND slot_id = $3 AND active AND (hold_expires_at IS NULL OR hold_expires_at > $4)`,
    [date, cabinId, slotId, now]);
  const r = res.rows[0];
  if (!r) return null;
  if (ignoreResourceId && r.id === ignoreResourceId) return null;
  if (allowOwnHoldOf && r.resource_type === 'REVIEW_HOLD' && r.hold_owner_gp_id === allowOwnHoldOf) return null;
  return 'OCCUPIED';
}

/**
 * One booking per partner per day (C48, P5-3, P6-5): a booking in a cell-holding status counts on its own date AND,
 * while a slot is suggested, on the suggested date too. `excludeBookingId` skips the booking being moved.
 */
export const PARTNER_DAY_SQL = `
  SELECT 1 FROM booking.bookings b
   WHERE b.growth_partner_id = $1 AND b.status = ANY($3::booking.booking_status[])
     AND ($4::uuid IS NULL OR b.id <> $4::uuid)
     AND (b.booking_date = $2::date OR EXISTS (
          SELECT 1 FROM booking.booking_resources r
           WHERE r.booking_id = b.id AND r.active AND r.resource_type = 'ALTERNATIVE' AND r.booking_date = $2::date))
   LIMIT 1`;

export async function partnerDayTakenInTx(client: PoolClient, partnerId: string, date: string, excludeBookingId: string | null = null): Promise<boolean> {
  const rules = await loadBookingRules((sql) => client.query(sql));
  if (!rules.oneBookingPerDay) return false;
  const { rows } = await client.query(PARTNER_DAY_SQL, [partnerId, date, HOLDING_STATUSES, excludeBookingId]);
  return rows.length > 0;
}
