import { Client } from 'pg';

/**
 * Phase 12 — data-integrity rules (TS §44 DI-01–DI-12, release-blocking) plus the later rules from Schema V1.2 and
 * Phases 6–10. Read-only. Prints each rule's count; exits 1 if any rule is not 0. Usage:
 *   DATABASE_URL=… npx ts-node scripts/integrity-check.ts [--json]
 */
const HOLDING = `('UNDER_REVIEW','AWAITING_LEADERSHIP','NEW_SLOT_SUGGESTED','AWAITING_CONFIRMATION','CONFIRMED','CHECKED_IN','COMPLETED','NO_SHOW')`;
const CLOSED = `('REJECTED','CANCELLED','DECLINED','EXPIRED','RESCHEDULED')`;
export const RULES: Array<[string, string, string]> = [
  ['DI-01', 'duplicate active cabin-slot resources',
    `SELECT count(*) FROM (SELECT 1 FROM booking.booking_resources WHERE active GROUP BY booking_date, cabin_id, slot_id HAVING count(*) > 1) x`],
  ['DI-02', 'open bookings for inactive Growth Partners',
    `SELECT count(*) FROM booking.bookings b JOIN partner.growth_partners p ON p.id = b.growth_partner_id
      WHERE b.status IN ('UNDER_REVIEW','AWAITING_LEADERSHIP','NEW_SLOT_SUGGESTED','AWAITING_CONFIRMATION','CONFIRMED','CHECKED_IN') AND p.status <> 'ACTIVE'`],
  ['DI-03', 'bookings without required guest data',
    `SELECT count(*) FROM booking.bookings b WHERE b.guest_count < 1
        OR b.guest_count <> (SELECT count(*) FROM booking.booking_guests g WHERE g.booking_id = b.id)
        OR EXISTS (SELECT 1 FROM booking.booking_guests g JOIN guest.guests x ON x.id = g.guest_id
                    WHERE g.booking_id = b.id AND (btrim(coalesce(g.name_as_entered, '')) = '' OR x.purged_at IS NULL AND x.mobile_e164 !~ '^\\+91[6-9][0-9]{9}$'))`],
  ['DI-04', 'invalid decision-maker routes',
    `SELECT (SELECT count(*) FROM booking.bookings WHERE requested_decision_maker = 'NONE' AND (leadership_decision <> 'NOT_REQUIRED' OR routed_at IS NOT NULL))
          + (SELECT count(*) FROM booking.booking_decisions d JOIN booking.bookings b ON b.id = d.booking_id WHERE d.requested_role <> b.requested_decision_maker)`],
  ['DI-05', 'BDM requests decided by MD or CEO',
    `SELECT count(*) FROM booking.booking_decisions d JOIN booking.bookings b ON b.id = d.booking_id
       JOIN identity.staff_user_roles ur ON ur.staff_user_id = d.decision_by JOIN identity.roles r ON r.id = ur.role_id
      WHERE b.requested_decision_maker = 'BDM' AND r.code::text IN ('MD','CEO')`],
  ['DI-06', 'unauthorised leadership decisions (decider role ≠ requested role)',
    `SELECT count(*) FROM booking.booking_decisions d
      WHERE d.decision_by IS NOT NULL AND d.decision IN ('APPROVED','REJECTED','NEW_SLOT_SUGGESTED')
        AND NOT EXISTS (SELECT 1 FROM identity.staff_user_roles ur JOIN identity.roles r ON r.id = ur.role_id
                         WHERE ur.staff_user_id = d.decision_by AND r.code::text = d.requested_role::text)`],
  ['DI-07', 'Admin confirmations before required leadership approval',
    `SELECT count(*) FROM booking.bookings b WHERE b.requested_decision_maker <> 'NONE' AND b.confirmed_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM booking.booking_decisions d WHERE d.booking_id = b.id AND d.decision_at <= b.confirmed_at
                         AND ((d.decision = 'APPROVED' AND d.decision_by IS NOT NULL) OR (d.partner_response = 'ACCEPTED' AND d.partner_responded_at <= b.confirmed_at)))`],
  ['DI-08', 'active bookings on blocked cabin-slots',
    `SELECT count(*) FROM booking.booking_resources r JOIN booking.cabin_blocks k
         ON k.booking_date = r.booking_date AND k.cabin_id = r.cabin_id AND k.slot_id = r.slot_id AND k.released_at IS NULL
      WHERE r.active AND r.resource_type <> 'REVIEW_HOLD'`],
  ['DI-09', 'malformed Booking Reference IDs',
    `SELECT (SELECT count(*) FROM booking.bookings WHERE reference_id !~ '^SGK-GP-[0-9]{4}-[0-9]{6,}$' OR reference_year <> extract(year FROM booking_date))
          + (SELECT count(*) FROM booking.booking_references WHERE reference_id !~ '^SGK-GP-[0-9]{4}-[0-9]{6,}$')`],
  ['DI-10', 'malformed GP IDs (or Active partner without one)',
    `SELECT count(*) FROM partner.growth_partners WHERE (gp_id IS NOT NULL AND gp_id !~ '^SGP-GP-[0-9]{6,}$') OR (status = 'ACTIVE' AND gp_id IS NULL)`],
  ['DI-11', 'confirmed bookings without auditable confirmation',
    `SELECT count(*) FROM booking.bookings b WHERE b.status IN ('CONFIRMED','CHECKED_IN','COMPLETED','NO_SHOW','RESCHEDULED')
        AND NOT EXISTS (SELECT 1 FROM platform.audit_events a WHERE a.entity_id = b.id AND a.action = 'BOOKING_CONFIRMED')`],
  ['DI-12', 'resources not released after cancellation / expiry / closure',
    `SELECT count(*) FROM booking.booking_resources r JOIN booking.bookings b ON b.id = r.booking_id WHERE r.active AND b.status IN ${CLOSED}`],
  // ---- later rules (Schema V1.2, Phases 6–10)
  ['DI-13', 'head-count over cabin capacity',
    `SELECT count(*) FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id WHERE 1 + b.guest_count > c.capacity_total`],
  ['DI-18', 'Rescheduled bookings without a confirmed successor',
    `SELECT count(*) FROM booking.bookings o LEFT JOIN booking.bookings c ON c.id = o.rescheduled_to_booking_id
      WHERE o.status = 'RESCHEDULED' AND (c.id IS NULL OR c.status NOT IN ('CONFIRMED','CHECKED_IN','COMPLETED','NO_SHOW','RESCHEDULED'))`],
  ['DI-20', 'more than one booking per partner per day',
    `SELECT count(*) FROM (SELECT 1 FROM booking.bookings WHERE status IN ${HOLDING} GROUP BY growth_partner_id, booking_date HAVING count(*) > 1) x`],
  ['QR-1', 'active QR pass on a booking that is not Confirmed',
    `SELECT count(*) FROM booking.qr_passes q JOIN booking.bookings b ON b.id = q.booking_id WHERE q.active AND b.status <> 'CONFIRMED'`],
  ['QR-2', 'bookings with more than one active QR pass',
    `SELECT count(*) FROM (SELECT 1 FROM booking.qr_passes WHERE active GROUP BY booking_id HAVING count(*) > 1) x`],
  ['NTF-1', 'duplicate notification keys', `SELECT count(*) FROM (SELECT 1 FROM platform.notifications GROUP BY dedupe_key HAVING count(*) > 1) x`],
  ['NTF-2', 'external notifications not SKIPPED (Phase 9: no providers)',
    `SELECT count(*) FROM platform.notifications WHERE channel <> 'IN_APP' AND status <> 'SKIPPED' AND dedupe_key NOT LIKE 'test:%' AND dedupe_key NOT LIKE 'dev-smoke:%'`],
  ['NTF-3', 'notifications with a provider message id', `SELECT count(*) FROM platform.notifications WHERE provider_message_id IS NOT NULL`],
  ['RCP-1', 'CHECKED_IN / COMPLETED without a check-in record',
    `SELECT count(*) FROM booking.bookings b WHERE b.status IN ('CHECKED_IN','COMPLETED') AND NOT EXISTS (SELECT 1 FROM booking.check_ins c WHERE c.booking_id = b.id)`],
  ['RCP-2', 'COMPLETED without an outcome', `SELECT count(*) FROM booking.bookings b WHERE b.status = 'COMPLETED' AND NOT EXISTS (SELECT 1 FROM booking.meeting_outcomes o WHERE o.booking_id = b.id)`],
  ['RCP-3', 'NO_SHOW without who / when', `SELECT count(*) FROM booking.bookings WHERE status = 'NO_SHOW' AND (no_show_at IS NULL OR no_show_by IS NULL)`],
  ['SEED-1', 'master data not exactly 5 cabins × 7 slots (35 per day)',
    `SELECT abs((SELECT count(*) FROM master.cabins WHERE is_active) - 5) + abs((SELECT count(*) FROM master.slots WHERE is_active) - 7)`],
];

async function main(): Promise<void> {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  const out: Array<{ rule: string; description: string; count: number }> = [];
  try {
    await c.query('BEGIN READ ONLY');
    for (const [rule, description, sql] of RULES) {
      const row = (await c.query(sql)).rows[0];
      out.push({ rule, description, count: Number(Object.values(row)[0]) });
    }
    await c.query('COMMIT');
  } finally {
    await c.end();
  }
  if (process.argv.includes('--json')) console.log(JSON.stringify(out));
  else for (const r of out) console.log(`${r.count === 0 ? 'PASS' : 'FAIL'}  ${r.rule.padEnd(6)} ${String(r.count).padStart(5)}  ${r.description}`);
  process.exit(out.some((r) => r.count !== 0) ? 1 : 0);
}

if (require.main === module) main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(2); });
