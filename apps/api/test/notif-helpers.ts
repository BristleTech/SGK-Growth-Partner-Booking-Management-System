import { Pool } from 'pg';

export interface Row { event_type: string; channel: string; status: string; recipient_type: string; recipient_id: string; skip_reason: string | null; provider_message_id: string | null; rendered_body: string; rendered_title: string; payload: Record<string, unknown> }

export async function rowsFor(pool: Pool, where: { bookingId?: string; partnerId?: string; event?: string }): Promise<Row[]> {
  const args: unknown[] = [];
  const w: string[] = [];
  if (where.bookingId) { args.push(where.bookingId); w.push(`booking_id = $${args.length}`); }
  if (where.partnerId) { args.push(where.partnerId); w.push(`partner_id = $${args.length}`); }
  if (where.event) { args.push(where.event); w.push(`event_type = $${args.length}`); }
  return (await pool.query(`SELECT * FROM platform.notifications WHERE ${w.join(' AND ')} ORDER BY created_at, recipient_type, channel`, args)).rows;
}

/** Active staff with this role. 'ADMIN' means the Admin notification audience, which includes Sub Admins (0046–0047). */
export const activeIds = async (pool: Pool, role: string): Promise<string[]> =>
  (await pool.query(`SELECT u.id FROM identity.staff_users u JOIN identity.staff_user_roles ur ON ur.staff_user_id = u.id JOIN identity.roles r ON r.id = ur.role_id WHERE r.code::text = ANY($1) AND u.is_active`, [role === 'ADMIN' ? ['ADMIN', 'SUB_ADMIN'] : [role]])).rows.map((r) => r.id).sort();

/** Expected shape of one event: who gets it, on which channels (in-app SENT; external SKIPPED · Channel inactive). */
export function summarise(rows: Row[], event: string) {
  const r = rows.filter((x) => x.event_type === event);
  const partnerChannels = r.filter((x) => x.recipient_type === 'GROWTH_PARTNER').map((x) => `${x.channel}:${x.status}`).sort();
  const staffIds = [...new Set(r.filter((x) => x.recipient_type === 'STAFF').map((x) => x.recipient_id))].sort();
  const staffChannels = [...new Set(r.filter((x) => x.recipient_type === 'STAFF').map((x) => `${x.channel}:${x.status}`))].sort();
  return { partnerChannels, staffIds, staffChannels, count: r.length };
}

export const PARTNER_SET = ['EMAIL:SKIPPED', 'IN_APP:SENT', 'SMS:SKIPPED', 'WHATSAPP:SKIPPED'];
export const STAFF_SET = ['EMAIL:SKIPPED', 'IN_APP:SENT'];
