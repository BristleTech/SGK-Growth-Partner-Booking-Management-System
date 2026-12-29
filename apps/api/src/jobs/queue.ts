/** BullMQ queue and job names (P5-13 = A: Redis + BullMQ, Schema V1.2 §2). Redis holds no business data. */
export const QUEUE_NAME = 'sgk-jobs';
export const JOBS = {
  reviewHoldExpiry: { name: 'review-hold-expiry', everyMs: 30_000 },
  pendingBookingExpiry: { name: 'pending-booking-expiry', everyMs: 60_000 },
  suggestedSlotExpiry: { name: 'alternative-slot-hold-expiry', everyMs: 60_000 },
  notificationDispatch: { name: 'notification-dispatch', everyMs: 15_000 }, // also performs notification-retry (TS §30)
  reconciliation: { name: 'stale-resource-reconciliation', everyMs: 3_600_000 }, // Phase 11: detect-only
  prmReminders: { name: 'prm-reminders', everyMs: 3_600_000 }, // GP PRM: go-ahead reminders (day 7 / 14) and overdue payment stages
  irmJobs: { name: 'irm-jobs', everyMs: 900_000 }, // IRM Phase 4: nightly, reminders, Monday list, cleanup (each once on its day, IST)
  recycleBinPurge: { name: 'recycle-bin-purge', everyMs: 3_600_000 }, // erases partners and guests deleted 7 days ago (0073)
} as const;

export function redisConnection(url: string) {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    password: u.password || undefined,
    db: u.pathname && u.pathname.length > 1 ? Number(u.pathname.slice(1)) : 0,
    maxRetriesPerRequest: null as null,
  };
}
