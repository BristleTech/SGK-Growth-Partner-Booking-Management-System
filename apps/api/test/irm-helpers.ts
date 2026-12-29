import { INestApplication } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { OtpDeliveryService } from '../src/auth/otp-delivery';
import { activePartner } from './booking-helpers';
import { Jar, absorb, cookieHeader } from './helpers';

/** Shared set-up for the IRM Phase 2–5 tests (Phase 1 keeps its own in irm.spec.ts). */
export const uniquePdf = () => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(randomBytes(16).toString('hex')), Buffer.from('\n%%EOF\n')]);
/** A real one-page PDF (pdf-lib can open it, so it can be watermarked); random text keeps its hash unique. */
export async function realPdf(text = randomBytes(8).toString('hex')) {
  const { PDFDocument } = await import('pdf-lib');
  const d = await PDFDocument.create();
  d.addPage([595, 842]).drawText(`Letter ${text}`, { x: 60, y: 760, size: 14 });
  return Buffer.from(await d.save());
}
export const dayOffset = (d: number) => new Date(Date.now() + 5.5 * 3_600_000 + d * 86_400_000).toISOString().slice(0, 10);
export const TODAY = dayOffset(0);
export const rndPan = () => `ABC${String.fromCharCode(65 + Math.floor(Math.random() * 26))}${String.fromCharCode(65 + Math.floor(Math.random() * 26))}${String(1000 + Math.floor(Math.random() * 8999))}Z`;
export const rndMobile = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;
export const person = (name: string, share: number) => ({ name, share, pan: rndPan(), mobile: rndMobile(), email: `${name.split(' ')[0].toLowerCase()}.${randomBytes(3).toString('hex')}@example.com` });

export function irmKit(app: () => INestApplication, pool: () => Pool) {
  const http = () => request(app().getHttpServer());
  const as = (jar: Jar) => ({
    get: (u: string) => http().get(u).set('Cookie', cookieHeader(jar)),
    post: (u: string, b: object = {}) => http().post(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    put: (u: string, b: object = {}) => http().put(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    patch: (u: string, b: object = {}) => http().patch(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    del: (u: string) => http().delete(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? ''),
    upload: (u: string, fields: Record<string, string>, buf: Buffer, name: string, field = 'file') => {
      let r = http().post(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '');
      for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
      return r.attach(field, buf, name);
    },
  });

  async function investorLogin(mobile10: string): Promise<Jar> {
    await pool().query(`UPDATE identity.otp_challenges SET created_at = created_at - interval '2 minutes' WHERE mobile_e164 = $1`, [`+91${mobile10}`]);
    const r = await http().post('/api/v1/auth/investor/request-otp').send({ mobile: mobile10 });
    const code = app().get(OtpDeliveryService).testOutbox.get(`+91${mobile10}`);
    const v = await http().post('/api/v1/auth/investor/verify-otp').send({ challengeId: r.body.challengeId, code });
    if (v.status !== 200) throw new Error(`investor login ${v.status}`);
    return absorb({}, v);
  }

  /** A published PRM project (4 phases, a year-1 return, a principal row) with a site pin. */
  async function project(admin: Jar, opts: { value?: number; lat?: number; lng?: number } = {}) {
    const p = await as(admin).post('/api/v1/prm/admin/projects', {
      name: `IRM project ${randomBytes(3).toString('hex')}`, location: 'Devanahalli', projectValue: opts.value ?? 10000000, tenureMonths: 24, paymentTerms: 'Pay each phase on time.',
    });
    if (p.status !== 201) throw new Error(`project ${p.status} ${JSON.stringify(p.body)}`);
    const schedule = {
      stages: [
        { percent: 25, dueDate: dayOffset(-10), endDate: dayOffset(5) },
        { percent: 25, dueDate: dayOffset(30), endDate: dayOffset(45) },
        { percent: 30, dueDate: dayOffset(90), endDate: dayOffset(105) },
        { percent: 20, dueDate: dayOffset(180), endDate: dayOffset(195) },
      ],
      returns: [
        { yearNo: 1, dueDate: dayOffset(20), kind: 'PERCENT', value: 12 },
        { yearNo: 2, dueDate: dayOffset(730), kind: 'PERCENT', value: 100, rowType: 'PRINCIPAL' },
      ],
    };
    const sch = await as(admin).put(`/api/v1/prm/admin/projects/${p.body.id}/schedule`, schedule);
    if (sch.status !== 200) throw new Error(`schedule ${sch.status}`);
    await pool().query('UPDATE prm.projects SET latitude = $2, longitude = $3 WHERE id = $1', [p.body.id, opts.lat ?? 13.2468, opts.lng ?? 77.7122]);
    const pub = await as(admin).post(`/api/v1/prm/admin/projects/${p.body.id}/status`, { status: 'PUBLISHED' });
    if (pub.status !== 200) throw new Error(`publish ${pub.status}`);
    return p.body.id as string;
  }

  /** An investment with accepted co-investors, its Advance recorded (investor accounts are created). */
  async function investment(admin: Jar, pid: string, amount: number, people: Array<ReturnType<typeof person>>, gp?: { id: string; jar: Jar }) {
    const partner = gp ?? (await activePartner(app(), pool()));
    const code = (await pool().query(`SELECT prm.next_deal_code('GPI') AS c`)).rows[0].c;
    const gid = (await pool().query(
      `INSERT INTO prm.deals (deal_type, growth_partner_id, title, status, deal_code, submitted_at) VALUES ('GPI', $1, 'Investment', 'PARTNER_CONFIRMED', $2, now()) RETURNING id`,
      [partner.id, code])).rows[0].id as string;
    await pool().query('INSERT INTO prm.gpi_details (deal_id, project_id, amount) VALUES ($1, $2, $3)', [gid, pid, amount]);
    await pool().query(`INSERT INTO prm.investment_stages (deal_id, stage_no, percent, amount, due_date, end_date, committed)
                        SELECT $1, stage_no, percent, round($2 * percent / 100, 2), due_date, end_date, true FROM prm.project_stages WHERE project_id = $3`, [gid, amount, pid]);
    await pool().query(`INSERT INTO prm.investment_returns (deal_id, year_no, due_date, kind, value, amount, row_type)
                        SELECT $1, year_no, due_date, kind, value, round($2 * value / 100, 2), row_type FROM prm.project_returns WHERE project_id = $3`, [gid, amount, pid]);
    for (const [i, x] of people.entries()) {
      await pool().query(
        `INSERT INTO prm.co_investors (deal_id, full_name, mobile_e164, share_percent, pan_number, is_adult, consent, sort_order, email, accepted_at, accepted_email)
         VALUES ($1, $2, $3, $4, $5, true, true, $6, $7, now(), $7)`, [gid, x.name, `+91${x.mobile}`, x.share, x.pan, i, x.email]);
    }
    const adv = await as(admin).upload(`/api/v1/prm/admin/deals/${gid}/stage-payments`, { stageNo: '1', amount: String(amount * 0.25), paidOn: TODAY, mode: 'RTGS' }, uniquePdf(), 'r.pdf', 'receipt');
    if (adv.body?.status !== 'ADVANCE_DONE') throw new Error(`advance ${adv.status} ${JSON.stringify(adv.body)}`);
    const holdings = (await pool().query(
      `SELECT h.id, h.investor_id, i.full_name FROM irm.holdings h JOIN irm.investors i ON i.id = h.investor_id WHERE h.deal_id = $1 ORDER BY i.full_name`, [gid])).rows;
    return { gid, gp: partner, holdings };
  }

  /** Sets a project up from the named template. */
  async function setUp(admin: Jar, pid: string, templateName = 'Plotted development', body: Record<string, unknown> = {}) {
    const t = (await pool().query('SELECT id FROM irm.templates WHERE name = $1 AND source_project_id IS NULL', [templateName])).rows[0];
    const r = await as(admin).post(`/api/v1/irm/admin/projects/${pid}/setup`, { templateId: t.id, ...body });
    if (r.status !== 201) throw new Error(`setup ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }

  /** Every IRM notice row for one recipient with this headline (in-app). */
  async function notices(type: 'INVESTOR' | 'STAFF' | 'GROWTH_PARTNER', id: string, headline?: string) {
    return (await pool().query(
      `SELECT rendered_title, rendered_body, payload FROM platform.notifications WHERE recipient_type = $1 AND recipient_id = $2 AND channel = 'IN_APP'
        ${headline ? `AND payload->>'headline' = $3` : ''} ORDER BY created_at`, headline ? [type, id, headline] : [type, id])).rows;
  }

  return { http, as, investorLogin, project, investment, setUp, notices };
}
