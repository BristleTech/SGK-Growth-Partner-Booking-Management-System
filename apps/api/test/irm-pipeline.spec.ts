import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { isDelayed, progressPercent } from '../src/irm/irm-pipeline';
import sharp from 'sharp';
import { Jar, createStaff, createTestApp, loginStaff } from './helpers';
import { TODAY, dayOffset, irmKit, person, realPdf, uniquePdf } from './irm-helpers';
import { testPool } from './test-db';

/**
 * IRM Phase 2 — pipeline and approvals (PRD §8 Phase 2, FR-PIPE-01..08, FR-APR-01..04):
 *  - a project set up from each template gets its phases and milestones (and the approvals they wait on); Admin edits them;
 *  - a milestone linked to an approval that is not Approved cannot be started; Admin starts it with a reason (audited);
 *  - progress % follows BR-PROG-01 on a worked example; a milestone past its planned end shows Delayed;
 *  - revised dates: proposed with a reason, investors told only when Admin accepts;
 *  - approvals: Approved needs Admin / Sub Admin; investors see only visible ones, the letter watermarked once Approved.
 */
jest.setTimeout(180_000);

describe('IRM Phase 2 — pipeline and approvals', () => {
  let app: INestApplication;
  let pool: Pool;
  let admin: Jar;
  let md: Jar;
  let poster: Jar; // Internal team member ticked "IRM view" + "Post updates" (like a site engineer)
  const kit = irmKit(() => app, () => pool);
  const { as } = kit;

  beforeAll(async () => {
    app = await createTestApp();
    pool = testPool();
    const a = await createStaff(pool, 'ADMIN');
    admin = await loginStaff(app, a.email);
    md = await loginStaff(app, (await createStaff(pool, 'MD')).email);
    const eng = await createStaff(pool, 'INTERNAL');
    await pool.query(`INSERT INTO identity.staff_user_permissions (staff_user_id, permission_id, granted_by) SELECT $1, id, $2 FROM identity.permissions WHERE code IN ('irm.view', 'irm.update.post')`, [eng.id, a.id]);
    poster = await loginStaff(app, eng.email);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('progress and Delayed follow BR-PROG-01 / 02 (worked example)', () => {
    // weights 4, 4, 3, 3, 2: Done 4 + In progress 4/2 = 6 of 16 → 37.5 → 37 %
    expect(progressPercent([{ weight: 4, status: 'DONE' }, { weight: 4, status: 'IN_PROGRESS' }, { weight: 3, status: 'NOT_STARTED' }, { weight: 3, status: 'ON_HOLD' }, { weight: 2, status: 'NOT_STARTED' }])).toBe(37);
    expect(progressPercent([])).toBe(0);
    expect(progressPercent([{ weight: 1, status: 'DONE' }, { weight: 1, status: 'DONE' }, { weight: 1, status: 'DONE' }])).toBe(100);
    expect(isDelayed({ status: 'IN_PROGRESS', plannedEnd: '2026-12-15' }, '2026-12-16')).toBe(true);
    expect(isDelayed({ status: 'IN_PROGRESS', plannedEnd: '2026-12-15' }, '2026-12-15')).toBe(false);
    expect(isDelayed({ status: 'DONE', plannedEnd: '2026-12-15' }, '2026-12-20')).toBe(false);
    expect(isDelayed({ status: 'ON_HOLD', plannedEnd: '2026-12-15' }, '2026-12-20')).toBe(false);
  });

  it('each template builds its pipeline; Admin edits it; MD only views', async () => {
    for (const [name, phases] of [['Plotted development', 7], ['Apartment', 9], ['Villas', 7], ['Custom', 0]] as const) {
      const pid = await kit.project(admin);
      // MD (view only) cannot set up a project.
      const t = (await pool.query('SELECT id FROM irm.templates WHERE name = $1', [name])).rows[0];
      expect((await as(md).post(`/api/v1/irm/admin/projects/${pid}/setup`, { templateId: t.id })).status).toBe(403);
      const made = await kit.setUp(admin, pid, name);
      expect(made.phases).toBe(phases);
      const v = await as(md).get(`/api/v1/irm/admin/projects/${pid}`);
      expect(v.status).toBe(200);
      expect(v.body.pipeline.phases).toHaveLength(phases);
      expect(v.body.project.radius).toBe(2000);
      if (name === 'Plotted development') {
        expect(v.body.approvals.map((a: any) => a.name)).toEqual(['Layout plan approval']);
        const roads = v.body.pipeline.phases[4].milestones[0];
        expect(roads).toMatchObject({ name: 'Internal roads: base layer', locked: true, status: 'NOT_STARTED' });
      }
      // Set up only once.
      expect((await as(admin).post(`/api/v1/irm/admin/projects/${pid}/setup`, { templateId: t.id })).status).toBe(409);
    }

    // Edit freely: add a phase and a milestone, rename, move, change weight and dates; remove (empty) phase.
    const pid = await kit.project(admin);
    await kit.setUp(admin, pid, 'Custom');
    const ph = await as(admin).post(`/api/v1/irm/admin/projects/${pid}/phases`, { name: 'Structure' });
    expect(ph.status).toBe(201);
    const ph2 = await as(admin).post(`/api/v1/irm/admin/projects/${pid}/phases`, { name: 'Finishing' });
    const m1 = await as(admin).post(`/api/v1/irm/admin/phases/${ph.body.id}/milestones`, { name: 'Slab 1', weight: 2, plannedStart: dayOffset(-30), plannedEnd: dayOffset(-1), proofRequired: true });
    expect(m1.status).toBe(201);
    const m2 = await as(admin).post(`/api/v1/irm/admin/phases/${ph.body.id}/milestones`, { name: 'Slab 2', plannedEnd: dayOffset(30) });
    expect((await as(admin).post(`/api/v1/irm/admin/phases/${ph.body.id}/milestones`, { name: 'Bad', plannedStart: dayOffset(5), plannedEnd: dayOffset(1) })).status).toBe(400);
    expect((await as(admin).patch(`/api/v1/irm/admin/milestones/${m2.body.id}`, { move: 'up' })).status).toBe(200);
    expect((await as(admin).patch(`/api/v1/irm/admin/phases/${ph2.body.id}`, { name: 'Finishes' })).status).toBe(200);
    expect((await as(admin).patch(`/api/v1/irm/admin/phases/${ph2.body.id}`, { move: 'up' })).status).toBe(200);
    expect((await as(poster).post(`/api/v1/irm/admin/projects/${pid}/phases`, { name: 'x' })).status).toBe(403); // posting staff cannot edit the pipeline
    let v = await as(admin).get(`/api/v1/irm/admin/projects/${pid}`);
    expect(v.body.pipeline.phases.map((p: any) => p.name)).toEqual(['Finishes', 'Structure']);
    expect(v.body.pipeline.phases[1].milestones.map((m: any) => m.name)).toEqual(['Slab 2', 'Slab 1']);
    expect(v.body.pipeline.phases[1].milestones[1]).toMatchObject({ shown: 'DELAYED', label: 'Delayed' }); // planned end yesterday
    expect(v.body.pipeline.delayed).toBe(1);
    expect((await as(admin).del(`/api/v1/irm/admin/phases/${ph.body.id}`)).status).toBe(409); // has milestones
    expect((await as(admin).del(`/api/v1/irm/admin/phases/${ph2.body.id}`)).status).toBe(200);
    expect((await as(admin).del(`/api/v1/irm/admin/milestones/${m2.body.id}`)).status).toBe(200);
    v = await as(admin).get(`/api/v1/irm/admin/projects/${pid}`);
    expect(v.body.pipeline.phases).toHaveLength(1);
    // Every change is in the audit log.
    const actions = (await pool.query(`SELECT action FROM platform.audit_events WHERE entity_type = 'irm_project' AND entity_id = $1`, [pid])).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['IRM_PROJECT_SET_UP', 'IRM_PHASE_ADDED', 'IRM_MILESTONE_ADDED', 'IRM_MILESTONE_MOVED', 'IRM_PHASE_RENAMED', 'IRM_PHASE_REMOVED', 'IRM_MILESTONE_REMOVED']));
  });

  it('a milestone waiting for an approval cannot start; Admin overrides with a reason; progress counts it', async () => {
    const pid = await kit.project(admin);
    await kit.setUp(admin, pid, 'Plotted development');
    const v = await as(admin).get(`/api/v1/irm/admin/projects/${pid}`);
    const roads = v.body.pipeline.phases[4].milestones[0];
    const pooja = v.body.pipeline.phases[2].milestones[0];
    const layout = v.body.approvals[0];

    // Posting staff may start an unlocked milestone, but not a locked one; no override for them.
    expect((await as(poster).post(`/api/v1/irm/admin/milestones/${pooja.id}/status`, { status: 'IN_PROGRESS' })).status).toBe(200);
    const locked = await as(poster).post(`/api/v1/irm/admin/milestones/${roads.id}/status`, { status: 'IN_PROGRESS', override: true, reason: 'Contractor ready' });
    expect(locked.status).toBe(400);
    expect(locked.body.error.details.fields.status).toMatch(/Layout plan approval/);
    // Admin without a reason: refused; with a reason: started, the override is recorded.
    expect((await as(admin).post(`/api/v1/irm/admin/milestones/${roads.id}/status`, { status: 'IN_PROGRESS', override: true })).status).toBe(400);
    expect((await as(admin).post(`/api/v1/irm/admin/milestones/${roads.id}/status`, { status: 'IN_PROGRESS', override: true, reason: 'Preparatory work allowed by BMRDA letter' })).status).toBe(200);
    const audit = (await pool.query(`SELECT after_state AS after FROM platform.audit_events WHERE entity_id = $1 AND action = 'IRM_MILESTONE_GATE_OVERRIDDEN'`, [pid])).rows;
    expect(audit[0].after).toMatchObject({ milestoneId: roads.id, overrideReason: 'Preparatory work allowed by BMRDA letter' });

    // Done needs a published update with photo + video when proof is required; paperwork milestones can be ticked.
    expect((await as(admin).post(`/api/v1/irm/admin/milestones/${pooja.id}/status`, { status: 'DONE' })).status).toBe(400);
    const landReg = v.body.pipeline.phases[0].milestones[0];
    expect(landReg.proofRequired).toBe(false);
    expect((await as(admin).post(`/api/v1/irm/admin/milestones/${landReg.id}/status`, { status: 'DONE' })).status).toBe(200);
    expect((await as(poster).post(`/api/v1/irm/admin/milestones/${landReg.id}/status`, { status: 'NOT_STARTED' })).status).toBe(403);
    // On hold needs a reason.
    expect((await as(admin).post(`/api/v1/irm/admin/milestones/${pooja.id}/status`, { status: 'ON_HOLD' })).status).toBe(400);

    // Approving the layout plan unlocks the other site-work milestones (Admin only; posting staff cannot approve).
    expect((await as(poster).patch(`/api/v1/irm/admin/approvals/${layout.id}`, { status: 'APPROVED', approvedOn: TODAY })).status).toBe(400);
    expect((await as(poster).patch(`/api/v1/irm/admin/approvals/${layout.id}`, { status: 'UNDER_REVIEW', authority: 'BMRDA', appliedOn: dayOffset(-60), expectedOn: dayOffset(-3) })).status).toBe(200);
    let list = await as(md).get(`/api/v1/irm/admin/approvals?projectId=${pid}`);
    expect(list.body.approvals[0]).toMatchObject({ status: 'UNDER_REVIEW', late: true, authority: 'BMRDA' });
    expect((await as(admin).patch(`/api/v1/irm/admin/approvals/${layout.id}`, { status: 'APPROVED' })).status).toBe(400); // needs the date
    expect((await as(admin).patch(`/api/v1/irm/admin/approvals/${layout.id}`, { status: 'APPROVED', approvedOn: TODAY, validUntil: dayOffset(40), number: 'BMRDA/LAO/123' })).status).toBe(200);
    list = await as(md).get(`/api/v1/irm/admin/approvals?status=EXPIRING&projectId=${pid}`);
    expect(list.body.approvals).toHaveLength(1);
    const after = await as(admin).get(`/api/v1/irm/admin/projects/${pid}`);
    expect(after.body.pipeline.phases[4].milestones.every((m: any) => !m.locked)).toBe(true);
    // 22 milestones of weight 1: 1 Done + 2 In progress halves = 2 of 22 → 9 %
    expect(after.body.pipeline.progress).toBe(9);
  });

  it('investors see the pipeline and visible approvals; revised dates reach them only when accepted; letters are watermarked', async () => {
    const pid = await kit.project(admin);
    await kit.setUp(admin, pid, 'Plotted development');
    const asha = person('Asha Kulkarni', 100);
    const inv = await kit.investment(admin, pid, 1000000, [asha]);
    const ashaJar = await kit.investorLogin(asha.mobile);
    const otherPid = await kit.project(admin);
    await kit.setUp(admin, otherPid, 'Villas');
    const ravi = person('Ravi Shetty', 100);
    const other = await kit.investment(admin, otherPid, 500000, [ravi]);
    const raviJar = await kit.investorLogin(ravi.mobile);

    const v = await as(admin).get(`/api/v1/irm/admin/projects/${pid}`);
    const water = v.body.pipeline.phases[4].milestones[4];
    await as(admin).patch(`/api/v1/irm/admin/milestones/${water.id}`, { plannedStart: dayOffset(-40), plannedEnd: dayOffset(-5) });

    // The investor sees the pipeline with Delayed; nothing internal.
    const pr = await as(ashaJar).get(`/api/v1/investor/projects/${inv.gid}/progress`);
    expect(pr.status).toBe(200);
    expect(pr.body).toMatchObject({ setUp: true, progress: 0, phases: expect.any(Array), kindLabel: 'Plotted' });
    const seen = pr.body.phases[4].milestones[4];
    expect(seen).toMatchObject({ name: 'Water lines and overhead tank', status: 'DELAYED', label: 'Delayed', revisedEnd: null });
    expect(JSON.stringify(pr.body)).not.toMatch(/gateOverride|openDateRequest|internal/);
    // Another investor's investment is "not found".
    expect((await as(raviJar).get(`/api/v1/investor/projects/${inv.gid}/progress`)).status).toBe(404);
    expect((await as(raviJar).get(`/api/v1/investor/projects/${other.gid}/progress`)).status).toBe(200);

    // Posting staff propose new dates; investors hear nothing until Admin accepts.
    const req = await as(poster).post(`/api/v1/irm/admin/milestones/${water.id}/date-requests`, { proposedEnd: dayOffset(20), reason: 'Pipe delivery late' });
    expect(req.status).toBe(201);
    expect((await as(poster).post(`/api/v1/irm/admin/milestones/${water.id}/date-requests`, { proposedEnd: dayOffset(25), reason: 'Again' })).status).toBe(409);
    expect(await kit.notices('INVESTOR', inv.holdings[0].investor_id, 'Revised date')).toHaveLength(0);
    expect((await as(poster).post(`/api/v1/irm/admin/date-requests/${req.body.id}/decision`, { accept: true })).status).toBe(403);
    expect((await as(admin).post(`/api/v1/irm/admin/date-requests/${req.body.id}/decision`, { accept: true })).status).toBe(200);
    const told = await kit.notices('INVESTOR', inv.holdings[0].investor_id, 'Revised date');
    expect(told).toHaveLength(1);
    expect(told[0].rendered_body).toMatch(/Water lines and overhead tank: was .*, now .*\. Pipe delivery late/);
    expect((await kit.notices('GROWTH_PARTNER', inv.gp.id)).some((n: any) => n.payload.headline === 'Revised date')).toBe(true);
    const pr2 = await as(ashaJar).get(`/api/v1/investor/projects/${inv.gid}/progress`);
    expect(pr2.body.phases[4].milestones[4]).toMatchObject({ status: 'DELAYED', revisedEnd: dayOffset(20), revisedReason: 'Pipe delivery late' });

    // Approvals: hidden ones never reach investors; the letter is a watermarked view once Approved.
    const rera = await as(admin).post(`/api/v1/irm/admin/projects/${pid}/approvals`, { name: 'RERA registration', authority: 'RERA Karnataka', status: 'APPLIED', appliedOn: dayOffset(-20) });
    expect(rera.status).toBe(201);
    await as(admin).post(`/api/v1/irm/admin/projects/${pid}/approvals`, { name: 'Bank NOC', authority: 'HDFC', investorVisible: false, internalNote: 'fee 25,000' });
    expect((await as(admin).upload(`/api/v1/irm/admin/approvals/${rera.body.id}/letter`, {}, uniquePdf(), 'broken.pdf')).status).toBe(400); // cannot be stamped
    const original = await realPdf();
    expect((await as(admin).upload(`/api/v1/irm/admin/approvals/${rera.body.id}/letter`, {}, original, 'rera.pdf')).status).toBe(200);
    let ap = await as(ashaJar).get(`/api/v1/investor/projects/${inv.gid}/approvals`);
    expect(ap.body.approvals.map((a: any) => a.name)).toEqual(['Layout plan approval', 'RERA registration']);
    expect(JSON.stringify(ap.body)).not.toMatch(/fee 25,000|Bank NOC|internalNote/);
    expect(ap.body.approvals[1]).toMatchObject({ statusLabel: 'Applied', canViewLetter: false });
    expect((await as(ashaJar).get(`/api/v1/investor/approvals/${rera.body.id}/letter`)).status).toBe(404); // not approved yet
    await as(admin).patch(`/api/v1/irm/admin/approvals/${rera.body.id}`, { status: 'APPROVED', approvedOn: TODAY, number: 'PRM/KA/RERA/1251' });
    expect((await kit.notices('INVESTOR', inv.holdings[0].investor_id, 'Approval granted'))[0].rendered_body).toMatch(/RERA registration approved/);
    ap = await as(ashaJar).get(`/api/v1/investor/projects/${inv.gid}/approvals`);
    expect(ap.body.approvals[1]).toMatchObject({ statusLabel: 'Approved', canViewLetter: true, number: 'PRM/KA/RERA/1251' });
    const letter = await as(ashaJar).get(`/api/v1/investor/approvals/${rera.body.id}/letter`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(letter.status).toBe(200);
    expect(letter.headers['content-type']).toBe('application/pdf');
    expect((letter.body as Buffer).equals(original)).toBe(false); // the stamped copy, never the original
    expect((letter.body as Buffer).length).toBeGreaterThan(original.length);
    expect((await as(raviJar).get(`/api/v1/investor/approvals/${rera.body.id}/letter`)).status).toBe(404); // another project's investor

    // A photo letter is watermarked too.
    const photo = await as(admin).post(`/api/v1/irm/admin/projects/${pid}/approvals`, { name: 'DC conversion order', status: 'APPROVED', approvedOn: TODAY });
    const png = await sharp({ create: { width: 200, height: 120, channels: 3, background: '#ffffff' } }).png().toBuffer();
    await as(admin).upload(`/api/v1/irm/admin/approvals/${photo.body.id}/letter`, {}, png, 'dc.png');
    const img = await as(ashaJar).get(`/api/v1/investor/approvals/${photo.body.id}/letter`);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');
  });

  it('templates can be edited and a project saved as a new template (Admin only)', async () => {
    const list = await as(md).get('/api/v1/irm/admin/templates');
    expect(list.body.map((t: any) => t.name)).toEqual(expect.arrayContaining(['Plotted development', 'Apartment', 'Villas', 'Custom']));
    const custom = list.body.find((t: any) => t.name === 'Custom');
    const body = { name: 'Farm land', kind: 'CUSTOM', phases: [{ name: 'Fencing', milestones: [{ name: 'Boundary fence', weight: 2, approvals: ['Survey sketch'] }, { name: 'Gate', proofRequired: false }] }] };
    expect((await as(md).post('/api/v1/irm/admin/templates', body)).status).toBe(403);
    const t = await as(admin).post('/api/v1/irm/admin/templates', body);
    expect(t.status).toBe(201);
    const back = await as(admin).get(`/api/v1/irm/admin/templates/${t.body.id}`);
    expect(back.body.phases[0].milestones).toEqual([
      { name: 'Boundary fence', weight: 2, proofRequired: true, approvals: ['Survey sketch'] },
      { name: 'Gate', weight: 1, proofRequired: false, approvals: [] },
    ]);
    expect(custom.phases).toBe(0);

    const pid = await kit.project(admin);
    await kit.setUp(admin, pid, 'Farm land');
    const v = await as(admin).get(`/api/v1/irm/admin/projects/${pid}`);
    expect(v.body.approvals.map((a: any) => a.name)).toEqual(['Survey sketch']);
    const saved = await as(admin).post(`/api/v1/irm/admin/projects/${pid}/save-template`, { name: 'Farm land v2' });
    expect(saved.status).toBe(200);
    const s2 = await as(admin).get(`/api/v1/irm/admin/templates/${saved.body.id}`);
    expect(s2.body.phases[0].milestones[0].approvals).toEqual(['Survey sketch']);
  });

  it('the Projects board shows progress, delays and money for every set-up project', async () => {
    const pid = await kit.project(admin);
    await kit.setUp(admin, pid, 'Plotted development');
    await kit.investment(admin, pid, 2000000, [person('Neha Rao', 50), person('Vikram Nair', 50)]);
    const b = await as(md).get('/api/v1/irm/admin/projects');
    expect(b.status).toBe(200);
    const row = b.body.projects.find((p: any) => p.projectId === pid);
    expect(row).toMatchObject({ kind: 'PLOTTED', kindLabel: 'Plotted', progress: 0, currentPhase: 'Land and title', investors: 2, investments: 1, committed: 2000000, collected: 500000 });
    expect(b.body.totals.active).toBeGreaterThan(0);
    // Not-yet-set-up published projects are offered for set-up.
    const fresh = await kit.project(admin);
    expect((await as(admin).get('/api/v1/irm/admin/projects')).body.notSetUp.map((p: any) => p.projectId)).toContain(fresh);
  });
});
