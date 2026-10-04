import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { api } from './booking-helpers';
import { Jar } from './helpers';

export const verify = (app: INestApplication, jar: Jar, qrPayload: unknown) => api(app, jar).post('/api/v1/reception/qr/verify', { qrPayload });
export const passOf = async (app: INestApplication, partnerJar: Jar, ref: string) => api(app, partnerJar).get(`/api/v1/bookings/${ref}/qr-pass`);
export const activePasses = async (pool: Pool, bookingId: string) =>
  (await pool.query('SELECT id, public_token, revoke_reason, active FROM booking.qr_passes WHERE booking_id = $1 ORDER BY issued_at', [bookingId])).rows;
export async function strayPasses(pool: Pool): Promise<number> {
  return Number((await pool.query(`SELECT count(*) AS n FROM booking.qr_passes q JOIN booking.bookings b ON b.id = q.booking_id WHERE q.active AND b.status <> 'CONFIRMED'`)).rows[0].n);
}
export async function doubleActive(pool: Pool): Promise<number> {
  return Number((await pool.query(`SELECT count(*) AS n FROM (SELECT booking_id FROM booking.qr_passes WHERE active GROUP BY booking_id HAVING count(*) > 1) x`)).rows[0].n);
}
