import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { activePartner, api, guestList } from './booking-helpers';
import { Jar } from './helpers';
import { Staff, request } from './workflow-helpers';

export const A = (app: INestApplication, jar: Jar) => api(app, jar);
export const patch = (app: INestApplication, jar: Jar, url: string, body: object) =>
  require('supertest')(app.getHttpServer()).patch(url).set('Cookie', Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ')).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(body);

/** A request driven to CONFIRMED: route + leader approve (MD/CEO/BDM) or direct (NONE), then Admin's 8 checks. */
export async function confirmed(app: INestApplication, pool: Pool, s: Staff, o: Parameters<typeof request>[2]) {
  const r = await request(app, pool, o);
  if (o.dm !== 'NONE') {
    await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/route`);
    await A(app, (s as unknown as Record<string, Jar>)[o.dm]).post(`/api/v1/leadership/requests/${r.id}/approve`);
  }
  const c = await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true });
  if (c.body.status !== 'CONFIRMED') throw new Error(`confirm failed ${JSON.stringify(c.body)}`);
  return r;
}

export async function version(pool: Pool, id: string): Promise<number> {
  return (await pool.query('SELECT version FROM booking.bookings WHERE id = $1', [id])).rows[0].version;
}

export async function manual(app: INestApplication, s: Staff, partnerId: string, date: string, cabinCode: string, slotCode: string, extra: object = {}) {
  const h = await A(app, s.admin).post('/api/v1/admin/booking-holds', { partnerId, date, cabinCode, slotCode });
  if (h.status !== 201) return { hold: h, booking: h };
  const b = await A(app, s.admin).post('/api/v1/admin/bookings/manual', {
    partnerId, holdId: h.body.holdId, guests: guestList(1), purposeCode: 'LAND_DEAL',
    agenda: 'Discuss joint development of a 2-acre plot near the ring road and next steps.', requestedDecisionMaker: 'NONE', specialRequirements: [], ...extra,
  });
  return { hold: h, booking: b };
}

export { activePartner, guestList };
