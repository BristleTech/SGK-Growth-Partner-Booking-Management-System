import { Logger } from '@nestjs/common';
import { Job, Queue, Worker } from 'bullmq';
import { JobsService } from './jobs.service';
import { IrmJobsService } from './irm-jobs.service';
import { NotificationDispatcher } from '../notifications/notification-dispatcher';
import { JOBS, QUEUE_NAME, redisConnection } from './queue';
import { Pool } from 'pg';
import { RecycleBinService } from '../recycle-bin/recycle-bin.service';
import { reconcile, recordRun } from './job-runs';

/** Schedules the repeating jobs and processes them. Used by the worker process (src/worker.ts) and tests. */
/**
 * Phase 11: with `pool`, every run is recorded in platform.job_runs (System health); the jobs themselves are unchanged.
 */
export async function startJobsRunner(jobs: JobsService, redisUrl: string, opts: { schedule?: boolean } = {}, notifications?: NotificationDispatcher, pool?: Pool, irm?: IrmJobsService, bin?: RecycleBinService) {
  const connection = redisConnection(redisUrl);
  const queue = new Queue(QUEUE_NAME, { connection });
  const logger = new Logger('Worker');
  if (opts.schedule !== false) {
    for (const j of Object.values(JOBS)) {
      await queue.upsertJobScheduler(j.name, { every: j.everyMs }, { name: j.name, opts: { removeOnComplete: 100, removeOnFail: 500 } });
    }
  }
  const worker = new Worker(
    QUEUE_NAME,
    async (job: Job) => {
      const run = async (): Promise<unknown> => {
        if (job.name === JOBS.reviewHoldExpiry.name) return jobs.expireReviewHolds();
        if (job.name === JOBS.pendingBookingExpiry.name) return jobs.expirePendingBookings();
        if (job.name === JOBS.suggestedSlotExpiry.name) return jobs.expireSuggestedSlots();
        if (job.name === JOBS.notificationDispatch.name) return notifications ? notifications.run() : 0;
        if (job.name === JOBS.reconciliation.name) return pool ? reconcile(pool, new Date()) : { rows: 0, findings: [] };
        if (job.name === JOBS.prmReminders.name) return jobs.prmReminders();
        if (job.name === JOBS.irmJobs.name) return irm ? irm.run() : {};
        if (job.name === JOBS.recycleBinPurge.name) return bin ? bin.purgeDue() : 0;
        throw new Error(`Unknown job ${job.name}`);
      };
      if (!pool) return run();
      return recordRun(pool, job.name, () => new Date(), run, async (r) => {
        if (job.name === JOBS.reconciliation.name) return { findings: (r as { findings: unknown[] }).findings };
        if (job.name === JOBS.notificationDispatch.name) {
          const c = await queue.getJobCounts('waiting', 'delayed', 'failed').catch(() => null);
          return c ? { queue: { waiting: c.waiting ?? 0, delayed: c.delayed ?? 0, failed: c.failed ?? 0 } } : {};
        }
        return {};
      });
    },
    { connection, concurrency: 1 },
  );
  worker.on('failed', (job, err) => logger.error(`${job?.name} failed: ${err.message}`));
  return {
    queue,
    worker,
    async close() {
      await worker.close();
      await queue.close();
    },
  };
}
