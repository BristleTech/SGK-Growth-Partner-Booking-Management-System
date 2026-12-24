import { INestApplication } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { authenticator } from 'otplib';
import { Pool } from 'pg';
import request from 'supertest';
import sharp from 'sharp';
import { IrmMediaProcessor } from '../src/irm/irm-media.processor';
import { ffmpegAvailable } from '../src/irm/irm-stamp';
import { Jar, STRONG_PASSWORD, absorb, cookieHeader, createStaff, createTestApp, loginStaff, uniqueMobile } from './helpers';
import { irmKit, person } from './irm-helpers';
import { testPool } from './test-db';

/**
 * IRM Phase 3 — Project Manager and site proof (PRD §8 Phase 3, FR-PROOF-01..08, BR-PROOF-01..03):
 *  - PROJECT_MANAGER signs in with mobile + authenticator and sees only assigned projects;
 *  - posting needs 1 photo and 1 video, from the camera or the gallery, with GPS: any location and accuracy is accepted
 *    and recorded; no GPS, older than 24 h, a duplicate or a fake file are refused;
 *  - chunked upload resumes; the server stamps each photo; offline capture keeps its time and GPS; clock gap flagged;
 *  - publish / send back / reject; publishing tells investors and Growth Partners and moves the milestone.
 */
jest.setTimeout(240_000);

const PIN = { lat: 13.2468, lng: 77.7122 };
const INSIDE = { latitude: 13.247, longitude: 77.7123, accuracyM: 8 };
const OUTSIDE = { latitude: 13.3, longitude: 77.71, accuracyM: 6 };
const photo = async () => sharp({ create: { width: 640 + Math.floor(Math.random() * 200), height: 480, channels: 3, background: { r: Math.floor(Math.random() * 255), g: 120, b: Math.floor(Math.random() * 255) } } }).jpeg().toBuffer();
/** Bytes that start like an MP4 (ftyp box); the stamping step needs ffmpeg, which tests skip (see below). */
const video = (size = 300_000) => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), randomBytes(size)]);

describe('IRM Phase 3 — Project Manager and site proof', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  let pm: Jar;
  let pmId = '';
  let pmMobile = '';
  const kit = irmKit(() => app, () => pool);
  const { as } = kit;
  const http = () => request(app.getHttpServer());

  /** init → parts → complete, like the phone's upload queue. Returns the complete response (or the first refusal). */
  async function upload(jar: Jar, updateId: string, kind: 'PHOTO' | 'VIDEO', body: Buffer, at: Partial<typeof INSIDE> & { capturedAt?: Date; clientNow?: Date; source?: 'CAMERA' | 'GALLERY'; durationS?: null } = {}) {
    const init = await as(jar).post(`/api/v1/irm/admin/updates/${updateId}/media`, {
      kind, mimeType: kind === 'PHOTO' ? 'image/jpeg' : 'video/mp4', sizeBytes: body.length, ...INSIDE, ...at,
      capturedAt: (at.capturedAt ?? new Date()).toISOString(), clientNow: (at.clientNow ?? new Date()).toISOString(), durationS: kind === 'VIDEO' && at.durationS !== null ? 42 : undefined,
    });
    if (init.status !== 201) return init;
    const step = init.body.chunkBytes as number;
    for (let n = 0; n < init.body.chunks; n++) {
      const r = await http().put(`/api/v1/irm/admin/media/${init.body.mediaId}/chunks/${n}`).set('Cookie', cookieHeader(jar)).set('X-CSRF-Token', jar.sgk_csrf ?? '')
        .attach('chunk', body.subarray(n * step, (n + 1) * step), 'part');
      if (r.status !== 200) return r;
    }
    const done = await as(jar).post(`/api/v1/irm/admin/media/${init.body.mediaId}/complete`);
    (done as any).mediaId = init.body.mediaId;
    return done;
  }
  const idle = () => app.get(IrmMediaProcessor).idle();

  beforeAll(async () => {
    process.env.IRM_DEV_SKIP_VIDEO_STAMP = '1'; // no ffmpeg on the test machine: videos pass through, marked "not stamped"
    // The test videos are fake MP4 bytes, so behave as if ffmpeg is absent even where it is installed (CI images, dev).
    process.env.FFMPEG_PATH = '/nonexistent/ffmpeg';
    app = await createTestApp();
    pool = testPool();
    admin = await loginStaff(app, (await createStaff(pool, 'ADMIN')).email);
  });
  afterAll(async () => {
    delete process.env.IRM_DEV_SKIP_VIDEO_STAMP;
    delete process.env.FFMPEG_PATH;
    await app.close();
    await pool.end();
  });

  it('Admin adds a Project Manager (mobile needed); they sign in with mobile + authenticator only', async () => {
    const email = `pm.${Date.now()}@sgk.test`;
    const base = { fullName: 'R. Prakash', email, password: STRONG_PASSWORD, role: 'PROJECT_MANAGER' };
    const noMobile = await as(admin).post('/api/v1/admin/staff', base);
    expect(noMobile.status).toBe(400);
    expect(noMobile.body.error.details.fields.mobile).toBeTruthy();
    pmMobile = uniqueMobile();
    const made = await as(admin).post('/api/v1/admin/staff', { ...base, mobile: pmMobile });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ role: 'PROJECT_MANAGER', secondFactorRequired: true });
    pmId = made.body.id;
    pm = await loginStaff(app, email); // first time: password, then the authenticator set-up
    const me = await http().get('/api/v1/auth/me').set('Cookie', cookieHeader(pm));
    expect(me.body.role).toBe('PROJECT_MANAGER');
    expect(me.body.permissions).toEqual(expect.arrayContaining(['irm.view', 'irm.update.post']));
    expect(me.body.permissions).not.toContain('irm.update.publish');
    // Later: mobile number + code, no password.
    const jar: Jar = {};
    const l = await http().post('/api/v1/auth/staff/login').send({ login: pmMobile });
    expect(l.status).toBe(200);
    absorb(jar, l);
    const secret = (globalThis as Record<string, unknown>)[`totp:${email}`] as string;
    const ok = await http().post('/api/v1/auth/staff/second-factor').set('Cookie', cookieHeader(jar)).send({ code: authenticator.generate(secret) });
    expect(ok.status).toBe(200);
  });

  let pid = '';
  let gid = '';
  let investorJar: Jar;
  let investorId = '';
  let gpId = '';
  let pooja = '';

  it('a PM sees only assigned projects; Admin assigns them', async () => {
    pid = await kit.project(admin, { lat: PIN.lat, lng: PIN.lng });
    await kit.setUp(admin, pid, 'Plotted development');
    const asha = person('Asha Proof', 100);
    const inv = await kit.investment(admin, pid, 1000000, [asha]);
    gid = inv.gid; gpId = inv.gp.id; investorId = inv.holdings[0].investor_id;
    investorJar = await kit.investorLogin(asha.mobile);
    const v = await as(admin).get(`/api/v1/irm/admin/projects/${pid}`);
    pooja = v.body.pipeline.phases[2].milestones[0].id;

    expect((await as(pm).get('/api/v1/irm/pm/sites')).body.sites.map((s: any) => s.projectId)).not.toContain(pid);
    expect((await as(pm).get(`/api/v1/irm/pm/projects/${pid}`)).status).toBe(404);
    expect((await as(pm).get(`/api/v1/irm/admin/projects/${pid}`)).status).toBe(404);
    expect((await as(pm).post('/api/v1/irm/admin/updates', { milestoneId: pooja })).status).toBe(404);
    expect((await as(pm).post(`/api/v1/irm/admin/projects/${pid}/managers`, { staffId: pmId })).status).toBe(403);

    const picker = await as(admin).get('/api/v1/irm/admin/project-managers');
    expect(picker.body.map((p: any) => p.staffId)).toContain(pmId);
    expect((await as(admin).post(`/api/v1/irm/admin/projects/${pid}/managers`, { staffId: pmId })).status).toBe(200);
    const sites = await as(pm).get('/api/v1/irm/pm/sites');
    expect(sites.body.sites.map((s: any) => s.projectId)).toEqual([pid]);
    expect(sites.body.rules).toEqual({ maxAgeHours: 24 });
    const site = await as(pm).get(`/api/v1/irm/pm/projects/${pid}`);
    expect(site.body.project).toMatchObject({ latitude: PIN.lat, longitude: PIN.lng, radius: 2000 });
    expect(site.body.rules).toMatchObject({ maxAccuracyM: 50, maxVideoSeconds: 90, maxPhotos: 10, maxVideos: 3 });
    expect((await as(pm).get('/api/v1/irm/admin/projects')).body.projects.map((p: any) => p.projectId)).toEqual([pid]);
    expect((await as(admin).get(`/api/v1/irm/admin/projects/${pid}`)).body.projectManagers.map((m: any) => m.staffId)).toEqual([pmId]);
    // A locked milestone cannot get an update.
    const roads = v.body.pipeline.phases[4].milestones[0].id;
    expect((await as(pm).post('/api/v1/irm/admin/updates', { milestoneId: roads })).status).toBe(400);
  });

  it('refuses captures without GPS, too old, duplicated or fake; stamps what it keeps', async () => {
    const u = await as(pm).post('/api/v1/irm/admin/updates', { milestoneId: pooja, caption: 'Bhoomi pooja done at the site gate' });
    expect(u.status).toBe(201);
    const again = await as(pm).post('/api/v1/irm/admin/updates', { milestoneId: pooja });
    expect(again.body).toEqual({ id: u.body.id, existing: true }); // the same draft continues

    const noGps = await upload(pm, u.body.id, 'PHOTO', await photo(), { latitude: null as any });
    expect(noGps.status).toBe(400);
    expect(noGps.body.error.details.fields.location).toMatch(/Location is missing/);
    const old = await upload(pm, u.body.id, 'PHOTO', await photo(), { capturedAt: new Date(Date.now() - 25 * 3_600_000) });
    expect(old.body.error.details.reason).toBe('TOO_OLD');
    const tooLong = await as(pm).post(`/api/v1/irm/admin/updates/${u.body.id}/media`, { kind: 'VIDEO', mimeType: 'video/mp4', sizeBytes: 1000, ...INSIDE, capturedAt: new Date().toISOString(), clientNow: new Date().toISOString(), durationS: 120 });
    expect(tooLong.status).toBe(400);

    // Captured with no signal 3 hours ago, phone clock 20 minutes slow: accepted, capture time corrected, flagged.
    const img = await photo();
    const slow = new Date(Date.now() - 20 * 60_000);
    const p1 = await upload(pm, u.body.id, 'PHOTO', img, { capturedAt: new Date(slow.getTime() - 3 * 3_600_000), clientNow: slow });
    expect(p1.status).toBe(200);
    expect(p1.body.processing).toBe('QUEUED');
    // The same bytes again: refused (FR-PROOF-08).
    const dup = await upload(pm, u.body.id, 'PHOTO', img);
    expect(dup.body.error.details.reason).toBe('DUPLICATE');
    // A renamed text file is not a photo.
    const fake = await upload(pm, u.body.id, 'PHOTO', Buffer.from('this is not really a photo at all'));
    expect(fake.body.error.details.reason).toBe('NOT_A_MEDIA_FILE');

    // A 6 MB video in two parts; the second part is sent first and the upload resumes.
    const vid = video(6 * 1024 * 1024);
    const init = await as(pm).post(`/api/v1/irm/admin/updates/${u.body.id}/media`, { kind: 'VIDEO', mimeType: 'video/mp4', sizeBytes: vid.length, ...INSIDE, capturedAt: new Date().toISOString(), clientNow: new Date().toISOString(), durationS: 42 });
    expect(init.body.chunks).toBe(2);
    const put = (n: number, b: Buffer) => http().put(`/api/v1/irm/admin/media/${init.body.mediaId}/chunks/${n}`).set('Cookie', cookieHeader(pm)).set('X-CSRF-Token', pm.sgk_csrf ?? '').attach('chunk', b, 'part');
    expect((await put(1, vid.subarray(5 * 1024 * 1024, 6 * 1024 * 1024))).status).toBe(400); // wrong size for the last part
    expect((await put(1, vid.subarray(5 * 1024 * 1024))).status).toBe(200);
    expect((await as(pm).post(`/api/v1/irm/admin/media/${init.body.mediaId}/complete`)).status).toBe(400);
    expect((await as(pm).get(`/api/v1/irm/admin/media/${init.body.mediaId}/upload`)).body).toMatchObject({ received: [1], missing: [0] });
    expect((await put(0, vid.subarray(0, 5 * 1024 * 1024))).status).toBe(200);
    expect((await as(pm).post(`/api/v1/irm/admin/media/${init.body.mediaId}/complete`)).status).toBe(200);
    // Someone else's upload is not theirs to touch.
    expect((await as(admin).get(`/api/v1/irm/admin/media/${init.body.mediaId}/upload`)).status).toBe(404);

    await idle();
    const view = await as(admin).get(`/api/v1/irm/admin/updates/${u.body.id}`);
    expect(view.body.media).toHaveLength(2);
    const ph = view.body.media.find((m: any) => m.kind === 'PHOTO');
    expect(ph).toMatchObject({ processing: 'DONE', stamped: true, inside: true, clockFlag: true, offline: true });
    expect(Math.abs(ph.timeGapS - 1200)).toBeLessThan(10);
    expect(view.body.checks).toMatchObject({ inside: true, accuracyOk: true, clockFlag: true, offline: true, processing: 0, failed: 0 });
    // The stamped photo is a different, re-encoded JPEG; the original stays private (publishers only).
    const stamped = await pool.query(`SELECT fs.size_bytes AS s, fo.size_bytes AS o, fs.mime_type FROM irm.media m JOIN irm.files fs ON fs.id = m.stamped_file_id JOIN irm.files fo ON fo.id = m.original_file_id WHERE m.id = $1`, [ph.id]);
    expect(stamped.rows[0].mime_type).toBe('image/jpeg');
    expect(ph.url).toMatch(/^\/api\/v1\/files\//);
    expect(ph.originalUrl).toMatch(/^\/api\/v1\/files\//);
    const pmView = await as(pm).get(`/api/v1/irm/admin/updates/${u.body.id}`);
    expect(pmView.body.media[0].originalUrl).toBeNull();
    expect((await as(pm).get(`/api/v1/irm/admin/media/${ph.id}/url?original=1`)).status).toBe(403);
  });

  it('submit needs a photo and a video; Admin sends back, then publishes; investors and the GP are told', async () => {
    const u = (await as(pm).post('/api/v1/irm/admin/updates', { milestoneId: pooja })).body.id;
    // Not visible to investors until published.
    expect((await as(investorJar).get(`/api/v1/investor/projects/${gid}/progress`)).body.feed).toHaveLength(0);
    expect((await as(admin).get('/api/v1/irm/admin/updates')).body.items.map((i: any) => i.id)).not.toContain(u);
    expect((await as(pm).post(`/api/v1/irm/admin/updates/${u}/submit`)).status).toBe(200);
    const queue = await as(admin).get('/api/v1/irm/admin/updates');
    const item = queue.body.items.find((i: any) => i.id === u);
    expect(item).toMatchObject({ status: 'WAITING', photos: 1, videos: 1, postedBy: 'R. Prakash' });
    expect((await pool.query(`SELECT 1 FROM platform.notifications WHERE recipient_type = 'STAFF' AND payload->>'headline' = 'Update to publish' AND payload->>'href' = $1`, [`/admin/irm/updates/${u}`])).rowCount).toBeGreaterThan(0);
    // PM cannot publish their own; cannot edit once sent.
    expect((await as(pm).post(`/api/v1/irm/admin/updates/${u}/publish`)).status).toBe(403);
    expect((await as(pm).patch(`/api/v1/irm/admin/updates/${u}`, { caption: 'x' })).status).toBe(409);

    expect((await as(admin).post(`/api/v1/irm/admin/updates/${u}/send-back`, {})).status).toBe(400);
    expect((await as(admin).post(`/api/v1/irm/admin/updates/${u}/send-back`, { note: 'Video is too dark, please re-shoot in daylight.' })).status).toBe(200);
    const sites = await as(pm).get('/api/v1/irm/pm/sites');
    expect(sites.body.updates.find((x: any) => x.id === u)).toMatchObject({ status: 'SENT_BACK', reviewNote: 'Video is too dark, please re-shoot in daylight.' });
    expect(sites.body.sites[0].sentBack).toBe(1);
    expect((await kit.notices('STAFF', pmId, 'Update sent back'))).toHaveLength(1);

    // Re-shoot: remove the video, add a new one, mark the milestone Done, send again.
    const view = await as(pm).get(`/api/v1/irm/admin/updates/${u}`);
    const oldVideo = view.body.media.find((m: any) => m.kind === 'VIDEO').id;
    expect((await as(pm).del(`/api/v1/irm/admin/media/${oldVideo}`)).status).toBe(200);
    expect((await as(pm).post(`/api/v1/irm/admin/updates/${u}/submit`)).body.error.details.fields.media).toMatch(/1 photo and 1 video/);
    expect((await upload(pm, u, 'VIDEO', video())).status).toBe(200);
    await idle();
    expect((await as(pm).patch(`/api/v1/irm/admin/updates/${u}`, { marksDone: true })).status).toBe(200);
    expect((await as(pm).post(`/api/v1/irm/admin/updates/${u}/submit`)).status).toBe(200);
    expect((await as(admin).post(`/api/v1/irm/admin/updates/${u}/publish`)).status).toBe(200);

    const pl = await as(admin).get(`/api/v1/irm/admin/projects/${pid}`);
    expect(pl.body.pipeline.phases[2].milestones[0]).toMatchObject({ status: 'DONE', publishedUpdates: 1 });
    // Investor: feed, I03 detail, stamped media link; the notice opens the update.
    const pr = await as(investorJar).get(`/api/v1/investor/projects/${gid}/progress`);
    expect(pr.body.feed).toHaveLength(1);
    expect(pr.body.feed[0]).toMatchObject({ id: u, note: 'Bhoomi pooja done at the site gate', marksDone: true, exception: false, postedByRole: 'Project Manager', insideSite: true });
    expect(pr.body.feed[0].media.map((m: any) => m.kind).sort()).toEqual(['PHOTO', 'VIDEO']);
    expect(pr.body.lastUpdateAt).toBeTruthy();
    const det = await as(investorJar).get(`/api/v1/investor/updates/${u}`);
    expect(det.body.proof).toMatchObject({ liveCapture: true, inside: true, radius: 2000, reviewed: true, exception: false });
    expect(JSON.stringify(det.body)).not.toMatch(/storage_key|sha256|original/);
    const link = await as(investorJar).get(`/api/v1/investor/media/${pr.body.feed[0].media[0].id}/url`);
    expect(link.status).toBe(200);
    expect(link.body.url).toMatch(/^\/api\/v1\/files\//);
    const n = (await pool.query(`SELECT payload FROM platform.notifications WHERE recipient_type = 'INVESTOR' AND recipient_id = $1 AND channel = 'IN_APP' AND payload->>'headline' LIKE 'New site update%'`, [investorId])).rows;
    expect(n).toHaveLength(1);
    expect(n[0].payload.href).toBe(`/investor/updates/${u}`);
    expect((await pool.query(`SELECT 1 FROM platform.notifications WHERE recipient_type = 'GROWTH_PARTNER' AND recipient_id = $1 AND payload->>'headline' LIKE 'New site update%'`, [gpId])).rowCount).toBeGreaterThan(0);

    // Another investor (other project) cannot open it; a published update's milestone cannot be removed.
    const other = person('Ravi Other', 100);
    const otherPid = await kit.project(admin);
    await kit.setUp(admin, otherPid, 'Villas');
    await kit.investment(admin, otherPid, 500000, [other]);
    const otherJar = await kit.investorLogin(other.mobile);
    expect((await as(otherJar).get(`/api/v1/investor/updates/${u}`)).status).toBe(404);
    expect((await as(otherJar).get(`/api/v1/investor/media/${pr.body.feed[0].media[0].id}/url`)).status).toBe(404);
    expect((await as(admin).del(`/api/v1/irm/admin/milestones/${pooja}`)).status).toBe(409);
  });

  it('accepts any location and accuracy, from camera or gallery, and records GPS, distance and time', async () => {
    const v = await as(admin).get(`/api/v1/irm/admin/projects/${pid}`);
    const m = v.body.pipeline.phases[5].milestones[2].id;
    const u = (await as(pm).post('/api/v1/irm/admin/updates', { milestoneId: m, caption: 'Gate pillars finished' })).body.id;
    const far = { latitude: 12.9716, longitude: 77.5946, accuracyM: 1500 }; // Bengaluru centre, weak network location
    const img = await photo();
    const first = await upload(pm, u, 'PHOTO', img, { ...far, source: 'GALLERY' });
    expect(first.status).toBe(200);
    // Removed by mistake: the same gallery photo can be picked again.
    expect((await as(pm).del(`/api/v1/irm/admin/media/${(first as any).mediaId}`)).status).toBe(200);
    expect((await upload(pm, u, 'PHOTO', img, { ...far, source: 'GALLERY' })).status).toBe(200);
    // A gallery video whose length the phone cannot read; the camera from outside the radius.
    expect((await upload(pm, u, 'VIDEO', video(), { ...OUTSIDE, source: 'GALLERY', durationS: null })).status).toBe(200);
    expect((await upload(pm, u, 'PHOTO', await photo(), OUTSIDE)).status).toBe(200);
    // The camera always knows the length, so there it stays required.
    expect((await upload(pm, u, 'VIDEO', video(), { durationS: null })).status).toBe(400);
    await idle();
    const det = (await as(admin).get(`/api/v1/irm/admin/updates/${u}`)).body;
    expect(det.media).toHaveLength(3);
    const g = det.media.find((x: any) => x.kind === 'PHOTO' && x.source === 'GALLERY');
    expect(g).toMatchObject({ processing: 'DONE', stamped: true, inside: false, latitude: far.latitude, longitude: far.longitude, accuracyM: 1500 });
    expect(g.distanceM).toBeGreaterThan(30_000);
    expect(Math.abs(Date.now() - Date.parse(g.capturedAt))).toBeLessThan(60_000);
    expect(det.checks).toMatchObject({ liveCapture: false, inside: false, accuracyOk: false, maxDistanceM: g.distanceM });
    expect((await as(pm).post(`/api/v1/irm/admin/updates/${u}/submit`)).status).toBe(200);
    expect((await as(admin).post(`/api/v1/irm/admin/updates/${u}/publish`)).status).toBe(200);
    // Investors are told it came from the gallery and are not told it was taken at the site.
    const item = (await as(investorJar).get(`/api/v1/investor/projects/${gid}/progress`)).body.feed.find((f: any) => f.id === u);
    expect(item).toMatchObject({ exception: false, insideSite: false });
    expect((await as(investorJar).get(`/api/v1/investor/updates/${u}`)).body.proof).toMatchObject({ liveCapture: false, inside: false, exception: false });
  });

  it('a gallery photo uploaded at the site is still not called "inside site" for investors; no pin is no obstacle', async () => {
    const noPin = await kit.project(admin);
    await pool.query('UPDATE prm.projects SET latitude = NULL, longitude = NULL WHERE id = $1', [noPin]);
    await kit.setUp(admin, noPin, 'Villas');
    await as(admin).post(`/api/v1/irm/admin/projects/${noPin}/managers`, { staffId: pmId });
    const ms = (await as(admin).get(`/api/v1/irm/admin/projects/${noPin}`)).body.pipeline.phases.flatMap((p: any) => p.milestones).find((x: any) => !x.locked).id;
    const n = (await as(pm).post('/api/v1/irm/admin/updates', { milestoneId: ms })).body.id;
    expect((await upload(pm, n, 'PHOTO', await photo())).status).toBe(200);
    const d = (await as(pm).get(`/api/v1/irm/admin/updates/${n}`)).body;
    expect(d.media[0]).toMatchObject({ distanceM: null, inside: false, source: 'CAMERA' });
    expect(d.checks.maxDistanceM).toBeNull();

    const m = (await as(admin).get(`/api/v1/irm/admin/projects/${pid}`)).body.pipeline.phases[5].milestones[3]?.id
      ?? (await as(admin).get(`/api/v1/irm/admin/projects/${pid}`)).body.pipeline.phases[5].milestones[2].id;
    const u = (await as(pm).post('/api/v1/irm/admin/updates', { milestoneId: m, caption: 'Site office built' })).body.id;
    await upload(pm, u, 'PHOTO', await photo(), { source: 'GALLERY' });
    await upload(pm, u, 'VIDEO', video());
    await idle();
    expect((await as(pm).post(`/api/v1/irm/admin/updates/${u}/submit`)).status).toBe(200);
    expect((await as(admin).post(`/api/v1/irm/admin/updates/${u}/publish`)).status).toBe(200);
    const item = (await as(investorJar).get(`/api/v1/investor/projects/${gid}/progress`)).body.feed.find((f: any) => f.id === u);
    expect(item.insideSite).toBe(false);
  });

  it('an Admin exception (from before any location was accepted) still shows its badge; reject works', async () => {
    const v = await as(admin).get(`/api/v1/irm/admin/projects/${pid}`);
    const survey = v.body.pipeline.phases[5].milestones[0].id; // Compound wall and entrance arch (not gated)
    const u = (await as(pm).post('/api/v1/irm/admin/updates', { milestoneId: survey, caption: 'Precast compound wall panels at the yard' })).body.id;
    expect((await as(pm).post(`/api/v1/irm/admin/updates/${u}/exception-request`, { reason: 'Panels are cast at the precast yard', distanceM: 5900 })).status).toBe(200);
    const q = await as(admin).get('/api/v1/irm/admin/updates');
    expect(q.body.items.find((i: any) => i.id === u).exceptionAsked).toMatchObject({ reason: 'Panels are cast at the precast yard', distanceM: 5900 });
    expect((await as(pm).post(`/api/v1/irm/admin/updates/${u}/exception`, { reason: 'ok' })).status).toBe(403);
    expect((await as(admin).post(`/api/v1/irm/admin/updates/${u}/exception`, { reason: 'Off-site precast yard, checked by phone' })).status).toBe(200);
    expect((await upload(pm, u, 'PHOTO', await photo(), OUTSIDE)).status).toBe(200);
    expect((await upload(pm, u, 'VIDEO', video(), OUTSIDE)).status).toBe(200);
    await idle();
    const det = await as(admin).get(`/api/v1/irm/admin/updates/${u}`);
    expect(det.body.checks.inside).toBe(false);
    expect(det.body.exception.granted).toBe('Off-site precast yard, checked by phone');
    expect((await as(pm).post(`/api/v1/irm/admin/updates/${u}/submit`)).status).toBe(200);
    expect((await as(admin).post(`/api/v1/irm/admin/updates/${u}/publish`)).status).toBe(200);
    const feed = (await as(investorJar).get(`/api/v1/investor/projects/${gid}/progress`)).body.feed;
    expect(feed[0]).toMatchObject({ id: u, exception: true, insideSite: false });
    const audit = await pool.query(`SELECT 1 FROM platform.audit_events WHERE entity_id = $1 AND action = 'IRM_EXCEPTION_GRANTED'`, [pid]);
    expect(audit.rowCount).toBe(1);

    // Reject: nothing reaches investors.
    const r = (await as(pm).post('/api/v1/irm/admin/updates', { milestoneId: survey, caption: 'Wrong site photographed' })).body.id;
    await upload(pm, r, 'PHOTO', await photo());
    await upload(pm, r, 'VIDEO', video());
    await idle();
    await as(pm).post(`/api/v1/irm/admin/updates/${r}/submit`);
    expect((await as(admin).post(`/api/v1/irm/admin/updates/${r}/reject`, { reason: 'This is not our site' })).status).toBe(200);
    expect((await as(investorJar).get(`/api/v1/investor/projects/${gid}/progress`)).body.feed.map((f: any) => f.id)).not.toContain(r);
    expect((await as(admin).get('/api/v1/irm/admin/updates?status=REJECTED')).body.items.map((i: any) => i.id)).toContain(r);
  });

  it('auto-publish projects skip the review; videos fail closed without ffmpeg', async () => {
    await as(admin).put(`/api/v1/irm/admin/projects/${pid}/settings`, { radius: 300, autoPublish: true, status: 'ACTIVE' });
    const v = await as(admin).get(`/api/v1/irm/admin/projects/${pid}`);
    const m = v.body.pipeline.phases[5].milestones[1].id;
    const u = (await as(pm).post('/api/v1/irm/admin/updates', { milestoneId: m, caption: 'Site cleared and levelled' })).body.id;
    await upload(pm, u, 'PHOTO', await photo());
    await upload(pm, u, 'VIDEO', video());
    await idle();
    expect((await as(pm).post(`/api/v1/irm/admin/updates/${u}/submit`)).body).toEqual({ status: 'PUBLISHED' });
    expect((await as(admin).get(`/api/v1/irm/admin/projects/${pid}`)).body.pipeline.phases[5].milestones[1].status).toBe('IN_PROGRESS');

    if (!(await ffmpegAvailable())) {
      delete process.env.IRM_DEV_SKIP_VIDEO_STAMP;
      const w = (await as(pm).post('/api/v1/irm/admin/updates', { milestoneId: m })).body.id;
      expect((await upload(pm, w, 'VIDEO', video())).status).toBe(200);
      await idle();
      const det = await as(pm).get(`/api/v1/irm/admin/updates/${w}`);
      expect(det.body.media[0]).toMatchObject({ processing: 'FAILED', failureReason: expect.stringMatching(/not available/) });
      expect((await as(pm).post(`/api/v1/irm/admin/updates/${w}/submit`)).body.error.details.fields.media).toMatch(/could not be processed/);
      process.env.IRM_DEV_SKIP_VIDEO_STAMP = '1';
    }
  });
});
