import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { api } from './booking-helpers';
import { Jar } from './helpers';

export const R = (app: INestApplication, jar: Jar) => api(app, jar);
export const ok = { photoIdVerified: true, cabinReady: true, method: 'MANUAL_SEARCH', guestsPresent: 1 };
export const passLink = async (app: INestApplication, partnerJar: Jar, ref: string) => (await api(app, partnerJar).get(`/api/v1/bookings/${ref}/qr-pass`)).body.link as string;
export const ntfRows = async (pool: Pool, bookingId: string, event: string) =>
  (await pool.query(`SELECT channel, status, skip_reason, recipient_type, scheduled_at FROM platform.notifications WHERE booking_id = $1 AND event_type = $2 ORDER BY channel`, [bookingId, event])).rows;
export const passes = async (pool: Pool, bookingId: string) =>
  (await pool.query(`SELECT active, revoke_reason FROM booking.qr_passes WHERE booking_id = $1 ORDER BY issued_at`, [bookingId])).rows;
export const put = (app: INestApplication, jar: Jar, url: string, body: object) =>
  require('supertest')(app.getHttpServer()).put(url).set('Cookie', Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ')).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(body);
