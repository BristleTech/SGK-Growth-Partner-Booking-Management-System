import { INestApplication } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { activePartner } from './booking-helpers';
import { JPEG, PNG } from './fixtures';
import { Jar, cookieHeader, createStaff, createTestApp, loginStaff } from './helpers';
import { testPool } from './test-db';

/**
 * GP PRM Phase 2 — the GPL land-deal form and its review (PRM screen designs): drafts, uploads with camera time and
 * GPS, submission with a GPL-#### ID, "This project already exists", owner KYC Verify / Reject, internal review,
 * the 4-item legal checklist, request changes → resubmit (same ID), reject, withdraw and deleting a draft.
 */
jest.setTimeout(60_000);

/** A PDF with unique content, so two tests never share a land document by accident. */
const uniquePdf = () => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from(randomBytes(16).toString('hex')), Buffer.from('\n%%EOF\n')]);

describe('GP PRM Phase 2 — GPL form and review', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  let md: Jar;
  let legal: Jar;
  const http = () => request(app.getHttpServer());
  const as = (jar: Jar) => ({
    get: (u: string) => http().get(u).set('Cookie', cookieHeader(jar)),
    post: (u: string, b: object = {}) => http().post(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    patch: (u: string, b: object = {}) => http().patch(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    put: (u: string, b: object = {}) => http().put(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '').send(b),
    del: (u: string) => http().delete(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? ''),
    upload: (u: string, fields: Record<string, string>, buf: Buffer, name: string) => {
      let r = http().post(u).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '');
      for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
      return r.attach('file', buf, name);
    },
  });

  const LAND = {
    title: 'Devanahalli 4 acre plot', sizeValue: 4, sizeUnit: 'ACRES', askingPrice: 27000000, govtValue: 21000000,
    latitude: 13.2437, longitude: 77.7172, address: 'Near Devanahalli bus stand, Bengaluru Rural',
    ownerName: 'Ramesh Gowda', ownerMobile: '9845012345', ownerGender: 'MALE', ownerPanNumber: 'abcde1234f', ownerEmail: 'ramesh@example.com', ownerConsent: true,
  };
  let surveyN = 0;
  const survey = () => `Sy. No. ${Date.now() % 100000}/${++surveyN}A`;

  /** A complete GPL draft (all fields and files); returns its id and the land document's content. */
  async function fullDraft(gp: Jar, extra: Record<string, unknown> = {}) {
    const c = await as(gp).post('/api/v1/prm/gpl', { title: LAND.title });
    expect(c.status).toBe(201);
    const id = c.body.id as string;
    expect((await as(gp).patch(`/api/v1/prm/gpl/${id}`, { ...LAND, surveyDetails: survey(), ...extra })).status).toBe(200);
    const doc = uniquePdf();
    const up = (kind: string, buf: Buffer, name: string, f: Record<string, string> = {}) => as(gp).upload(`/api/v1/prm/gpl/${id}/files`, { kind, ...f }, buf, name);
    expect((await up('LAND_DOCUMENT', doc, 'rtc.pdf')).status).toBe(201);
    expect((await up('OWNER_PHOTO', JPEG, 'owner.jpg')).status).toBe(201);
    expect((await up('OWNER_AADHAAR', uniquePdf(), 'aadhaar.pdf', { aadhaarLast4: '4821' })).status).toBe(201);
    expect((await up('OWNER_PAN', PNG, 'pan.png')).status).toBe(201);
    const gps = { capturedAt: new Date().toISOString(), latitude: '13.2440', longitude: '77.7175', accuracyM: '8', isLive: 'true' };
    expect((await up('SITE_PHOTO', JPEG, 'site.jpg', gps)).status).toBe(201);
    expect((await up('SELFIE', JPEG, 'selfie.jpg', gps)).status).toBe(201);
    return { id, doc };
  }
  const DECLARE = { declareTrue: true, declareVisited: true };

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    const a = await createStaff(pool, 'ADMIN');
    admin = await loginStaff(app, a.email);
    md = await loginStaff(app, (await createStaff(pool, 'MD')).email);
    const l = await createStaff(pool, 'LEGAL');
    await pool.query(
      `INSERT INTO identity.staff_user_permissions (staff_user_id, permission_id, granted_by) SELECT $1, id, $2 FROM identity.permissions WHERE code = 'prm.legal.checklist'`, [l.id, a.id],
    );
    legal = await loginStaff(app, l.email);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('a draft saves any part of the form; submit lists what is missing; a complete form gets a GPL ID and shows in the queue', async () => {
    const gp = (await activePartner(app, pool)).jar;
    const opts = await as(gp).get('/api/v1/prm/gpl/form-options');
    expect(opts.status).toBe(200);
    expect(opts.body).toMatchObject({ landDocMaxFiles: 10, landDocMaxBytes: 20 * 1024 * 1024 });

    const c = await as(gp).post('/api/v1/prm/gpl', { title: 'Half-filled plot', sizeUnit: 'ACRES' });
    expect(c.status).toBe(201);
    const bad = await as(gp).patch(`/api/v1/prm/gpl/${c.body.id}`, { ownerMobile: '12345', ownerPanNumber: 'X', askingPrice: -5, sizeUnit: 'MILES' });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.error.details.fields).sort()).toEqual(['askingPrice', 'ownerMobile', 'ownerPanNumber', 'sizeUnit']);
    const miss = await as(gp).post(`/api/v1/prm/gpl/${c.body.id}/submit`, {});
    expect(miss.status).toBe(400);
    expect(miss.body.error.details.fields).toMatchObject({
      askingPrice: expect.any(String), ownerEmail: expect.any(String), 'files.LAND_DOCUMENT': expect.any(String), 'files.SELFIE': expect.any(String), declareTrue: expect.any(String),
    });
    // The draft is the partner's own: staff cannot open it.
    expect((await as(admin).get(`/api/v1/prm/admin/deals/${c.body.id}`)).status).toBe(404);

    const { id } = await fullDraft(gp);
    const sent = await as(gp).post(`/api/v1/prm/gpl/${id}/submit`, DECLARE);
    expect(sent.status).toBe(200);
    expect(sent.body.dealCode).toMatch(/^GPL-\d{4,}$/);
    expect(sent.body.status).toBe('SUBMITTED');
    // Once sent, the form is locked and the partner no longer gets the Aadhaar image (masked card only).
    expect((await as(gp).patch(`/api/v1/prm/gpl/${id}`, { title: 'x' })).status).toBe(409);
    const mine = await as(gp).get(`/api/v1/prm/deals/${id}`);
    expect(mine.body).toMatchObject({ status: 'SUBMITTED', group: 'IN_REVIEW', editable: false, canWithdraw: true, commission: { ratePercent: 3, amount: 810000 } });
    expect(mine.body.owner.panNumber).toBe('ABCDE1234F');
    const aad = mine.body.files.find((f: { kind: string }) => f.kind === 'OWNER_AADHAAR');
    expect(aad).toMatchObject({ aadhaarLast4: '4821', canOpen: false });
    expect((await as(gp).get(`/api/v1/prm/files/${aad.id}/url`)).status).toBe(403);

    const q = await as(admin).get('/api/v1/prm/admin/queue?chip=SUBMITTED');
    const row = q.body.items.find((r: { id: string }) => r.id === id);
    expect(row).toMatchObject({ dealCode: sent.body.dealCode, value: 27000000, status: 'SUBMITTED' });
    expect(q.body.tiles.pipelineValue).toBeGreaterThanOrEqual(27000000);
    const audit = await pool.query(`SELECT action FROM platform.audit_events WHERE entity_id = $1 ORDER BY id`, [id]);
    expect(audit.rows.map((r) => r.action)).toContain('PRM_GPL_SUBMITTED');
  });

  it('uploads: wrong type refused, land documents capped at 10, a new owner photo replaces the old, files of a draft can be removed', async () => {
    const gp = (await activePartner(app, pool)).jar;
    const id = (await as(gp).post('/api/v1/prm/gpl', { title: 'Upload checks' })).body.id;
    const up = (kind: string, buf: Buffer, name: string, f: Record<string, string> = {}) => as(gp).upload(`/api/v1/prm/gpl/${id}/files`, { kind, ...f }, buf, name);
    expect((await up('OWNER_PHOTO', uniquePdf(), 'owner.pdf')).body.error.code).toBe('FILE_INVALID');
    expect((await up('OWNER_AADHAAR', uniquePdf(), 'a.pdf')).status).toBe(400); // last 4 digits required
    expect((await up('SITE_PHOTO', JPEG, 's.jpg', { latitude: '13.1' })).status).toBe(400); // half a GPS fix
    expect((await up('RECEIPT', uniquePdf(), 'r.pdf')).status).toBe(400); // not a partner kind
    for (let i = 0; i < 10; i++) expect((await up('LAND_DOCUMENT', uniquePdf(), `d${i}.pdf`)).status).toBe(201);
    expect((await up('LAND_DOCUMENT', uniquePdf(), 'd11.pdf')).status).toBe(400);
    const a = await up('OWNER_PHOTO', JPEG, 'one.jpg');
    const b = await up('OWNER_PHOTO', PNG, 'two.png');
    let d = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body;
    expect(d.files.filter((f: { kind: string }) => f.kind === 'OWNER_PHOTO').map((f: { id: string }) => f.id)).toEqual([b.body.id]);
    expect((await as(gp).del(`/api/v1/prm/gpl/${id}/files/${a.body.id}`)).status).toBe(404); // already replaced
    expect((await as(gp).del(`/api/v1/prm/gpl/${id}/files/${b.body.id}`)).status).toBe(204);
    d = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body;
    expect(d.files.filter((f: { kind: string }) => f.kind === 'LAND_DOCUMENT')).toHaveLength(10);
    // The partner may still open their own Aadhaar while the deal is a draft.
    await up('OWNER_AADHAAR', uniquePdf(), 'a.pdf', { aadhaarLast4: '1111' });
    d = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body;
    expect(d.files.find((f: { kind: string }) => f.kind === 'OWNER_AADHAAR').canOpen).toBe(true);
  });

  it('another partner cannot see, edit or upload to a draft that is not theirs', async () => {
    const owner = (await activePartner(app, pool)).jar;
    const other = (await activePartner(app, pool)).jar;
    const id = (await as(owner).post('/api/v1/prm/gpl', { title: 'Private draft' })).body.id;
    expect((await as(other).get(`/api/v1/prm/deals/${id}`)).status).toBe(404);
    expect((await as(other).patch(`/api/v1/prm/gpl/${id}`, { title: 'mine now' })).status).toBe(404);
    expect((await as(other).upload(`/api/v1/prm/gpl/${id}/files`, { kind: 'LAND_DOCUMENT' }, uniquePdf(), 'x.pdf')).status).toBe(404);
    expect((await as(other).del(`/api/v1/prm/gpl/${id}`)).status).toBe(404);
  });

  it('"This project already exists": the same land document, or the same survey details near the same pin, is blocked; the partner is not told who', async () => {
    const first = (await activePartner(app, pool)).jar;
    const second = (await activePartner(app, pool)).jar;
    const a = await fullDraft(first);
    expect((await as(first).post(`/api/v1/prm/gpl/${a.id}/submit`, DECLARE)).status).toBe(200);

    // Same land document content.
    const b = await fullDraft(second);
    await as(second).upload(`/api/v1/prm/gpl/${b.id}/files`, { kind: 'LAND_DOCUMENT' }, a.doc, 'copy.pdf');
    const dup = await as(second).post(`/api/v1/prm/gpl/${b.id}/submit`, DECLARE);
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatchObject({ code: 'PRM_DUPLICATE_PROJECT', message: 'This project already exists.', details: { matched: ['LAND_DOCUMENT'] } });
    expect(JSON.stringify(dup.body)).not.toMatch(/GPL-|Test Partner/);
    expect((await as(second).get(`/api/v1/prm/deals/${b.id}`)).body.status).toBe('DRAFT');

    // Same survey details written differently, pin 50 m away.
    const s = (await pool.query(`SELECT survey_details FROM prm.gpl_details WHERE deal_id = $1`, [a.id])).rows[0].survey_details as string;
    const c = await fullDraft(second, { surveyDetails: s.toUpperCase().replace(/\./g, ' '), latitude: 13.2441, longitude: 77.7172 });
    const dup2 = await as(second).post(`/api/v1/prm/gpl/${c.id}/submit`, DECLARE);
    expect(dup2.body.error.details.matched).toEqual(['SURVEY_AND_LOCATION']);
    // Same survey number but far away is a different land.
    const far = await fullDraft(second, { surveyDetails: s, latitude: 12.9, longitude: 77.5 });
    expect((await as(second).post(`/api/v1/prm/gpl/${far.id}/submit`, DECLARE)).status).toBe(200);

    const logged = await pool.query(`SELECT metadata FROM platform.audit_events WHERE action = 'PRM_DUPLICATE_BLOCKED' AND entity_id = $1`, [b.id]);
    expect(logged.rows[0].metadata.matches[0].dealId).toBe(a.id);
    // Staff see which deal it matched.
    const staffView = await as(admin).get(`/api/v1/prm/admin/deals/${far.id}`);
    expect(staffView.body.duplicates).toEqual([]);

    // The blocked draft can be deleted, with its files.
    expect((await as(second).del(`/api/v1/prm/gpl/${b.id}`)).status).toBe(204);
    expect((await pool.query('SELECT count(*) AS n FROM prm.files WHERE deal_id = $1', [b.id])).rows[0].n).toBe('0');
    expect((await as(second).get(`/api/v1/prm/deals/${b.id}`)).status).toBe(404);
  });

  it('review: KYC verify / reject, request changes → resubmit (same ID), internal approve → legal 4/4 → awaiting final approval', async () => {
    const gp = (await activePartner(app, pool)).jar;
    const { id } = await fullDraft(gp);
    const code = (await as(gp).post(`/api/v1/prm/gpl/${id}/submit`, DECLARE)).body.dealCode;
    const base = `/api/v1/prm/admin/deals/${id}`;

    // MD sees the deal read-only, with the Aadhaar masked; no actions.
    const mdView = await as(md).get(base);
    expect(mdView.status).toBe(200);
    expect(mdView.body.can).toEqual({ verifyKyc: false, internalDecision: false, legal: false, setPrice: false, coordinate: false });
    const aad = mdView.body.files.find((f: { kind: string }) => f.kind === 'OWNER_AADHAAR');
    expect(aad).toMatchObject({ aadhaarLast4: '4821', canOpen: false });
    expect((await as(md).post(`${base}/kyc`, { item: 'PHOTO', decision: 'VERIFY' })).status).toBe(403);
    expect((await as(md).post(`${base}/internal-decision`, { decision: 'REJECT', comment: 'x' })).status).toBe(403);
    // Admin (Verify KYC) can open the full Aadhaar; the opening is logged.
    expect((await as(admin).get(`/api/v1/prm/files/${aad.id}/url`)).status).toBe(200);

    // Site photo: distance from the map pin.
    const adminView = (await as(admin).get(base)).body;
    expect(adminView.files.find((f: { kind: string }) => f.kind === 'SITE_PHOTO')).toMatchObject({ isLive: true, distanceFromPinM: expect.any(Number) });
    expect(adminView.can).toEqual({ verifyKyc: true, internalDecision: true, legal: false, setPrice: false, coordinate: true });

    // Approving before KYC is verified is refused; a rejection needs a reason.
    expect((await as(admin).post(`${base}/internal-decision`, { decision: 'APPROVE', comment: 'ok' })).status).toBe(400);
    expect((await as(admin).post(`${base}/kyc`, { item: 'PAN', decision: 'REJECT' })).status).toBe(400);
    const rej = await as(admin).post(`${base}/kyc`, { item: 'PAN', decision: 'REJECT', note: 'PAN photo is blurred' });
    expect(rej.body).toEqual({ item: 'PAN', status: 'REJECTED', dealStatus: 'INTERNAL_REVIEW' });
    // Comment is required for every decision.
    expect((await as(admin).post(`${base}/internal-decision`, { decision: 'CHANGES' })).status).toBe(400);
    const ch = await http().post(`${base}/internal-decision`).set('Cookie', cookieHeader(admin)).set('X-CSRF-Token', admin.sgk_csrf)
      .field('decision', 'CHANGES').field('comment', 'Please upload a clear PAN card of the owner.').attach('attachment', PNG, 'marked.png');
    expect(ch.status).toBe(200);
    expect(ch.body.status).toBe('CHANGES_REQUESTED');

    // The partner sees the banner with the comment and the attachment, fixes the PAN and resubmits with the same ID.
    let mine = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body;
    expect(mine).toMatchObject({ status: 'CHANGES_REQUESTED', group: 'ACTION_NEEDED', editable: true, changeRequest: { comment: 'Please upload a clear PAN card of the owner.' } });
    expect((await as(gp).get(`/api/v1/prm/files/${mine.changeRequest.attachmentId}/url`)).status).toBe(200);
    expect(mine.kyc.PAN).toMatchObject({ status: 'REJECTED', note: 'PAN photo is blurred' });
    await as(gp).upload(`/api/v1/prm/gpl/${id}/files`, { kind: 'OWNER_PAN' }, JPEG, 'pan-clear.jpg');
    const re = await as(gp).post(`/api/v1/prm/gpl/${id}/submit`, DECLARE);
    expect(re.body).toEqual({ id, dealCode: code, status: 'RESUBMITTED' });
    mine = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body;
    expect(mine.kyc.PAN.status).toBe('PENDING'); // the new file needs a fresh check

    for (const item of ['PHOTO', 'AADHAAR', 'PAN']) expect((await as(admin).post(`${base}/kyc`, { item, decision: 'VERIFY' })).status).toBe(200);
    const ok = await as(admin).post(`${base}/internal-decision`, { decision: 'APPROVE', comment: 'Land and owner details are in order.' });
    expect(ok.body.status).toBe('LEGAL_REVIEW');

    // Legal: Legal-only staff can save the checklist but not decide internal review.
    expect((await as(legal).post(`${base}/internal-decision`, { decision: 'REJECT', comment: 'x' })).status).toBe(403);
    expect((await as(legal).get(base)).body.can).toEqual({ verifyKyc: false, internalDecision: false, legal: true, setPrice: false, coordinate: false });
    expect((await as(legal).put(`${base}/legal`, { items: { TITLE_CLEAR: { verified: true }, NO_ENCUMBRANCE: { verified: true } }, note: 'EC for 30 years seen' })).body)
      .toEqual({ verifiedCount: 2, total: 4 });
    expect((await as(legal).post(`${base}/legal-decision`, { decision: 'FINAL_APPROVAL' })).status).toBe(400); // 2 of 4
    // Legal asks for changes; the partner resubmits without touching the owner KYC: the deal goes straight back to Legal
    // with the checklist as it was, and Legal is told "Changes done".
    const legalCh = await http().post(`${base}/legal-decision`).set('Cookie', cookieHeader(legal)).set('X-CSRF-Token', legal.sgk_csrf)
      .field('decision', 'CHANGES').field('comment', 'Please add the 1985 sale deed.');
    expect(legalCh.body.status).toBe('CHANGES_REQUESTED');
    await as(gp).upload(`/api/v1/prm/gpl/${id}/files`, { kind: 'LAND_DOCUMENT', docType: 'SALE_DEED' }, uniquePdf(), 'sale-deed-1985.pdf');
    const back = await as(gp).post(`/api/v1/prm/gpl/${id}/submit`, DECLARE);
    expect(back.body).toEqual({ id, dealCode: code, status: 'LEGAL_REVIEW' });
    const atLegal = (await as(legal).get(base)).body;
    expect(atLegal.legal.filter((l: { verified: boolean }) => l.verified)).toHaveLength(2);
    expect(atLegal.files.find((f: { name: string }) => f.name === 'sale-deed-1985.pdf')).toMatchObject({ docType: 'SALE_DEED' });
    const toldLegal = await pool.query(`SELECT 1 FROM platform.notifications WHERE prm_deal_id = $1 AND recipient_type = 'STAFF' AND rendered_title LIKE '%Changes done: back with Legal%'`, [id]);
    expect(toldLegal.rowCount).toBeGreaterThan(0);
    expect((await as(legal).post(`${base}/comments`, { comment: 'Please share the 1985 sale deed if available.' })).status).toBe(201);
    await as(legal).put(`${base}/legal`, { items: { LAND_USE: { verified: true, note: 'Agricultural' }, OWNER_IDENTITY: { verified: true } } });
    const fin = await as(legal).post(`${base}/legal-decision`, { decision: 'FINAL_APPROVAL' });
    expect(fin.body.status).toBe('AWAITING_FINAL_APPROVAL');

    const staff = (await as(admin).get(base)).body;
    expect(staff.readiness).toEqual({ internalApproved: true, kycVerified: true, legalComplete: true, noDuplicate: true });
    expect(staff.legal.every((l: { verified: boolean; checkedBy: string }) => l.verified && l.checkedBy)).toBe(true);
    expect(staff.legalNote).toBe('EC for 30 years seen');
    expect(staff.history.map((h: { event: string }) => h.event)).toEqual(expect.arrayContaining([
      'SUBMITTED', 'REVIEW_STARTED', 'KYC_REJECTED', 'CHANGES_REQUESTED', 'RESUBMITTED', 'KYC_VERIFIED', 'INTERNAL_APPROVED', 'LEGAL_COMMENT', 'SENT_FOR_FINAL_APPROVAL',
    ]));
    // The partner's timeline shows SGK's messages but not the internal KYC notes or the hand-over to final approval.
    mine = (await as(gp).get(`/api/v1/prm/deals/${id}`)).body;
    const events = mine.timeline.map((t: { event: string }) => t.event);
    expect(events).toContain('LEGAL_COMMENT');
    expect(events).not.toContain('KYC_VERIFIED');
    expect(events).not.toContain('SENT_FOR_FINAL_APPROVAL');
    expect(mine.group).toBe('IN_REVIEW');
    expect(mine.legal.every((l: { verified: boolean }) => l.verified)).toBe(true);
    const ov = (await as(gp).get('/api/v1/prm/me')).body;
    expect(ov.updates[0]).toMatchObject({ dealCode: code, text: 'New comment from SGK Legal' });

    const actions = (await pool.query(`SELECT action FROM platform.audit_events WHERE entity_id = $1`, [id])).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining([
      'PRM_OWNER_KYC_CHECKED', 'PRM_CHANGES_REQUESTED', 'PRM_GPL_RESUBMITTED', 'PRM_INTERNAL_APPROVED', 'PRM_LEGAL_CHECKLIST_SAVED', 'PRM_LEGAL_COMMENT', 'PRM_SENT_FOR_FINAL_APPROVAL',
    ]));
  });

  it('reject is final; the partner can withdraw before the go-ahead; per-deal WhatsApp toggle', async () => {
    const gp = (await activePartner(app, pool)).jar;
    const a = await fullDraft(gp);
    await as(gp).post(`/api/v1/prm/gpl/${a.id}/submit`, DECLARE);
    expect((await as(admin).post(`/api/v1/prm/admin/deals/${a.id}/internal-decision`, { decision: 'REJECT', comment: 'The owner does not hold clear title.' })).body.status).toBe('REJECTED');
    const r = (await as(gp).get(`/api/v1/prm/deals/${a.id}`)).body;
    expect(r).toMatchObject({ status: 'REJECTED', group: 'NOT_APPROVED', canWithdraw: false, editable: false });
    expect(r.timeline.slice(-1)[0]).toMatchObject({ event: 'REJECTED', comment: 'The owner does not hold clear title.', by: 'SGK' });
    expect((await as(admin).post(`/api/v1/prm/admin/deals/${a.id}/kyc`, { item: 'PHOTO', decision: 'VERIFY' })).status).toBe(409);

    // A rejected deal no longer blocks the same land.
    const again = await fullDraft(gp);
    await as(gp).upload(`/api/v1/prm/gpl/${again.id}/files`, { kind: 'LAND_DOCUMENT' }, a.doc, 'same.pdf');
    expect((await as(gp).post(`/api/v1/prm/gpl/${again.id}/submit`, DECLARE)).status).toBe(200);

    expect((await as(gp).post(`/api/v1/prm/deals/${again.id}/whatsapp`, { on: false })).body).toEqual({ whatsappUpdates: false });
    const w = await as(gp).post(`/api/v1/prm/deals/${again.id}/withdraw`, { reason: 'Owner sold to someone else' });
    expect(w.body.status).toBe('WITHDRAWN');
    expect((await as(gp).post(`/api/v1/prm/deals/${again.id}/withdraw`, {})).status).toBe(409);
    // A sent deal cannot be deleted.
    expect((await as(gp).del(`/api/v1/prm/gpl/${again.id}`)).status).toBe(409);
  });
});
