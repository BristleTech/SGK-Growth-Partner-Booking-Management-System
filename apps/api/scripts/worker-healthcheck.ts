/**
 * Phase 13 — container health check for the background worker (TS §30, §40). The worker has no HTTP port; it is healthy
 * when it is actually running jobs. Every job run is recorded in platform.job_runs (Phase 11) and the notification
 * dispatch job runs every 15 seconds, so a run started recently proves the worker is alive and can reach both Redis
 * (BullMQ delivered the job) and PostgreSQL (the run was recorded). Read-only.
 *
 * Usage: DATABASE_URL=… node dist/scripts/worker-healthcheck.js [maxAgeSeconds=120]
 * Exit 0 = healthy, 1 = no recent run, 2 = database unreachable.
 */
import { Client } from 'pg';

export async function lastJobRunAgeSeconds(client: Pick<Client, 'query'>): Promise<number | null> {
  const r = await client.query<{ age: string | null }>(
    `SELECT EXTRACT(EPOCH FROM (now() - max(started_at)))::bigint AS age FROM platform.job_runs`);
  return r.rows[0]?.age === null || r.rows[0]?.age === undefined ? null : Number(r.rows[0].age);
}

export function workerHealthy(ageSeconds: number | null, maxAgeSeconds: number): boolean {
  return ageSeconds !== null && ageSeconds <= maxAgeSeconds;
}

if (require.main === module) {
  const url = process.env.DATABASE_URL;
  const maxAge = Number(process.argv[2] ?? 120);
  if (!url || !Number.isFinite(maxAge) || maxAge <= 0) {
    console.error('usage: DATABASE_URL=… worker-healthcheck [maxAgeSeconds]');
    process.exit(2);
  }
  (async () => {
    const client = new Client({ connectionString: url, connectionTimeoutMillis: 5_000, statement_timeout: 5_000 });
    try {
      await client.connect();
    } catch {
      console.error('worker health: database unreachable');
      process.exit(2);
    }
    try {
      const age = await lastJobRunAgeSeconds(client);
      const ok = workerHealthy(age, maxAge);
      console.log(ok ? `worker healthy: last job run ${age}s ago` : `worker unhealthy: ${age === null ? 'no job run recorded' : `last job run ${age}s ago`} (limit ${maxAge}s)`);
      process.exit(ok ? 0 : 1);
    } finally {
      await client.end().catch(() => undefined);
    }
  })().catch(() => {
    console.error('worker health: check failed');
    process.exit(2);
  });
}
