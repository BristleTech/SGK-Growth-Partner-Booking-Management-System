import { INestApplication } from '@nestjs/common';
import { PDFDocument } from 'pdf-lib';
import { Pool } from 'pg';
import sharp from 'sharp';
import { AuditService } from '../src/audit/audit.service';
import { IrmMediaProcessor } from '../src/irm/irm-media.processor';
import { IrmPayoutsService } from '../src/irm/irm-payouts.service';
import { fyOf, statementTotals } from '../src/irm/irm-pdf';
import { IrmJobsService } from '../src/jobs/irm-jobs.service';
import { Jar, cookieHeader, createStaff, createTestApp, loginStaff } from './helpers';
import { TODAY, dayOffset, irmKit, person, realPdf } from './irm-helpers';
import { testPool } from './test-db';

/**
 * IRM Phase 4 — materials, reminders, statements (PRD §8 Phase 4):
 *  - a material arrival reaches investors without supplier, invoice or price, only with its live site photo;
 *  - each reminder in BR-PAY-04 and BR-RET-06 fires once on its day (fake clock), with a Growth Partner copy;
 *  - the Monday Accounts list, approval alerts, the bank-needed notice and chunk clean-up run once;
 *  - "Remind now" in Collections; payout advice and financial-year statement as PDF with correct totals.
 */
jest.setTimeout(240_000);

const INSIDE = { latitude: 13.247, longitude: 77.7123, accuracyM: 8 };
const photo = async () => sharp({ create: { width: 700 + Math.floor(Math.random() * 300), height: 500, channels: 3, background: { r: Math.floor(Math.random() * 255), g: 90, b: Math.floor(Math.random() * 255) } } }).jpeg().toBuffer();
/** 09:30 IST on a day. */
const at = (day: string, hhmm = '04:00') => new Date(`${day}T${hhmm}:00Z`);

describe('IRM Phase 4 — materials, reminders, statements', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  const kit = irmKit(() => app, () => pool);
  const { as, http } = kit;
  let pid = '';
  let gid = '';
  let gpId = '';
  let investorId = '';
  let holdingId = '';
  let investorJar: Jar;
  let otherJar: Jar;
  let adminStaffId = '';

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    const a = await createStaff(pool, 'ADMIN');
    adminStaffId = a.id;
    admin = await loginStaff(app, a.email);
    pid = await kit.project(admin);
    await kit.setUp(admin, pid, 'Plotted development');
    const ravi = person('Ravi Material', 100);
    const inv = await kit.investment(admin, pid, 1000000, [ravi]);
    gid = inv.gid; gpId = inv.gp.id; investorId = inv.holdings[0].investor_id; holdingId = inv.holdings[0].id;
    investorJar = await kit.investorLogin(ravi.mobile);
    const other = person('Other Investor', 100);
    const pid2 = await kit.project(admin);
    await kit.investment(admin, pid2, 500000, [other]);
    otherJar = await kit.investorLogin(other.mobile);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  async function uploadPhoto(materialId: string, where: Partial<typeof INSIDE> = {}): Promise<any> {
    const body = await photo();
    const init = await as(admin).post(`/api/v1/irm/admin/materials/${materialId}/media`, {
      mimeType: 'image/jpeg', sizeBytes: body.length, ...INSIDE, ...where, capturedAt: new Date().toISOString(), clientNow: new Date().toISOString(),
    });
    if (init.status !== 201) return init;
    const r = await http().put(`/api/v1/irm/admin/media/${init.body.mediaId}/chunks/0`).set('Cookie', cookieHeader(admin)).set('X-CSRF-Token', admin.sgk_csrf ?? '').attach('chunk', body, 'part');
    expect(r.status).toBe(200);
    const done = await as(admin).post(`/api/v1/irm/admin/media/${init.body.mediaId}/complete`);
    (done as any).mediaId = init.body.mediaId;
    return done;
  }

  it('a material arrival reaches investors without supplier, invoice or note, once its site photo is stamped', async () => {
    const opts = await as(admin).get('/api/v1/irm/admin/material-options');
    expect(opts.body.materials).toContain('Cement');
    expect(opts.body.units).toContain('bags');
    const bad = await as(admin).post('/api/v1/irm/admin/materials', { projectId: pid, material: 'Gold', quantity: '0', unit: 'kg', arrivedOn: dayOffset(1) });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.error.details.fields).sort()).toEqual(['arrivedOn', 'invoice', 'material', 'quantity', 'supplier']);

    const made = await as(admin).upload('/api/v1/irm/admin/materials', { projectId: pid, material: 'Cement', quantity: '400', unit: 'bags', supplier: 'Ultra Secret Traders', arrivedOn: TODAY, note: 'Rate 380 per bag' }, await realPdf(), 'challan.pdf', 'invoice');
    expect(made.status).toBe(201);
    const id = made.body.id;
    // Not shown before it has a site photo.
    expect((await as(investorJar).get(`/api/v1/investor/projects/${gid}/materials`)).body).toMatchObject({ arrivals: [], summary: { thisMonth: 0, totals: [] } });
    // The photo must be taken inside the site; no exception for materials.
    const outside = await uploadPhoto(id, { latitude: 13.3, longitude: 77.71 });
    expect(outside.status).toBe(400);
    expect(outside.body.error.details.reason).toBe('OUTSIDE_SITE');
    const ok = await uploadPhoto(id);
    expect(ok.status).toBe(200);
    await app.get(IrmMediaProcessor).idle();

    const staff = await as(admin).get(`/api/v1/irm/admin/projects/${pid}/materials`);
    expect(staff.body.arrivals[0]).toMatchObject({ material: 'Cement', quantity: 400, unit: 'bags', supplier: 'Ultra Secret Traders', hasInvoice: true });
    expect(staff.body.arrivals[0].photos[0]).toMatchObject({ processing: 'DONE', stamped: true });
    expect((await as(admin).get(`/api/v1/irm/admin/materials/${id}/invoice`)).body.url).toMatch(/\/api\/v1\/files\//);

    const seen = await as(investorJar).get(`/api/v1/investor/projects/${gid}/materials`);
    expect(seen.body.arrivals).toEqual([{ id, material: 'Cement', quantity: 400, unit: 'bags', arrivedOn: TODAY, milestoneName: null, photos: [{ id: ok.mediaId, capturedAt: expect.any(String) }] }]);
    expect(seen.body.summary).toEqual({ thisMonth: 1, totals: [{ material: 'Cement', unit: 'bags', quantity: 400 }] });
    const text = JSON.stringify(seen.body);
    expect(text).not.toMatch(/Ultra Secret|380|challan|invoice|supplier|note/i);
    expect((await as(investorJar).get(`/api/v1/investor/media/${ok.mediaId}/url`)).status).toBe(200);
    // Another investor sees neither the list nor the photo.
    expect((await as(otherJar).get(`/api/v1/investor/projects/${gid}/materials`)).status).toBe(404);
    expect((await as(otherJar).get(`/api/v1/investor/media/${ok.mediaId}/url`)).status).toBe(404);

    // Removed by Admin: gone for investors, kept in the audit log.
    expect((await as(admin).post(`/api/v1/irm/admin/materials/${id}/remove`, {})).status).toBe(400);
    expect((await as(admin).post(`/api/v1/irm/admin/materials/${id}/remove`, { reason: 'Logged twice' })).status).toBe(200);
    expect((await as(investorJar).get(`/api/v1/investor/projects/${gid}/materials`)).body.arrivals).toEqual([]);
    expect((await as(investorJar).get(`/api/v1/investor/media/${ok.mediaId}/url`)).status).toBe(404);
    expect((await pool.query(`SELECT 1 FROM platform.audit_events WHERE action = 'IRM_MATERIAL_REMOVED' AND entity_id = $1`, [pid])).rowCount).toBe(1);
  });

  it('quality records are shown to investors only when ticked, with a watermarked report', async () => {
    const needReport = await as(admin).post('/api/v1/irm/admin/quality-records', { projectId: pid, kind: 'CUBE_TEST', title: 'M25 cube test, 28 days', result: '31.4 N/mm²', passed: 'true', testedOn: TODAY, investorVisible: 'true' });
    expect(needReport.body.error.details.fields.report).toBeTruthy();
    const hidden = await as(admin).post('/api/v1/irm/admin/quality-records', { projectId: pid, kind: 'SOIL_REPORT', title: 'Soil bearing test', result: 'SBC 18 t/m²', testedOn: TODAY });
    expect(hidden.status).toBe(201);
    const shown = await as(admin).upload('/api/v1/irm/admin/quality-records', { projectId: pid, kind: 'CUBE_TEST', title: 'M25 cube test, 28 days', result: '31.4 N/mm²', passed: 'true', testedOn: TODAY, investorVisible: 'true' }, await realPdf('cube'), 'cube.pdf', 'report');
    expect(shown.status).toBe(201);
    const list = await as(investorJar).get(`/api/v1/investor/projects/${gid}/materials`);
    expect(list.body.quality).toEqual([expect.objectContaining({ id: shown.body.id, kindLabel: 'Cube test', passed: true, hasReport: true })]);
    expect(list.body.quality[0].investorVisible).toBeUndefined();
    const rep = await as(investorJar).get(`/api/v1/investor/quality-records/${shown.body.id}/report`);
    expect(rep.status).toBe(200);
    expect(rep.headers['content-type']).toContain('application/pdf');
    expect((await as(investorJar).get(`/api/v1/investor/quality-records/${hidden.body.id}/report`)).status).toBe(404);
    expect((await as(otherJar).get(`/api/v1/investor/quality-records/${shown.body.id}/report`)).status).toBe(404);
    // A record without a report cannot be shown.
    expect((await as(admin).patch(`/api/v1/irm/admin/quality-records/${hidden.body.id}`, { investorVisible: true })).status).toBe(400);
    expect((await as(admin).patch(`/api/v1/irm/admin/quality-records/${shown.body.id}`, { investorVisible: false })).status).toBe(200);
    expect((await as(investorJar).get(`/api/v1/investor/projects/${gid}/materials`)).body.quality).toEqual([]);
  });

  it('BR-PAY-04: each stage reminder fires once on its day, to the investor with a Growth Partner copy without the amount', async () => {
    const jobs = (day: string, hhmm?: string) => new IrmJobsService(pool, { now: () => at(day, hhmm) }, app.get(AuditService));
    // Phase 2: due in 30 days, last date in 45 (helpers). Amount 2,50,000.
    const due = dayOffset(30);
    const end = dayOffset(45);
    const invNotices = async () => (await kit.notices('INVESTOR', investorId)).filter((n) => /phase 2/i.test(n.payload.headline));
    const before = await jobs(dayOffset(23), '02:00').run(); // 07:30 IST: too early for reminders
    expect(before.reminders).toBeUndefined();
    expect(await invNotices()).toHaveLength(0);

    const r1 = jobs(dayOffset(23));
    await r1.reminders(dayOffset(23));
    await r1.reminders(dayOffset(23)); // twice on the same day: once
    let n = await invNotices();
    expect(n.map((x) => x.payload.headline)).toEqual([`Phase 2 payment due on ${dayText(due)}`]);
    expect(n[0].rendered_body).toContain('₹2,50,000');
    const gp = (await kit.notices('GROWTH_PARTNER', gpId)).filter((x) => /Phase 2/.test(x.payload.headline ?? x.rendered_title));
    expect(gp).toHaveLength(1);
    expect(gp[0].rendered_body).toContain('Ravi Material');
    expect(gp[0].rendered_body).not.toContain('2,50,000');

    await jobs(dayOffset(27)).reminders(dayOffset(27)); // a day with nothing due
    expect(await invNotices()).toHaveLength(1);
    await jobs(due).reminders(due);
    await jobs(dayOffset(42)).reminders(dayOffset(42)); // end − 3
    const staffBefore = (await kit.notices('STAFF', (await adminId()))).length;
    await jobs(dayOffset(46)).reminders(dayOffset(46)); // end + 1: Overdue, Accounts and Admin told
    await jobs(dayOffset(49)).reminders(dayOffset(49)); // not a 7th day
    await jobs(dayOffset(53)).reminders(dayOffset(53)); // end + 8: again
    await jobs(dayOffset(53)).reminders(dayOffset(53));
    n = await invNotices();
    expect(n.map((x) => x.payload.headline)).toEqual([
      `Phase 2 payment due on ${dayText(due)}`, 'Phase 2 payment is due today', '3 days left for your phase 2 payment', 'Phase 2 payment is overdue', 'Phase 2 payment still overdue',
    ]);
    expect(n[3].rendered_body).toContain(`was due by ${dayText(end)}`);
    expect(n[3].rendered_body).toContain('No late fee');
    expect((await kit.notices('STAFF', await adminId())).length).toBeGreaterThan(staffBefore);
    expect((await pool.query(`SELECT reminder_key FROM irm.reminders_sent WHERE holding_id = $1 AND row_ref = 'stage:2' ORDER BY sent_on`, [holdingId])).rows.map((r) => r.reminder_key))
      .toEqual(['STAGE_BEFORE_DUE', 'STAGE_DUE', 'STAGE_BEFORE_END', 'STAGE_OVERDUE', 'STAGE_OVERDUE_AGAIN']);
  });

  it('BR-RET-06 and the nightly job: return reminder at due − 7, bank-needed notice once, Monday list once', async () => {
    const jobs = (day: string) => new IrmJobsService(pool, { now: () => at(day) }, app.get(AuditService));
    const due = dayOffset(20); // year 1 return (helpers)
    const d = dayOffset(13);
    await jobs(d).reminders(d);
    await jobs(d).reminders(d);
    const ret = (await kit.notices('INVESTOR', investorId)).filter((x) => x.payload.headline === `Your year 1 return is due on ${dayText(due)}`);
    expect(ret).toHaveLength(1);
    expect(ret[0].rendered_body).toContain('bank account is not verified');
    // Nightly: the bank is not verified 7 days before the due date, so the return is held; the investor is told once.
    await jobs(d).nightly(d);
    await jobs(dayOffset(14)).nightly(dayOffset(14));
    expect((await kit.notices('INVESTOR', investorId, 'Add your bank account to get paid'))).toHaveLength(1);
    // Monday list (run as a whole, so it is marked once for the day).
    const monday = nextMonday();
    const before = (await kit.notices('STAFF', await adminId())).filter((x) => /Returns due in the next 30 days|No returns due/.test(x.payload.headline)).length;
    const j = jobs(monday);
    await j.run();
    await j.run();
    const after = (await kit.notices('STAFF', await adminId())).filter((x) => /Returns due in the next 30 days|No returns due/.test(x.payload.headline));
    expect(after.length).toBe(before + 1);
  });

  it('approval alerts once per date; abandoned uploads cleaned after 48 h', async () => {
    const late = await as(admin).post(`/api/v1/irm/admin/projects/${pid}/approvals`, { name: 'Fire NOC', authority: 'KSFES', status: 'APPLIED', appliedOn: dayOffset(-40), expectedOn: dayOffset(-2) });
    expect(late.status).toBe(201);
    const j = new IrmJobsService(pool, { now: () => at(TODAY) }, app.get(AuditService));
    expect(await j.approvalAlerts(TODAY)).toBeGreaterThanOrEqual(1);
    await j.approvalAlerts(TODAY);
    expect((await kit.notices('STAFF', await adminId(), 'Approval late: Fire NOC'))).toHaveLength(1);

    const m = (await pool.query(
      `INSERT INTO irm.media (project_id, material_id, kind, mime_type, size_bytes, chunks_expected, captured_at_device, captured_at, client_now, time_gap_s, latitude, longitude, accuracy_m, distance_m, inside_geofence, uploaded_by, created_at)
       SELECT $1, a.id, 'PHOTO', 'image/jpeg', 10, 1, now(), now(), now(), 0, 13.247, 77.712, 5, 10, true, a.logged_by, now() - interval '50 hours' FROM irm.material_arrivals a WHERE a.project_id = $1 LIMIT 1 RETURNING id`, [pid])).rows[0].id;
    await pool.query(`INSERT INTO irm.media_chunks (media_id, n, content) VALUES ($1, 0, '\\x00')`, [m]);
    const c = new IrmJobsService(pool, { now: () => new Date() }, app.get(AuditService));
    expect(await c.cleanup(new Date(), TODAY)).toBeGreaterThanOrEqual(1);
    expect((await pool.query('SELECT removed_at FROM irm.media WHERE id = $1', [m])).rows[0].removed_at).not.toBeNull();
    expect((await pool.query('SELECT 1 FROM irm.media_chunks WHERE media_id = $1', [m])).rowCount).toBe(0);
    expect(await c.cleanup(new Date(), TODAY)).toBe(0); // once a day
  });

  it('"Remind now" in Collections: once a day, only for a due or overdue phase', async () => {
    const upcoming = await as(admin).post('/api/v1/irm/admin/collections/remind', { holdingId, stageNo: 3 });
    expect(upcoming.status).toBe(409);
    await pool.query(`UPDATE prm.investment_stages SET due_date = $2 WHERE deal_id = $1 AND stage_no = 3`, [gid, dayOffset(-1)]);
    const ok = await as(admin).post('/api/v1/irm/admin/collections/remind', { holdingId, stageNo: 3 });
    expect(ok.status).toBe(200);
    expect((await as(admin).post('/api/v1/irm/admin/collections/remind', { holdingId, stageNo: 3 })).status).toBe(409);
    expect((await kit.notices('INVESTOR', investorId, 'Phase 3 payment is due'))).toHaveLength(1);
    const row = (await as(admin).get(`/api/v1/irm/admin/collections?status=OPEN&projectId=${pid}`)).body.items.find((r: any) => r.holdingId === holdingId && r.stageNo === 3);
    expect(row.lastRemindedOn).toBe(TODAY);
    const md = await loginStaff(app, (await createStaff(pool, 'MD')).email);
    expect((await as(md).post('/api/v1/irm/admin/collections/remind', { holdingId, stageNo: 3 })).status).toBe(403);
  });

  it('payout advice and the financial-year statement download as PDF with correct totals', async () => {
    const ret = (await pool.query(`SELECT id FROM prm.investment_returns WHERE deal_id = $1 AND year_no = 1`, [gid])).rows[0].id;
    const staffId = await adminId();
    const p = (await pool.query(
      `INSERT INTO irm.payouts (holding_id, return_id, gross, tds_percent, tds_amount, net, paid_on, mode, utr, bank_snapshot, recorded_by)
       VALUES ($1, $2, 60000, 10, 6000, 54000, $3, 'NEFT', 'UTRP4TEST01', '{"holderName":"Ravi Material","accountLast4":"4321","ifsc":"HDFC0000001","bankName":"HDFC Bank"}', $4) RETURNING id`,
      [holdingId, ret, TODAY, staffId])).rows[0].id;
    const pdf = await as(investorJar).get(`/api/v1/investor/payouts/${p}/pdf`).buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (c: Buffer) => b.push(c)); res.on('end', () => cb(null, Buffer.concat(b))); });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await PDFDocument.load(pdf.body as Buffer)).getPageCount()).toBe(1);
    expect((await as(otherJar).get(`/api/v1/investor/payouts/${p}/pdf`)).status).toBe(404);
    expect((await as(admin).get(`/api/v1/irm/admin/payouts/${p}/pdf`)).status).toBe(200);

    const fy = fyOf(TODAY);
    expect((await as(investorJar).get('/api/v1/investor/statements')).body.years).toContain(fy);
    const data = await app.get(IrmPayoutsService).statementData(investorId, fy);
    const t = statementTotals(data);
    expect(t.gross).toBe(60000);
    expect(t.tds).toBe(6000);
    expect(t.net).toBe(54000);
    expect(t.paid).toBe(250000); // the Advance (phase 1, 25% of 10,00,000)
    expect(JSON.stringify(data)).not.toMatch(/4321|HDFC/); // the statement carries no bank details
    const st = await as(investorJar).get(`/api/v1/investor/statements/${fy}`);
    expect(st.status).toBe(200);
    expect(st.headers['content-disposition']).toContain(`FY%20${fy}`);
    expect((await as(investorJar).get('/api/v1/investor/statements/2026-28')).status).toBe(404);
    expect((await as(admin).get(`/api/v1/irm/admin/investors/${investorId}/statements/${fy}`)).status).toBe(200);
    expect((await as(admin).get(`/api/v1/irm/admin/investors/${investorId}/statements`)).body.years).toContain(fy);
  });

  // ---------------------------------------------------------------- helpers
  async function adminId() {
    return adminStaffId;
  }
  function nextMonday() {
    for (let i = 1; i <= 7; i++) { const d = dayOffset(i); if (new Date(`${d}T00:00:00Z`).getUTCDay() === 1) return d; }
    return dayOffset(7);
  }
  function dayText(d: string) {
    const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const [y, m, dd] = d.split('-').map(Number);
    return `${dd} ${M[m - 1]} ${y}`;
  }
});
