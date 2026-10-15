import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { migrate, pendingMigrations, resolveMigrationsDir } from '../scripts/migrate';
import { lastJobRunAgeSeconds, workerHealthy } from '../scripts/worker-healthcheck';
import { testDatabaseUrl } from './test-db';

/**
 * Phase 13 — deployment safety of the migration runner and the worker health check.
 * Uses its own throw-away database next to the test database (never dev, staging or production).
 */
const REAL_DIR = join(__dirname, '..', 'db', 'migrations');
const MIGRATION_COUNT = readdirSync(REAL_DIR).filter((f) => f.endsWith('.sql')).length;

function scratchUrl(name: string): string {
  const u = new URL(testDatabaseUrl());
  u.pathname = `/${name}`;
  return u.toString();
}
async function admin<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const u = new URL(testDatabaseUrl());
  u.pathname = '/postgres';
  const c = new Client({ connectionString: u.toString() });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

describe('Phase 13 — migration runner for deployments', () => {
  it('finds the SQL folder from ts-node (scripts/), from the compiled build (dist/scripts/) and from MIGRATIONS_DIR', () => {
    const apiRoot = join(__dirname, '..');
    expect(resolveMigrationsDir(join(apiRoot, 'scripts'), {})).toBe(REAL_DIR);
    expect(resolveMigrationsDir(join(apiRoot, 'dist', 'scripts'), {})).toBe(REAL_DIR); // compiled: two levels up
    const custom = mkdtempSync(join(tmpdir(), 'sgk-mig-'));
    writeFileSync(join(custom, '0001_x.sql'), 'SELECT 1;');
    expect(resolveMigrationsDir('/nowhere', { MIGRATIONS_DIR: custom })).toBe(custom);
  });

  it('a missing or empty folder is an error, never "nothing to apply"', () => {
    const empty = mkdtempSync(join(tmpdir(), 'sgk-mig-empty-'));
    mkdirSync(join(empty, 'db', 'migrations'), { recursive: true });
    expect(() => resolveMigrationsDir(join(empty, 'scripts'), {})).toThrow(/No migration files found/);
    expect(() => resolveMigrationsDir('/nowhere', { MIGRATIONS_DIR: join(empty, 'db', 'migrations') })).toThrow(/No migration files found/);
  });

  it('two runners at the same time (e.g. a retried deploy) apply every migration exactly once; --check then reports nothing pending', async () => {
    const name = `sgk_test_deploy_${process.pid}`;
    const url = scratchUrl(name);
    await admin((c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).then(() => c.query(`CREATE DATABASE ${name}`)));
    try {
      expect(await pendingMigrations(url, REAL_DIR)).toHaveLength(MIGRATION_COUNT); // empty database: all pending
      const [a, b] = await Promise.all([migrate(url, () => undefined, REAL_DIR), migrate(url, () => undefined, REAL_DIR)]);
      expect(a.length + b.length).toBe(MIGRATION_COUNT);
      expect(Math.min(a.length, b.length)).toBe(0); // the second runner waited for the lock, then found nothing to do
      expect(await pendingMigrations(url, REAL_DIR)).toEqual([]);
      const c = new Client({ connectionString: url });
      await c.connect();
      try {
        const rows = (await c.query('SELECT name FROM public.schema_migrations ORDER BY name')).rows.map((r) => r.name);
        expect(rows).toEqual(readdirSync(REAL_DIR).filter((f) => f.endsWith('.sql')).sort());
        expect((await c.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory'`)).rows[0].n).toBe(0); // lock released
      } finally {
        await c.end();
      }
      expect(await migrate(url, () => undefined, REAL_DIR)).toEqual([]); // re-run is a no-op
    } finally {
      await admin((c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
    }
  });

  it('a failing migration rolls back, records nothing, releases the lock and stops the run', async () => {
    const name = `sgk_test_deploy_fail_${process.pid}`;
    const url = scratchUrl(name);
    const dir = mkdtempSync(join(tmpdir(), 'sgk-mig-fail-'));
    writeFileSync(join(dir, '0001_ok.sql'), 'CREATE TABLE public.t1 (id int);');
    writeFileSync(join(dir, '0002_bad.sql'), 'CREATE TABLE public.t2 (id int); SELECT no_such_function();');
    writeFileSync(join(dir, '0003_after.sql'), 'CREATE TABLE public.t3 (id int);');
    await admin((c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).then(() => c.query(`CREATE DATABASE ${name}`)));
    try {
      await expect(migrate(url, () => undefined, dir)).rejects.toThrow(/Migration 0002_bad.sql failed/);
      expect(await pendingMigrations(url, dir)).toEqual(['0002_bad.sql', '0003_after.sql']);
      const c = new Client({ connectionString: url });
      await c.connect();
      try {
        expect((await c.query(`SELECT to_regclass('public.t2') AS t`)).rows[0].t).toBeNull(); // rolled back
        expect((await c.query(`SELECT to_regclass('public.t3') AS t`)).rows[0].t).toBeNull(); // never reached
        expect((await c.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory'`)).rows[0].n).toBe(0);
      } finally {
        await c.end();
      }
    } finally {
      await admin((c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
    }
  });
});

describe('Phase 13 — worker container health check', () => {
  it('healthy only when a job run started recently', async () => {
    const c = new Client({ connectionString: testDatabaseUrl() });
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query('DELETE FROM platform.job_runs');
      expect(await lastJobRunAgeSeconds(c)).toBeNull();
      expect(workerHealthy(null, 120)).toBe(false);
      await c.query(`INSERT INTO platform.job_runs (job, started_at) VALUES ('notification-dispatch', now() - interval '10 minutes')`);
      const old = await lastJobRunAgeSeconds(c);
      expect(old).toBeGreaterThanOrEqual(599);
      expect(workerHealthy(old, 120)).toBe(false);
      await c.query(`INSERT INTO platform.job_runs (job, started_at) VALUES ('notification-dispatch', now() - interval '5 seconds')`);
      const fresh = await lastJobRunAgeSeconds(c);
      expect(fresh).toBeLessThanOrEqual(6);
      expect(workerHealthy(fresh, 120)).toBe(true);
    } finally {
      await c.query('ROLLBACK');
      await c.end();
    }
  });
});
