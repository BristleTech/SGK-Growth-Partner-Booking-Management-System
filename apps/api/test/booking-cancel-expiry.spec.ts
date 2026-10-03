import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../src/audit/audit.service';
import { JobsService } from '../src/jobs/jobs.service';
import { startJobsRunner } from '../src/jobs/jobs-runner';
import { JOBS } from '../src/jobs/queue';
import { activePartner, api, holdAndBook } from './booking-helpers';
import { TestClock, createTestApp } from './helpers';
import { testPool } from './test-db';

/** Withdraw/cancel (P5-8), hold expiry and pending-request expiry jobs (P5-9), BullMQ worker (P5-13). Dates used: 2026-10-06 to 08. */
describe('Phase 5 — withdraw, expiry jobs and the BullMQ worker', () => {
  let app: INestApplication;
  let pool: Pool;
  let jobs: JobsService;
  const clock = new TestClock(new Date('2026-10-05T09:00:00+05:30'));
  const cellState = async (jar: Record<string, string>, date: string, cabin: string, slot: string) =>
    (await api(app, jar).get(`/api/v1/availability/${date}/${cabin}`)).body.cabin.slots.find((s: { code: string }) => s.code === slot).state;

  beforeAll(async () => {
    app = await createTestApp(clock);
    pool = testPool();
    jobs = new JobsService(pool, clock, app.get(AuditService));
  });
  beforeEach(() => clock.setIst('2026-10-05 09:00'));
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('withdraws a pending request: Cancelled, cell released, audited; cannot be cancelled twice', async () => {
    const p = await activePartner(app, pool);
    const other = await activePartner(app, pool);
    const { booking } = await holdAndBook(app, p.jar, { date: '2026-10-06', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-05' });
    expect(await cellState(other.jar, '2026-10-06', 'CAB-LOTUS', 'SGK-05')).toBe('UNAVAILABLE');
    const c = await api(app, p.jar).post(`/api/v1/bookings/${booking.body.referenceId}/cancel`);
    expect(c.body).toEqual({ status: 'CANCELLED' });
    expect(await cellState(other.jar, '2026-10-06', 'CAB-LOTUS', 'SGK-05')).toBe('AVAILABLE');
    expect((await api(app, p.jar).post(`/api/v1/bookings/${booking.body.referenceId}/cancel`)).body.error.code).toBe('INVALID_STATE_TRANSITION');
    const audit = await pool.query(`SELECT a.action, a.metadata->>'withdrawn' AS w FROM platform.audit_events a JOIN booking.bookings b ON b.id = a.entity_id WHERE b.reference_id = $1 ORDER BY a.id`, [booking.body.referenceId]);
    expect(audit.rows).toEqual([{ action: 'BOOKING_SUBMITTED', w: null }, { action: 'BOOKING_CANCELLED', w: 'true' }]);
    const detail = await api(app, p.jar).get(`/api/v1/bookings/${booking.body.referenceId}`);
    expect(detail.body).toMatchObject({ status: 'CANCELLED', canCancel: false });
  });

  it('allows withdraw/cancel only until the slot starts (P5-8)', async () => {
    const p = await activePartner(app, pool);
    const { booking } = await holdAndBook(app, p.jar, { date: '2026-10-06', cabinCode: 'CAB-NANDI', slotCode: 'SGK-01' });
    clock.setIst('2026-10-06 10:00');
    const late = await api(app, p.jar).post(`/api/v1/bookings/${booking.body.referenceId}/cancel`);
    expect(late.body.error.code).toBe('CANCELLATION_NOT_ALLOWED');
  });

  it('review-hold-expiry job releases holds whose 5 minutes have passed, and only those', async () => {
    const p = await activePartner(app, pool);
    const hold = await api(app, p.jar).post('/api/v1/booking-holds', { date: '2026-10-07', cabinCode: 'CAB-AAKASH', slotCode: 'SGK-02' });
    clock.setIst('2026-10-05 09:04');
    await jobs.expireReviewHolds();
    expect((await pool.query('SELECT active FROM booking.booking_resources WHERE id = $1', [hold.body.holdId])).rows[0].active).toBe(true);
    clock.setIst('2026-10-05 09:05');
    expect(await jobs.expireReviewHolds()).toBeGreaterThanOrEqual(1);
    expect((await pool.query('SELECT active, release_reason FROM booking.booking_resources WHERE id = $1', [hold.body.holdId])).rows[0]).toEqual({ active: false, release_reason: 'HOLD_EXPIRED' });
  });

  it('pending-booking-expiry job: a request still Under review when its slot starts becomes Expired and its cell is released (P5-9)', async () => {
    const p = await activePartner(app, pool);
    const { booking } = await holdAndBook(app, p.jar, { date: '2026-10-07', cabinCode: 'CAB-SURYA', slotCode: 'SGK-04' });
    clock.setIst('2026-10-07 14:59');
    await jobs.expirePendingBookings();
    expect((await api(app, p.jar).get(`/api/v1/bookings/${booking.body.referenceId}`)).body.status).toBe('UNDER_REVIEW');
    clock.setIst('2026-10-07 15:00');
    expect(await jobs.expirePendingBookings()).toBeGreaterThanOrEqual(1);
    const after = (await pool.query(
      `SELECT b.status, b.expired_at IS NOT NULL AS has_time, r.active, r.release_reason FROM booking.bookings b JOIN booking.booking_resources r ON r.booking_id = b.id WHERE b.reference_id = $1`,
      [booking.body.referenceId],
    )).rows[0];
    expect(after).toEqual({ status: 'EXPIRED', has_time: true, active: false, release_reason: 'EXPIRED' });
    const audit = await pool.query(`SELECT actor_type FROM platform.audit_events a JOIN booking.bookings b ON b.id = a.entity_id WHERE a.action = 'BOOKING_EXPIRED' AND b.reference_id = $1`, [booking.body.referenceId]);
    expect(audit.rows).toEqual([{ actor_type: 'SYSTEM_JOB' }]);
    expect(await jobs.expirePendingBookings()).toBe(0); // running again changes nothing
  });

  it('the BullMQ worker on Redis runs the jobs without any browser (P5-13)', async () => {
    const p = await activePartner(app, pool);
    const hold = await api(app, p.jar).post('/api/v1/booking-holds', { date: '2026-10-08', cabinCode: 'CAB-LOTUS', slotCode: 'SGK-07' });
    clock.setIst('2026-10-05 09:06');
    // A separate Redis database (1) so a developer's running worker (database 0) can never take the test's jobs.
    const base = (process.env.REDIS_URL ?? 'redis://localhost:6379').replace(/\/\d+$/, '');
    const runner = await startJobsRunner(jobs, `${base}/1`, { schedule: false });
    try {
      const job = await runner.queue.add(JOBS.reviewHoldExpiry.name, {});
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('job did not finish')), 10_000);
        const poll = setInterval(async () => {
          const state = await job.getState();
          if (state === 'completed') { clearInterval(poll); clearTimeout(t); resolve(); }
          if (state === 'failed') { clearInterval(poll); clearTimeout(t); reject(new Error('job failed')); }
        }, 100);
      });
    } finally {
      await runner.close();
    }
    expect((await pool.query('SELECT active FROM booking.booking_resources WHERE id = $1', [hold.body.holdId])).rows[0].active).toBe(false);
  });

  it('keeps the data-integrity rules at zero (DI-01, DI-09, DI-13, DI-14, DI-17, DI-20)', async () => {
    const q = async (sql: string) => Number((await pool.query(sql)).rows[0].n);
    expect(await q(`SELECT count(*) AS n FROM (SELECT 1 FROM booking.booking_resources WHERE active GROUP BY booking_date, cabin_id, slot_id HAVING count(*) > 1) x`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.bookings WHERE reference_year <> extract(year FROM booking_date) OR reference_id !~ '^SGK-GP-\\d{4}-\\d{6,}$'`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.bookings b JOIN master.cabins c ON c.id = b.cabin_id WHERE 1 + b.guest_count > c.capacity_total`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.bookings b WHERE b.guest_count <> (SELECT count(*) FROM booking.booking_guests g WHERE g.booking_id = b.id)`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.booking_special_requirements r JOIN booking.bookings b ON b.id = r.booking_id JOIN master.cabins c ON c.id = b.cabin_id
                    JOIN master.reference_options o ON o.list_key = 'SPECIAL_REQUIREMENT' AND o.code = r.requirement_code WHERE o.requires_presentation_screen AND NOT c.has_presentation_screen`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM (SELECT 1 FROM booking.bookings WHERE status IN ('UNDER_REVIEW', 'AWAITING_LEADERSHIP', 'NEW_SLOT_SUGGESTED', 'AWAITING_CONFIRMATION', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'NO_SHOW')
                    GROUP BY growth_partner_id, booking_date HAVING count(*) > 1) x`)).toBe(0);
    expect(await q(`SELECT count(*) AS n FROM booking.booking_resources r JOIN booking.bookings b ON b.id = r.booking_id WHERE r.active AND b.status IN ('REJECTED', 'CANCELLED', 'DECLINED', 'EXPIRED', 'RESCHEDULED')`)).toBe(0);
  });
});
