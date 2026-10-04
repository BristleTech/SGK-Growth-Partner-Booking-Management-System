import { Logger } from '@nestjs/common';
import { Job, Queue, Worker } from 'bullmq';
import { JobsService } from './jobs.service';
import { NotificationDispatcher } from '../notifications/notification-dispatcher';
import { JOBS, QUEUE_NAME, redisConnection } from './queue';

/** Schedules the repeating jobs and processes them. Used by the worker process (src/worker.ts) and tests. */
export async function startJobsRunner(jobs: JobsService, redisUrl: string, opts: { schedule?: boolean } = {}, notifications?: NotificationDispatcher) {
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
      if (job.name === JOBS.reviewHoldExpiry.name) return jobs.expireReviewHolds();
      if (job.name === JOBS.pendingBookingExpiry.name) return jobs.expirePendingBookings();
      if (job.name === JOBS.suggestedSlotExpiry.name) return jobs.expireSuggestedSlots();
      if (job.name === JOBS.notificationDispatch.name) return notifications ? notifications.run() : 0;
      throw new Error(`Unknown job ${job.name}`);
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
