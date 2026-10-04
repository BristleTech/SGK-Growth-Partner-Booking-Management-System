import { INestApplication } from '@nestjs/common';
import jsQR from 'jsqr';
import { Pool } from 'pg';
import { PNG } from 'pngjs';
import * as QRCode from 'qrcode';
import { passCode } from '../src/qr/qr-tokens';
import { QrPassService } from '../src/qr/qr-pass.service';
import { api } from './booking-helpers';
import { TestClock, createTestApp } from './helpers';
import { A, confirmed, patch } from './ops-helpers';
import { activePasses, doubleActive, passOf, strayPasses, verify } from './qr-helpers';
import { testPool } from './test-db';
import { Staff, request, staffJars, statusOf } from './workflow-helpers';

/** Clock: Tue 5 Jan 2027, 09:00 IST (window to 4 Feb 2027). Dates used: 11–29 Jan 2027. */
describe('Phase 8 — QR pass: tokens, issuing, revoking, validity, verification, access, audit, backfill', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  const clock = new TestClock(new Date('2027-01-05T09:00:00+05:30'));
  const keys = new Map((process.env.QR_SIGNING_KEYS as string).split(',').map((p) => { const [v, k] = p.split(':'); return [Number(v), Buffer.from(k, 'base64')] as [number, Buffer]; }));

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
  });
  beforeEach(() => clock.setIst('2027-01-05 09:00'));
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('the QR holds only a link with an opaque 256-bit token and signature; a real QR image decodes back to it', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-01-11', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'NONE' });
    const p = await passOf(app, r.p.jar, r.ref);
    expect(p.status).toBe(200);
    expect(p.body.link).toMatch(/^http:\/\/localhost:3000\/p\/1\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{22}$/);
    for (const leak of [r.ref, '2027', 'LOTUS', 'Guest', 'SGK-02']) expect(p.body.link.split('/p/')[1]).not.toContain(leak);
    const png = PNG.sync.read(await QRCode.toBuffer(p.body.link, { errorCorrectionLevel: 'M', margin: 2, scale: 6 }));
    expect(jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data).toBe(p.body.link);
    expect(p.body).toMatchObject({ referenceId: r.ref, status: 'CONFIRMED', date: '2027-01-11', cabin: { code: 'CAB-LOTUS' }, slot: { code: 'SGK-02' } });
  });

  it('refuses tampered, cut-short, unknown-version and unknown codes with QR_INVALID and no booking details; an older key still verifies', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-01-11', cabinCode: 'CAB-NANDI', slotCode: 'SGK-02', dm: 'NONE' });
    const link: string = (await passOf(app, r.p.jar, r.ref)).body.link;
    clock.setIst('2027-01-11 10:30');
    const code = link.split('/p/')[1];
    const [v, token, sig] = code.split('.');
    const bad = [`${v}.${token}.${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`, code.slice(0, 40), `9.${token}.${sig}`, passCode(keys, 1, 'x'.repeat(43)), 'hello', 42];
    for (const b of bad) {
      const res = await verify(app, s.RECEPTION, b);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('QR_INVALID');
      expect(res.body.error.details).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toContain(r.ref);
    }
    expect((await verify(app, s.RECEPTION, code)).body.outcome).toBe('VALID'); // the bare code works as well as the link
    await pool.query(`UPDATE booking.qr_passes SET signature_version = 2 WHERE booking_id = $1 AND active`, [r.id]); // rotated key version
    expect((await verify(app, s.RECEPTION, passCode(keys, 2, token))).body.outcome).toBe('VALID');
  });

  it('issues exactly one pass at each confirmation path: direct, after leader approval, and reschedule confirmation', async () => {
    const d = await confirmed(app, pool, s, { date: '2027-01-12', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });
    const l = await confirmed(app, pool, s, { date: '2027-01-12', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'CEO' });
    expect((await activePasses(pool, d.id)).filter((x) => x.active)).toHaveLength(1);
    expect((await activePasses(pool, l.id)).filter((x) => x.active)).toHaveLength(1);
    const how = await pool.query(`SELECT entity_id, metadata->>'how' AS how FROM platform.audit_events WHERE action = 'QR_PASS_ISSUED' AND entity_id = ANY($1::uuid[])`, [[d.id, l.id]]);
    expect(how.rows.map((x) => x.how).sort()).toEqual(['CONFIRMATION', 'DIRECT_CONFIRMATION']);
    // reschedule: original revoked (RESCHEDULED), the new booking gets its own pass
    const h = await api(app, l.p.jar).post('/api/v1/booking-holds', { date: '2027-01-13', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01' });
    const n = await api(app, l.p.jar).post(`/api/v1/bookings/${l.ref}/reschedule`, { holdId: h.body.holdId });
    expect((await activePasses(pool, l.id)).filter((x) => x.active)).toHaveLength(1); // still valid while the reschedule is pending
    const childId = (await pool.query('SELECT id FROM booking.bookings WHERE reference_id = $1', [n.body.referenceId])).rows[0].id;
    await A(app, s.admin).post(`/api/v1/admin/bookings/${childId}/route`);
    await A(app, s.CEO).post(`/api/v1/leadership/requests/${childId}/approve`);
    await A(app, s.admin).post(`/api/v1/admin/bookings/${childId}/confirm`, { verified: true });
    expect((await activePasses(pool, l.id)).map((x) => [x.active, x.revoke_reason])).toEqual([[false, 'RESCHEDULED']]);
    expect((await activePasses(pool, childId)).filter((x) => x.active)).toHaveLength(1);
  });

  it('a failed confirmation issues no pass', async () => {
    const r = await request(app, pool, { date: '2027-01-12', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-01', dm: 'NONE' });
    await pool.query(`UPDATE partner.growth_partners SET kyc_status = 'RESUBMITTED_AWAITING_REVIEW' WHERE id = (SELECT growth_partner_id FROM booking.bookings WHERE id = $1)`, [r.id]);
    expect((await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true })).body.error.code).toBe('CONFIRMATION_CHECK_FAILED');
    expect(await activePasses(pool, r.id)).toEqual([]);
    await pool.query(`UPDATE partner.growth_partners SET kyc_status = 'VERIFIED' WHERE id = (SELECT growth_partner_id FROM booking.bookings WHERE id = $1)`, [r.id]);
  });

  it('revokes on partner cancel, Admin cancel and cancelling an original with its pending reschedule; old codes become QR_INVALID', async () => {
    clock.setIst('2027-01-14 09:00');
    const a = await confirmed(app, pool, s, { date: '2027-01-14', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-05', dm: 'NONE' });
    const aLink = (await passOf(app, a.p.jar, a.ref)).body.link;
    await api(app, a.p.jar).post(`/api/v1/bookings/${a.ref}/cancel`);
    expect((await activePasses(pool, a.id))[0]).toMatchObject({ active: false, revoke_reason: 'CANCELLED' });
    const inv = await verify(app, s.admin, aLink);
    expect(inv.body.error).toMatchObject({ code: 'QR_INVALID' });
    expect(inv.body.error.details).toBeUndefined();
    const b = await confirmed(app, pool, s, { date: '2027-01-14', cabinCode: 'CAB-NANDI', slotCode: 'SGK-05', dm: 'NONE' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${b.id}/cancel`, { reasonCode: 'OFFICE_CLOSURE' });
    expect((await activePasses(pool, b.id))[0]).toMatchObject({ active: false, revoke_reason: 'CANCELLED' });
    const c = await confirmed(app, pool, s, { date: '2027-01-14', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-05', dm: 'NONE' });
    const h = await api(app, c.p.jar).post('/api/v1/booking-holds', { date: '2027-01-15', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-05' });
    await api(app, c.p.jar).post(`/api/v1/bookings/${c.ref}/reschedule`, { holdId: h.body.holdId });
    await api(app, c.p.jar).post(`/api/v1/bookings/${c.ref}/cancel`);
    expect((await activePasses(pool, c.id))[0]).toMatchObject({ active: false, revoke_reason: 'CANCELLED' });
    expect(await strayPasses(pool)).toBe(0);
  });

  it('a leader date/time move revokes the pass (QR_NOT_ISSUED with reference and status); re-confirmation issues a NEW pass and the old one is QR_INVALID (Q8)', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-01-18', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03', dm: 'MD' });
    const oldLink = (await passOf(app, r.p.jar, r.ref)).body.link;
    const m = await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/change-slot`, { date: '2027-01-19', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-03' });
    expect(m.body.status).toBe('AWAITING_LEADERSHIP');
    expect((await activePasses(pool, r.id))[0]).toMatchObject({ active: false, revoke_reason: 'SENT_BACK_TO_LEADERSHIP' });
    const ni = await verify(app, s.RECEPTION, oldLink);
    expect(ni.status).toBe(409);
    expect(ni.body.error).toMatchObject({ code: 'QR_NOT_ISSUED', details: { referenceId: r.ref, status: 'AWAITING_LEADERSHIP' } });
    expect(Object.keys(ni.body.error.details).sort()).toEqual(['referenceId', 'status']);
    const pv = await passOf(app, r.p.jar, r.ref);
    expect(pv.body.error).toMatchObject({ code: 'QR_NOT_ISSUED', details: { status: 'AWAITING_LEADERSHIP' } });
    await A(app, s.MD).post(`/api/v1/leadership/requests/${r.id}/approve`);
    await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true });
    const newLink = (await passOf(app, r.p.jar, r.ref)).body.link;
    expect(newLink).not.toBe(oldLink);
    clock.setIst('2027-01-19 12:00');
    expect((await verify(app, s.RECEPTION, newLink)).body.outcome).toBe('VALID');
    const replaced = await verify(app, s.RECEPTION, oldLink);
    expect(replaced.body.error.code).toBe('QR_INVALID');
    expect(replaced.body.error.details).toBeUndefined();
  });

  it('a cabin-only move, a "No specific person" date move and an edit keep the same pass; its window follows the booking', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-01-20', cabinCode: 'CAB-NANDI', slotCode: 'SGK-03', dm: 'CEO' });
    const link = (await passOf(app, r.p.jar, r.ref)).body.link;
    await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/change-slot`, { date: '2027-01-20', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-03' });
    await patch(app, s.admin, `/api/v1/admin/bookings/${r.id}`, { agenda: 'Updated agenda for the land title review and the payment schedule.' });
    expect((await passOf(app, r.p.jar, r.ref)).body.link).toBe(link);
    const n = await confirmed(app, pool, s, { date: '2027-01-20', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-06', dm: 'NONE' });
    const nLink = (await passOf(app, n.p.jar, n.ref)).body.link;
    await A(app, s.admin).post(`/api/v1/admin/bookings/${n.id}/change-slot`, { date: '2027-01-21', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-06' });
    const after = await passOf(app, n.p.jar, n.ref);
    expect(after.body).toMatchObject({ link: nLink, date: '2027-01-21', validFrom: new Date('2027-01-21T00:00:00+05:30').toISOString(), validUntil: new Date('2027-01-21T18:00:00+05:30').toISOString() });
    clock.setIst('2027-01-20 17:30');
    expect((await verify(app, s.admin, nLink)).body.error.code).toBe('QR_EXPIRED'); // the old date no longer counts
  });

  it('the database itself refuses an active pass on a non-Confirmed booking, and a status change that leaves one behind', async () => {
    const pending = await request(app, pool, { date: '2027-01-22', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });
    await expect(pool.query(
      `INSERT INTO booking.qr_passes (booking_id, public_token, issued_by_type, valid_from, valid_until) VALUES ($1, 'x', 'SYSTEM_JOB', now(), now() + interval '1 hour')`,
      [pending.id])).rejects.toThrow(/QR invariant/);
    const c = await confirmed(app, pool, s, { date: '2027-01-22', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'NONE' });
    await expect(pool.query(`UPDATE booking.bookings SET status = 'CANCELLED', cancelled_at = now() WHERE id = $1`, [c.id])).rejects.toThrow(/QR invariant/);
    expect((await statusOf(pool, c.id)).status).toBe('CONFIRMED');
    await expect(pool.query(`INSERT INTO booking.qr_passes (booking_id, public_token, issued_by_type, valid_from, valid_until) VALUES ($1, 'y', 'SYSTEM_JOB', now(), now() + interval '1 hour')`, [c.id]))
      .rejects.toThrow(/ux_qr_passes_one_active/);
    await expect(pool.query(`DELETE FROM booking.qr_passes WHERE booking_id = $1`, [c.id])).resolves.toBeDefined(); // test owner role
  });

  it('validity is the meeting day in IST: from 00:00 IST to the end of the slot (Q1)', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-01-25', cabinCode: 'CAB-SURYA', slotCode: 'SGK-04', dm: 'NONE' }); // 15:00–16:00
    const link = (await passOf(app, r.p.jar, r.ref)).body.link;
    clock.t = new Date('2027-01-24T18:29:59Z'); // 23:59:59 IST the day before (already 24 Jan evening in UTC)
    const early = await verify(app, s.RECEPTION, link);
    expect(early.status).toBe(410);
    expect(early.body.error).toMatchObject({ code: 'QR_EXPIRED', details: { referenceId: r.ref, meetingDate: '2027-01-25' } });
    // the QR_EXPIRED contract is exact: only the fields the approved screen needs
    expect(early.body.error.details).toEqual({ referenceId: r.ref, meetingDate: '2027-01-25', validUntil: new Date('2027-01-25T16:00:00+05:30').toISOString() });
    clock.t = new Date('2027-01-24T18:30:00Z'); // 00:00 IST on the meeting day
    expect((await verify(app, s.RECEPTION, link)).body.outcome).toBe('VALID');
    clock.setIst('2027-01-25 15:59');
    expect((await verify(app, s.RECEPTION, link)).body.outcome).toBe('VALID');
    clock.setIst('2027-01-25 16:00');
    expect((await verify(app, s.RECEPTION, link)).body.error.code).toBe('QR_EXPIRED');
  });

  it('VALID returns exactly the approved fields — no mobiles, KYC or GP ID — and changes nothing', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-01-26', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'NONE' });
    const link = (await passOf(app, r.p.jar, r.ref)).body.link;
    const before = await pool.query('SELECT status, version FROM booking.bookings WHERE id = $1', [r.id]);
    clock.setIst('2027-01-26 10:45');
    const v = await verify(app, s.RECEPTION, link);
    expect(Object.keys(v.body.booking).sort()).toEqual(['cabin', 'date', 'guests', 'partnerName', 'referenceId', 'slot', 'status']);
    expect(v.body.booking).toMatchObject({ referenceId: r.ref, status: 'CONFIRMED', cabin: { code: 'CAB-LOTUS', name: 'LOTUS' }, slot: { code: 'SGK-02' } });
    expect(JSON.stringify(v.body)).not.toMatch(/\+91|SGP-GP-|kyc/i);
    expect((await pool.query('SELECT status, version FROM booking.bookings WHERE id = $1', [r.id])).rows).toEqual(before.rows);
  });

  it('only Admin and Reception verify; only the owner sees the pass; partners never see a pass for a non-Confirmed booking', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-01-27', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'NONE' });
    const link = (await passOf(app, r.p.jar, r.ref)).body.link;
    for (const jar of [s.MD, s.CEO, s.BDM, r.p.jar]) expect((await verify(app, jar, link)).status).toBe(403);
    expect((await require('supertest')(app.getHttpServer()).post('/api/v1/reception/qr/verify').send({ qrPayload: link })).status).toBe(401);
    const other = await require('./booking-helpers').activePartner(app, pool);
    expect((await passOf(app, other.jar, r.ref)).status).toBe(404);
    expect((await api(app, s.admin).get(`/api/v1/bookings/${r.ref}/qr-pass`)).status).toBe(403);
    const pend = await request(app, pool, { date: '2027-01-27', cabinCode: 'CAB-NANDI', slotCode: 'SGK-02', dm: 'NONE' });
    expect((await passOf(app, pend.p.jar, pend.ref)).body.error).toMatchObject({ code: 'QR_NOT_ISSUED', details: { status: 'UNDER_REVIEW' } });
    const adminView = await A(app, s.admin).get(`/api/v1/admin/bookings/${r.id}`);
    expect(adminView.body.qrPass).toMatchObject({ active: true, revokedAt: null });
    expect(JSON.stringify(adminView.body)).not.toContain(link.split('.')[1]);
    expect((await api(app, r.p.jar).get(`/api/v1/bookings/${r.ref}`)).body.hasQrPass).toBe(true);
  });

  it('records issue, revoke, verify and failed verify — and never the token', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-01-28', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'NONE' });
    const link: string = (await passOf(app, r.p.jar, r.ref)).body.link;
    const token = link.split('/p/')[1].split('.')[1];
    clock.setIst('2027-01-28 10:30');
    await verify(app, s.RECEPTION, link);
    await verify(app, s.RECEPTION, 'garbage');
    await api(app, r.p.jar).post(`/api/v1/bookings/${r.ref}/cancel`).catch(() => undefined);
    clock.setIst('2027-01-05 09:00');
    await api(app, r.p.jar).post(`/api/v1/bookings/${r.ref}/cancel`);
    const acts = (await pool.query(`SELECT action, category FROM platform.audit_events WHERE entity_id = $1 AND action LIKE 'QR_%' ORDER BY id`, [r.id])).rows;
    expect(acts).toEqual([
      { action: 'QR_PASS_ISSUED', category: 'BUSINESS' }, { action: 'QR_VERIFIED', category: 'BUSINESS' }, { action: 'QR_PASS_REVOKED', category: 'BUSINESS' },
    ]);
    expect((await pool.query(`SELECT count(*)::int AS n FROM platform.audit_events WHERE action = 'QR_VERIFY_FAILED' AND metadata->>'reason' = 'MALFORMED_OR_BAD_SIGNATURE'`)).rows[0].n).toBeGreaterThan(0);
    const leak = await pool.query(`SELECT count(*)::int AS n FROM platform.audit_events WHERE coalesce(metadata::text, '') || coalesce(before_state::text, '') || coalesce(after_state::text, '') LIKE '%' || $1 || '%'`, [token]);
    expect(leak.rows[0].n).toBe(0);
  });

  it('backfill issues passes only for upcoming Confirmed bookings without one; running it again issues nothing', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-01-29', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-02', dm: 'NONE' });
    // simulate a booking confirmed before Phase 8: no active pass
    await pool.query(`UPDATE booking.qr_passes SET active = false, revoked_at = now(), revoke_reason = 'TEST_PRE_PHASE8' WHERE booking_id = $1`, [r.id]);
    const svc = app.get(QrPassService);
    const first = await svc.backfill();
    expect(first.issued).toBeGreaterThanOrEqual(1);
    expect((await activePasses(pool, r.id)).filter((x) => x.active)).toHaveLength(1);
    expect((await svc.backfill()).issued).toBe(0);
    const how = await pool.query(`SELECT actor_type, metadata->>'how' AS how FROM platform.audit_events WHERE action = 'QR_PASS_ISSUED' AND entity_id = $1 ORDER BY id DESC LIMIT 1`, [r.id]);
    expect(how.rows[0]).toEqual({ actor_type: 'SYSTEM_JOB', how: 'BACKFILL' });
    expect(await strayPasses(pool)).toBe(0);
    expect(await doubleActive(pool)).toBe(0);
  });
});
