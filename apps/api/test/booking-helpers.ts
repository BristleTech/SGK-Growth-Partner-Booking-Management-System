import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { Jar, cookieHeader, createPartner, loginPartner, uniqueMobile } from './helpers';

export const AGENDA = 'Discuss joint development of a 2-acre plot near the ring road and next steps.'; // 50+ characters

export function guestList(n: number) {
  return Array.from({ length: n }, (_, i) => ({ name: `Guest ${i + 1}`, mobile: uniqueMobile(), email: i === 0 ? `guest${Date.now()}@example.test` : undefined }));
}

export async function activePartner(app: INestApplication, pool: Pool): Promise<{ jar: Jar; mobile: string; id: string }> {
  const mobile = uniqueMobile();
  const id = await createPartner(pool, mobile, 'ACTIVE');
  return { jar: await loginPartner(app, mobile), mobile, id };
}

export function api(app: INestApplication, jar: Jar) {
  const http = () => request(app.getHttpServer());
  return {
    get: (u: string) => http().get(u).set('Cookie', cookieHeader(jar)),
    post: (u: string, b: object = {}) => http().post(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    del: (u: string) => http().delete(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? ''),
  };
}

export interface BookOpts {
  date: string;
  cabinCode?: string;
  slotCode?: string;
  guests?: Array<{ name: string; mobile: string; email?: string }>;
  dm?: string;
  purposeCode?: string;
  purposeOtherText?: string;
  agenda?: string;
  specialRequirements?: string[];
  specialInstructions?: string;
}

export function bookingBody(holdId: string, o: BookOpts) {
  return {
    holdId,
    guests: o.guests ?? guestList(1),
    purposeCode: o.purposeCode ?? 'LAND_DEAL',
    purposeOtherText: o.purposeOtherText,
    agenda: o.agenda ?? AGENDA,
    requestedDecisionMaker: o.dm ?? 'CEO',
    specialRequirements: o.specialRequirements ?? ['TEA_COFFEE'],
    specialInstructions: o.specialInstructions,
  };
}

/** Hold the cell, then submit. Returns both responses. */
export async function holdAndBook(app: INestApplication, jar: Jar, o: BookOpts) {
  const a = api(app, jar);
  const hold = await a.post('/api/v1/booking-holds', { date: o.date, cabinCode: o.cabinCode ?? 'CAB-LOTUS', slotCode: o.slotCode ?? 'SGK-02' });
  if (hold.status !== 201) return { hold, booking: hold };
  const booking = await a.post('/api/v1/bookings', bookingBody(hold.body.holdId, o));
  return { hold, booking };
}
