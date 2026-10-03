import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { BookOpts, activePartner, api, holdAndBook } from './booking-helpers';
import { Jar, createStaff, loginStaff } from './helpers';

export interface Staff { admin: Jar; MD: Jar; CEO: Jar; BDM: Jar; RECEPTION: Jar }

export async function staffJars(app: INestApplication, pool: Pool): Promise<Staff> {
  const out: Record<string, Jar> = {};
  for (const role of ['ADMIN', 'MD', 'CEO', 'BDM', 'RECEPTION']) out[role === 'ADMIN' ? 'admin' : role] = await loginStaff(app, (await createStaff(pool, role)).email);
  return out as unknown as Staff;
}

/** A partner submits a request; returns the partner, reference and booking id. */
export async function request(app: INestApplication, pool: Pool, o: BookOpts & { dm: string }) {
  const p = await activePartner(app, pool);
  const { booking } = await holdAndBook(app, p.jar, o);
  if (booking.status !== 201) throw new Error(`booking failed: ${JSON.stringify(booking.body)}`);
  const id = (await pool.query('SELECT id FROM booking.bookings WHERE reference_id = $1', [booking.body.referenceId])).rows[0].id;
  return { p, ref: booking.body.referenceId as string, id: id as string };
}

export const statusOf = async (pool: Pool, id: string) =>
  (await pool.query('SELECT status, leadership_decision FROM booking.bookings WHERE id = $1', [id])).rows[0];

export const activeResources = async (pool: Pool, id: string) =>
  (await pool.query(`SELECT resource_type, booking_date::text AS date FROM booking.booking_resources WHERE booking_id = $1 AND active ORDER BY resource_type`, [id])).rows;

export function as(app: INestApplication, jar: Jar) {
  return api(app, jar);
}
