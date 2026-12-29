import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../src/audit/audit.service';
import { cleanError, reconcile, recordRun } from '../src/jobs/job-runs';
import { startJobsRunner } from '../src/jobs/jobs-runner';
import { JobsService } from '../src/jobs/jobs.service';
import { JOBS } from '../src/jobs/queue';
import { NotificationDispatcher } from '../src/notifications/notification-dispatcher';
import { api } from './booking-helpers';
import { TestClock, createTestApp } from './helpers';
import { A, confirmed } from './ops-helpers';
import { testPool } from './test-db';
import { Staff, request, staffJars } from './workflow-helpers';

/** Phase 11 — audit viewer, audit of audit access, System health, job-run recording and detect-only reconciliation. Clock: 14 Jun 2027 IST. */
describe('Phase 11 — audit viewer, System health, job runs, reconciliation', () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Staff;
  const clock = new TestClock(new Date('2027-06-14T09:00:00+05:30'));

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    s = await staffJars(app, pool);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('audit search: exact action code, Booking Reference, category, actor, dates; 50 per page, newest first; each submitted search is itself recorded', async () => {
    const r = await confirmed(app, pool, s, { date: '2027-06-15', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-01', dm: 'NONE' });
    const before = Number((await pool.query(`SELECT count(*) FROM platform.audit_events WHERE action = 'AUDIT_LOG_SEARCHED'`)).rows[0].count);
    const byRef = await A(app, s.admin).get(`/api/v1/admin/audit?submitted=true&entity=${r.ref}`);
    expect(byRef.body.items.map((x: { action: string }) => x.action)).toEqual(expect.arrayContaining(['BOOKING_SUBMITTED', 'BOOKING_CONFIRMED', 'QR_PASS_ISSUED']));
    expect(byRef.body.items.every((x: { entity: { referenceId: string } }) => x.entity.referenceId === r.ref)).toBe(true);
    const times = byRef.body.items.map((x: { occurredAt: string; id: string }) => `${x.occurredAt}|${x.id.padStart(12, '0')}`);
    expect([...times].sort().reverse()).toEqual(times);
    const exact = await A(app, s.admin).get(`/api/v1/admin/audit?submitted=true&action=BOOKING_CONFIRMED&entity=${r.ref}`);
    expect(exact.body.items.map((x: { action: string }) => x.action)).toEqual(['BOOKING_CONFIRMED']);
    expect((await A(app, s.admin).get(`/api/v1/admin/audit?submitted=true&action=BOOKING_CONF`)).body.items).toEqual([]); // exact code, not a prefix
    expect((await A(app, s.admin).get(`/api/v1/admin/audit?submitted=true&action=booking confirmed`)).body.error.details.fields.action).toBeDefined();
    for (let i = 0; i < 60; i++) await pool.query(`INSERT INTO platform.audit_events (category, actor_type, action, entity_type) VALUES ('BUSINESS', 'SYSTEM_JOB', 'TEST_PAGING_FILL', 'test')`);
    const all = await A(app, s.admin).get('/api/v1/admin/audit?submitted=true');
    expect(all.body.pageSize).toBe(50);
    expect(all.body.items.length).toBe(50);
    expect((await A(app, s.admin).get('/api/v1/admin/audit?submitted=true&page=2')).body.items[0].id).not.toBe(all.body.items[0].id);
    expect((await A(app, s.admin).get('/api/v1/admin/audit?submitted=true&category=SECURITY')).body.items.every((x: { category: string }) => x.category === 'SECURITY')).toBe(true);
    expect((await A(app, s.admin).get('/api/v1/admin/audit?submitted=true&actor=system')).body.items.every((x: { actor: { type: string } }) => x.actor.type === 'SYSTEM_JOB')).toBe(true);
    const sys = (await A(app, s.admin).get(`/api/v1/admin/audit?submitted=true&from=2099-01-01&to=2099-01-02`)).body;
    expect(sys.total).toBe(0);
    const after = Number((await pool.query(`SELECT count(*) FROM platform.audit_events WHERE action = 'AUDIT_LOG_SEARCHED'`)).rows[0].count);
    expect(after - before).toBe(8); // one per submitted request (the invalid one is refused before searching)
    const rec = (await pool.query(`SELECT category, actor_id, metadata FROM platform.audit_events WHERE action = 'AUDIT_LOG_SEARCHED' ORDER BY id DESC LIMIT 1`)).rows[0];
    expect(rec).toMatchObject({ category: 'SECURITY', metadata: { filters: { from: '2099-01-01', to: '2099-01-02' }, page: 1, results: 0 } });
    expect((await A(app, s.admin).get('/api/v1/admin/audit/actions')).body).toEqual(expect.arrayContaining(['BOOKING_CONFIRMED', 'AUDIT_LOG_SEARCHED']));
  });

  it('opening the page loads the default list WITHOUT a security record; only submitted searches and page changes are recorded', async () => {
    const count = async () => Number((await pool.query(`SELECT count(*) FROM platform.audit_events WHERE action = 'AUDIT_LOG_SEARCHED'`)).rows[0].count);
    const c0 = await count();
    const pageLoad = await A(app, s.admin).get('/api/v1/admin/audit?from=2027-06-14&to=2027-06-14'); // what the screen requests on load
    expect(pageLoad.status).toBe(200);
    expect(await count()).toBe(c0);
    await A(app, s.admin).get('/api/v1/admin/audit?submitted=true&from=2027-06-14&to=2027-06-14'); // Search pressed
    expect(await count()).toBe(c0 + 1);
    await A(app, s.admin).get('/api/v1/admin/audit?submitted=true&from=2027-06-14&to=2027-06-14&page=2'); // page change
    expect(await count()).toBe(c0 + 2);
    await A(app, s.admin).get('/api/v1/admin/audit?submitted=false');
    expect(await count()).toBe(c0 + 2);
  });

  it('opening a record shows IP, user agent, before/after and details; the opening is recorded; the log cannot be changed', async () => {
    const r = await request(app, pool, { date: '2027-06-15', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01', dm: 'NONE' });
    await A(app, s.admin).post(`/api/v1/admin/bookings/${r.id}/confirm`, { verified: true });
    const id = (await pool.query(`SELECT id FROM platform.audit_events WHERE entity_id = $1 AND action = 'BOOKING_CONFIRMED'`, [r.id])).rows[0].id;
    const d = (await A(app, s.admin).get(`/api/v1/admin/audit/${id}`)).body;
    expect(d).toMatchObject({ action: 'BOOKING_CONFIRMED', category: 'BUSINESS', actor: { type: 'STAFF', role: 'ADMIN' }, entity: { type: 'booking', referenceId: r.ref } });
    expect(d.before).toEqual({ status: 'UNDER_REVIEW' });
    expect(d.after).toEqual({ status: 'CONFIRMED' });
    expect(d).toHaveProperty('ip');
    expect(d).toHaveProperty('userAgent');
    const v = (await pool.query(`SELECT category, metadata FROM platform.audit_events WHERE action = 'AUDIT_RECORD_VIEWED' ORDER BY id DESC LIMIT 1`)).rows[0];
    expect(v).toEqual({ category: 'SECURITY', metadata: { recordId: String(id), recordAction: 'BOOKING_CONFIRMED' } });
    await expect(pool.query(`UPDATE platform.audit_events SET action = 'X' WHERE id = $1`, [id])).rejects.toThrow(/immutable/);
    await expect(pool.query(`DELETE FROM platform.audit_events WHERE id = $1`, [id])).rejects.toThrow(/immutable/);
    for (const m of ['post', 'put', 'patch', 'delete'] as const) {
      expect([401, 403, 404]).toContain((await require('supertest')(app.getHttpServer())[m](`/api/v1/admin/audit/${id}`)).status);
    }
    expect((await A(app, s.admin).get('/api/v1/admin/audit/abc')).status).toBe(404);
  });

  it('export: every record matching the filters (not one page), list columns only, at most 5,000; the export is itself recorded', async () => {
    for (let i = 0; i < 70; i++) await pool.query(`INSERT INTO platform.audit_events (category, actor_type, action, entity_type) VALUES ('BUSINESS', 'SYSTEM_JOB', 'TEST_EXPORT_FILL', 'test')`);
    const res = await A(app, s.admin).post('/api/v1/admin/audit/export', { format: 'EXCEL', action: 'TEST_EXPORT_FILL' });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(70);
    expect(res.body.items).toHaveLength(70); // all of them, not the 50 of one page
    expect(Object.keys(res.body.items[0]).sort()).toEqual(['action', 'actor', 'category', 'entity', 'id', 'ip', 'occurredAt']); // no user agent, no before/after
    const rec = (await pool.query(`SELECT category, metadata FROM platform.audit_events WHERE action = 'AUDIT_LOG_EXPORTED' ORDER BY id DESC LIMIT 1`)).rows[0];
    expect(rec).toEqual({ category: 'SECURITY', metadata: { format: 'EXCEL', filters: { action: 'TEST_EXPORT_FILL' }, records: 70 } });
    expect((await A(app, s.admin).post('/api/v1/admin/audit/export', { format: 'CSV' })).body.error.details.fields.format).toBeDefined();
    expect((await A(app, s.admin).post('/api/v1/admin/audit/export', { format: 'PDF', action: 'not a code' })).body.error.details.fields.action).toBeDefined();
    await pool.query(`INSERT INTO platform.audit_events (category, actor_type, action, entity_type) SELECT 'BUSINESS', 'SYSTEM_JOB', 'TEST_EXPORT_CAP', 'test' FROM generate_series(1, 5000)`);
    expect((await A(app, s.admin).post('/api/v1/admin/audit/export', { format: 'PDF', action: 'TEST_EXPORT_CAP' })).body.items).toHaveLength(5000); // exactly the limit: allowed
    await pool.query(`INSERT INTO platform.audit_events (category, actor_type, action, entity_type) VALUES ('BUSINESS', 'SYSTEM_JOB', 'TEST_EXPORT_CAP', 'test')`);
    const big = await A(app, s.admin).post('/api/v1/admin/audit/export', { format: 'PDF', action: 'TEST_EXPORT_CAP' });
    expect(big.body.error.details.fields.export).toMatch(/5,001 records\. Narrow it/);
    for (const jar of [s.RECEPTION, s.MD, s.CEO, s.BDM]) expect((await A(app, jar).post('/api/v1/admin/audit/export', { format: 'PDF' })).status).toBe(403);
  });

  it('job runs: OK / Late / Failing at controlled times; failures stored only as cleaned short messages', async () => {
    await pool.query(`DELETE FROM platform.job_runs`);
    const now = clock.now().getTime();
    const ins = (job: string, agoMs: number, outcome: string, err: string | null = null) =>
      pool.query(`INSERT INTO platform.job_runs (job, started_at, finished_at, outcome, error_message) VALUES ($1, $2, $2, $3, $4)`, [job, new Date(now - agoMs), outcome, err]);
    await ins('review-hold-expiry', 20_000, 'OK');                         // OK
    await ins('pending-booking-expiry', 200_000, 'OK');                    // last success 200 s ago > 3 × 60 s → Late
    for (const a of [10_000, 70_000, 130_000]) await ins('alternative-slot-hold-expiry', a, 'FAILED', 'Database connection lost'); // Failing
    await ins('notification-dispatch', 10_000, 'OK');
    await pool.query(`UPDATE platform.job_runs SET details = '{"queue":{"waiting":2,"delayed":1,"failed":0}}' WHERE job = 'notification-dispatch'`);
    await ins('stale-resource-reconciliation', 600_000, 'OK');
    await ins('recycle-bin-purge', 600_000, 'OK');
    const h = (await A(app, s.admin).get('/api/v1/admin/system/health')).body;
    const st = Object.fromEntries(h.jobs.map((j: { job: string; status: string }) => [j.job, j.status]));
    expect(st).toEqual({ 'review-hold-expiry': 'OK', 'pending-booking-expiry': 'LATE', 'alternative-slot-hold-expiry': 'FAILING', 'notification-dispatch': 'OK', 'stale-resource-reconciliation': 'OK', 'recycle-bin-purge': 'OK' });
    expect(h.overall).toBe('ATTENTION');
    expect(h.latestFailure).toMatchObject({ job: 'alternative-slot-hold-expiry', message: 'Database connection lost' });
    expect(h.queue).toMatchObject({ waiting: 2, delayed: 1, failed: 0 });
    expect(h.workerLastSeen).toBe(new Date(now - 10_000).toISOString());
    expect(Object.keys(h.notifications).sort()).toEqual(['failed', 'queued', 'retrying', 'skippedChannelInactive']);
    // cleaning: never SQL, values, tokens or stacks
    const pgErr = Object.assign(new Error(`duplicate key value violates unique constraint "x" DETAIL: Key (mobile)=(+919876543210) already exists. INSERT INTO secret VALUES ('token-abc')`), { code: '23505' });
    expect(cleanError(pgErr)).toBe('Database error 23505');
    expect(cleanError(Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }))).toBe('Statement timeout');
    expect(cleanError(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6379'), { code: 'ECONNREFUSED' }))).toBe('Redis unavailable');
    expect(cleanError(new Error('Bearer abc.def.ghi failed for user priya@sgk'))).toBe('Unexpected error');
    await expect(recordRun(pool, 'review-hold-expiry', () => clock.now(), async () => { throw pgErr; })).rejects.toBe(pgErr);
    const stored = (await pool.query(`SELECT outcome, error_message FROM platform.job_runs WHERE job = 'review-hold-expiry' ORDER BY id DESC LIMIT 1`)).rows[0];
    expect(stored).toEqual({ outcome: 'FAILED', error_message: 'Database error 23505' });
    expect(await recordRun(pool, 'review-hold-expiry', () => clock.now(), async () => 3)).toBe(3);
    expect((await pool.query(`SELECT outcome, rows_affected FROM platform.job_runs WHERE job = 'review-hold-expiry' ORDER BY id DESC LIMIT 1`)).rows[0]).toEqual({ outcome: 'OK', rows_affected: 3 });
    for (const jar of [s.RECEPTION, s.MD]) expect((await A(app, jar).get('/api/v1/admin/system/health')).status).toBe(403);
    for (const jar of [s.RECEPTION, s.CEO]) expect((await A(app, jar).get('/api/v1/admin/audit')).status).toBe(403);
  });

  it('reconciliation is DETECT-ONLY: finds each kind, reports the Booking Reference, changes no business data; keeps 90 days of job history', async () => {
    const c = await request(app, pool, { date: '2027-06-16', cabinCode: 'CAB-VAJRA', slotCode: 'SGK-04', dm: 'NONE' });
    await api(app, c.p.jar).post(`/api/v1/bookings/${c.ref}/cancel`);
    const res = (await pool.query(`SELECT id FROM booking.booking_resources WHERE booking_id = $1`, [c.id])).rows[0].id;
    await pool.query(`UPDATE booking.booking_resources SET active = true, released_at = NULL, release_reason = NULL WHERE id = $1`, [res]); // seeded stale reservation
    const checksum = async () => (await pool.query(`SELECT md5(string_agg(t, '|' ORDER BY t)) AS m FROM (
        SELECT b::text AS t FROM booking.bookings b UNION ALL SELECT r::text FROM booking.booking_resources r UNION ALL SELECT q::text FROM booking.qr_passes q
        UNION ALL SELECT n::text FROM platform.notifications n UNION ALL SELECT g::text FROM partner.growth_partners g) x`)).rows[0].m;
    try {
      await pool.query(`INSERT INTO platform.job_runs (job, started_at, outcome) VALUES ('review-hold-expiry', $1, 'OK'), ('review-hold-expiry', $2, 'OK')`,
        [new Date(clock.now().getTime() - 91 * 86_400_000), new Date(clock.now().getTime() - 89 * 86_400_000)]);
      const before = await checksum();
      const r = await recordRun(pool, 'stale-resource-reconciliation', () => clock.now(), () => reconcile(pool, clock.now()), (x) => ({ findings: x.findings }));
      expect(await checksum()).toBe(before);
      expect(r.findings).toEqual(expect.arrayContaining([{ kind: 'ACTIVE_RESERVATION_ON_CLOSED_BOOKING', bookingId: c.id, referenceId: c.ref }]));
      const h = (await A(app, s.admin).get('/api/v1/admin/system/health')).body;
      expect(h.reconciliation.mismatches).toEqual(expect.arrayContaining([expect.objectContaining({ referenceId: c.ref })]));
      const old = (await pool.query(`SELECT count(*)::int AS n FROM platform.job_runs WHERE started_at < $1`, [new Date(clock.now().getTime() - 90 * 86_400_000)])).rows[0].n;
      expect(old).toBe(0);
      expect((await pool.query(`SELECT count(*)::int AS n FROM platform.job_runs WHERE started_at < $1`, [new Date(clock.now().getTime() - 88 * 86_400_000)])).rows[0].n).toBe(1);
    } finally {
      await pool.query(`UPDATE booking.booking_resources SET active = false, released_at = now(), release_reason = 'CANCELLED' WHERE id = $1`, [res]);
    }
  });

  it('the BullMQ worker records every run (jobs unchanged), including queue counts and reconciliation findings', async () => {
    await pool.query(`DELETE FROM platform.job_runs`);
    const base = (process.env.REDIS_URL ?? 'redis://localhost:6379').replace(/\/\d+$/, '');
    const runner = await startJobsRunner(new JobsService(pool, clock, app.get(AuditService)), `${base}/2`, { schedule: false }, app.get(NotificationDispatcher), pool);
    try {
      const wait = async (name: string) => {
        const job = await runner.queue.add(name, {});
        for (let i = 0; i < 100; i++) {
          const st = await job.getState();
          if (st === 'completed' || st === 'failed') return st;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error('job did not finish');
      };
      expect(await wait(JOBS.reviewHoldExpiry.name)).toBe('completed');
      expect(await wait(JOBS.notificationDispatch.name)).toBe('completed');
      expect(await wait(JOBS.reconciliation.name)).toBe('completed');
      const rows = (await pool.query(`SELECT job, outcome, details FROM platform.job_runs ORDER BY id`)).rows;
      expect(rows.map((r) => `${r.job}:${r.outcome}`)).toEqual(['review-hold-expiry:OK', 'notification-dispatch:OK', 'stale-resource-reconciliation:OK']);
      expect(rows[1].details.queue).toEqual(expect.objectContaining({ waiting: expect.any(Number), delayed: expect.any(Number), failed: expect.any(Number) }));
      expect(rows[2].details).toHaveProperty('findings');
    } finally {
      await runner.close();
    }
  });
});
