import { Pool, PoolClient } from 'pg';

/** Cabin bookings that are still open (not finished or ended). */
export const OPEN_BOOKING = `('UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED', 'AWAITING_CONFIRMATION', 'CONFIRMED', 'CHECKED_IN')`;
/** PRM deals that are finished or never started (a DRAFT was never sent). */
const PRM_DONE = `('DRAFT', 'COMMISSION_PAID', 'REJECTED', 'WITHDRAWN')`;

/**
 * What still stops a partner from being deactivated: open cabin bookings, PRM deals still running, commission due,
 * investment returns not yet paid. Deactivation is allowed only when this list is empty.
 */
export async function partnerOpenWork(db: Pool | PoolClient, id: string): Promise<string[]> {
  const r = (await db.query(
    `SELECT (SELECT count(*) FROM booking.bookings b WHERE b.growth_partner_id = $1 AND b.status IN ${OPEN_BOOKING})::int AS bookings,
            (SELECT count(*) FROM prm.deals d WHERE d.growth_partner_id = $1 AND d.status NOT IN ${PRM_DONE})::int AS deals,
            (SELECT coalesce(sum(c.net), 0) FROM prm.commissions c JOIN prm.deals d ON d.id = c.deal_id
              WHERE d.growth_partner_id = $1 AND c.status = 'DUE')::numeric AS commission_due,
            (SELECT count(*) FROM prm.investment_returns r JOIN prm.deals d ON d.id = r.deal_id
              WHERE d.growth_partner_id = $1 AND d.status NOT IN ('DRAFT', 'REJECTED', 'WITHDRAWN')
                AND NOT EXISTS (SELECT 1 FROM prm.money_events m WHERE m.return_id = r.id AND m.status = 'SUCCESS')
                AND NOT coalesce((SELECT sum(ip.gross) FROM irm.payouts ip WHERE ip.return_id = r.id AND ip.kind = 'PAYOUT' AND NOT EXISTS (SELECT 1 FROM irm.payouts ir WHERE ir.reverses_id = ip.id)), 0) >= r.amount - 0.005)::int AS returns`,
    [id],
  )).rows[0];
  const out: string[] = [];
  const s = (n: number) => (n === 1 ? '' : 's');
  if (r.bookings) out.push(`${r.bookings} cabin booking${s(r.bookings)} still open`);
  if (r.deals) out.push(`${r.deals} PRM project${s(r.deals)} still running (not yet closed with commission paid)`);
  if (Number(r.commission_due) > 0) out.push(`Commission of ₹${Number(r.commission_due).toLocaleString('en-IN')} still to be paid`);
  if (r.returns) out.push(`${r.returns} investment return${s(r.returns)} still to be paid to the investors`);
  return out;
}
