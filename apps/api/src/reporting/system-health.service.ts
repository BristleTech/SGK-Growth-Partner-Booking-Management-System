import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { CLOCK, Clock } from '../availability/clock';
import { PG_POOL } from '../database/database.module';
import { JOB_INTERVALS } from '../jobs/job-runs';

/** System health (TS §40; P11-10, P11-17, P11-18). Read-only. OK / Late (no success within 3× interval) / Failing (last 3 runs failed). */
@Injectable()
export class SystemHealthService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, @Inject(CLOCK) private readonly clock: Clock) {}

  async get() {
    const now = this.clock.now();
    const jobs = [];
    for (const [job, j] of Object.entries(JOB_INTERVALS)) {
      const last3 = (await this.pool.query(`SELECT outcome FROM platform.job_runs WHERE job = $1 AND outcome <> 'RUNNING' ORDER BY started_at DESC LIMIT 3`, [job])).rows;
      const x = (await this.pool.query(
        `SELECT max(started_at) AS last_run, max(finished_at) FILTER (WHERE outcome = 'OK') AS last_success,
                count(*) FILTER (WHERE started_at > $2)::int AS runs_24h, count(*) FILTER (WHERE started_at > $2 AND outcome = 'FAILED')::int AS failures_24h
           FROM platform.job_runs WHERE job = $1`, [job, new Date(now.getTime() - 86_400_000)])).rows[0];
      const failing = last3.length === 3 && last3.every((r) => r.outcome === 'FAILED');
      const late = !x.last_success || now.getTime() - new Date(x.last_success).getTime() > 3 * j.everyMs;
      jobs.push({ job, label: j.label, everyMs: j.everyMs, lastRun: x.last_run?.toISOString() ?? null, lastSuccess: x.last_success?.toISOString() ?? null,
        runs24h: x.runs_24h, failures24h: x.failures_24h, status: failing ? 'FAILING' : late ? 'LATE' : 'OK' });
    }
    const fail = (await this.pool.query(`SELECT job, finished_at, error_message FROM platform.job_runs WHERE outcome = 'FAILED' ORDER BY finished_at DESC LIMIT 1`)).rows[0];
    const lastSeen = (await this.pool.query(`SELECT max(started_at) AS t FROM platform.job_runs`)).rows[0].t;
    const q = (await this.pool.query(`SELECT finished_at, details FROM platform.job_runs WHERE job = 'notification-dispatch' AND outcome = 'OK' AND details ? 'queue' ORDER BY started_at DESC LIMIT 1`)).rows[0];
    const fresh = q && now.getTime() - new Date(q.finished_at).getTime() <= 120_000;
    // System health must still load when a monitored component is failing: the notification counts degrade to null.
    const ntf = (await this.pool.query(
      `SELECT count(*) FILTER (WHERE status = 'QUEUED' AND attempts = 0)::int AS queued, count(*) FILTER (WHERE status IN ('QUEUED', 'SENDING') AND attempts > 0)::int AS retrying,
              count(*) FILTER (WHERE status = 'FAILED')::int AS failed, count(*) FILTER (WHERE status = 'SKIPPED' AND skip_reason = 'CHANNEL_INACTIVE')::int AS skipped_inactive
         FROM platform.notifications`).catch(() => ({ rows: [null] }))).rows[0];
    const rec = (await this.pool.query(`SELECT finished_at, details FROM platform.job_runs WHERE job = 'stale-resource-reconciliation' AND outcome = 'OK' ORDER BY started_at DESC LIMIT 1`)).rows[0];
    return {
      now: now.toISOString(), overall: jobs.some((j) => j.status !== 'OK') ? 'ATTENTION' : 'OK', jobs,
      latestFailure: fail ? { job: fail.job, label: JOB_INTERVALS[fail.job]?.label ?? fail.job, at: fail.finished_at?.toISOString() ?? null, message: fail.error_message } : null,
      workerLastSeen: lastSeen ? new Date(lastSeen).toISOString() : null,
      queue: fresh ? { ...q.details.queue, reportedAt: q.finished_at.toISOString() } : null,
      notifications: ntf ? { queued: ntf.queued, retrying: ntf.retrying, failed: ntf.failed, skippedChannelInactive: ntf.skipped_inactive } : null,
      reconciliation: rec ? { lastCheck: rec.finished_at.toISOString(), mismatches: rec.details.findings ?? [] } : null,
    };
  }
}
