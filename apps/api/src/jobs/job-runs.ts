import { Pool } from 'pg';

/** Expected intervals (TS §30, P11-10). Late = no success within 3× interval; Failing = last 3 runs failed. */
export const JOB_INTERVALS: Record<string, { label: string; everyMs: number }> = {
  'review-hold-expiry': { label: 'Review-hold expiry', everyMs: 30_000 },
  'pending-booking-expiry': { label: 'Pending-booking expiry', everyMs: 60_000 },
  'alternative-slot-hold-expiry': { label: 'Suggested-slot expiry', everyMs: 60_000 },
  'notification-dispatch': { label: 'Notification dispatch / retry', everyMs: 15_000 },
  'stale-resource-reconciliation': { label: 'Stale-resource reconciliation (detect-only)', everyMs: 3_600_000 },
  'recycle-bin-purge': { label: 'Recycle bin: erase after 7 days', everyMs: 3_600_000 },
};

/**
 * P11-17: a failure is stored only as a short, cleaned category — never the raw message, SQL, stack, values,
 * tokens or request bodies.
 */
export function cleanError(e: unknown): string {
  const err = e as { code?: string; message?: string; name?: string };
  const code = typeof err?.code === 'string' ? err.code : '';
  if (code === '57014') return 'Statement timeout';
  if (['57P01', '57P02', '57P03', '08000', '08003', '08006', '08001', '08004'].includes(code)) return 'Database connection lost';
  if (code === 'ETIMEDOUT') return 'Connection timeout';
  if (code === 'ECONNREFUSED') return /6379/.test(err.message ?? '') ? 'Redis unavailable' : 'Connection refused';
  if (/^[0-9A-Z]{5}$/.test(code)) return `Database error ${code}`;
  if (/redis/i.test(err?.name ?? '') || /redis/i.test(err?.message ?? '')) return 'Redis unavailable';
  return 'Unexpected error';
}

/** Wraps a job run: RUNNING row → OK (rows affected, details) or FAILED (cleaned message). The job itself is unchanged. */
export async function recordRun<T>(pool: Pool, job: string, now: () => Date, fn: () => Promise<T>, details?: (r: T) => Record<string, unknown> | Promise<Record<string, unknown>>): Promise<T> {
  const id = (await pool.query<{ id: string }>(`INSERT INTO platform.job_runs (job, started_at) VALUES ($1, $2) RETURNING id`, [job, now()])).rows[0].id;
  try {
    const r = await fn();
    const d = details ? await details(r) : {};
    const rows = typeof r === 'number' ? r : typeof (r as { rows?: unknown })?.rows === 'number' ? (r as { rows: number }).rows : null;
    await pool.query(`UPDATE platform.job_runs SET finished_at = $2, outcome = 'OK', rows_affected = $3, details = $4 WHERE id = $1`, [id, now(), rows, JSON.stringify(d)]);
    return r;
  } catch (e) {
    await pool.query(`UPDATE platform.job_runs SET finished_at = $2, outcome = 'FAILED', error_message = $3 WHERE id = $1`, [id, now(), cleanError(e)]).catch(() => undefined);
    throw e;
  }
}

/**
 * Stale-resource reconciliation (Schema §26, TS §40; P11-10b, P11-18). STRICTLY DETECT-ONLY: read-only SELECTs over
 * business tables. The only writes are to platform.job_runs (its own row, done by recordRun, and the 90-day clean-up).
 */
export async function reconcile(pool: Pool, now: Date): Promise<{ rows: number; findings: Array<{ kind: string; bookingId: string | null; referenceId: string | null }> }> {
  const closed = (await pool.query(
    `SELECT b.id, b.reference_id FROM booking.booking_resources r JOIN booking.bookings b ON b.id = r.booking_id
      WHERE r.active AND b.status IN ('REJECTED', 'CANCELLED', 'DECLINED', 'EXPIRED', 'RESCHEDULED') ORDER BY b.reference_id`)).rows;
  const ownerless = (await pool.query(
    `SELECT r.id FROM booking.booking_resources r WHERE r.active AND r.resource_type = 'REVIEW_HOLD' AND r.hold_owner_gp_id IS NULL AND r.hold_owner_staff_id IS NULL`)).rows;
  const stale = (await pool.query(
    `SELECT r.id FROM booking.booking_resources r WHERE r.active AND r.resource_type = 'REVIEW_HOLD' AND r.hold_expires_at < $1`, [new Date(now.getTime() - 10 * 60_000)])).rows;
  const findings = [
    ...closed.map((x) => ({ kind: 'ACTIVE_RESERVATION_ON_CLOSED_BOOKING', bookingId: x.id as string, referenceId: x.reference_id as string })),
    ...ownerless.map(() => ({ kind: 'HOLD_WITHOUT_OWNER', bookingId: null, referenceId: null })),
    ...stale.map(() => ({ kind: 'HOLD_EXPIRED_OVER_10_MIN', bookingId: null, referenceId: null })),
  ];
  // 90-day retention of monitoring history (P11-10c) — job_runs only.
  await pool.query(`DELETE FROM platform.job_runs WHERE started_at < $1`, [new Date(now.getTime() - 90 * 86_400_000)]);
  return { rows: findings.length, findings };
}
