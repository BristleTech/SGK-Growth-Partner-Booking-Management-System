import { Inject, Injectable, Logger } from '@nestjs/common';
import { Pool } from 'pg';
import { AuditService } from '../audit/audit.service';
import { CLOCK, Clock } from '../availability/clock';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { PG_POOL } from '../database/database.module';
import { Sender, TestDriverSender } from './senders';

export const MAX_ATTEMPTS = 6;

/**
 * notification-dispatch / notification-retry (TS §30). Safe with several workers: rows are claimed with
 * FOR UPDATE SKIP LOCKED and every update is guarded by status and attempt number.
 *  - scheduled in-app rows: re-checked for relevance just before sending (else SKIPPED · No longer relevant);
 *  - external rows: an inactive channel is SKIPPED without calling any sender (N18);
 *  - retries: immediate, +1, +5, +15, +60, +240 minutes — 6 attempts — then FAILED (N13/N17).
 */
@Injectable()
export class NotificationDispatcher {
  private readonly logger = new Logger('Notifications');
  private readonly testDriver: Sender;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {
    this.testDriver = new TestDriverSender(config.notifyTestOutboxFile);
  }

  private senderFor(channel: string): Sender | null {
    const d = this.config.notifyDrivers[channel as 'SMS' | 'WHATSAPP' | 'EMAIL'];
    return d === 'test' ? this.testDriver : null; // Phase 9: no real providers exist
  }

  private async settings() {
    const { rows } = await this.pool.query(`SELECT key, value FROM platform.system_settings WHERE key IN ('notification_retry_delays_minutes', 'notification_claim_seconds')`);
    const v = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return { delays: (v.notification_retry_delays_minutes as number[]) ?? [1, 5, 15, 60, 240], claimSeconds: (v.notification_claim_seconds as number) ?? 120 };
  }

  /** One pass: recover stuck claims, claim due rows, process them. Returns how many rows were processed. */
  async run(limit = 50): Promise<number> {
    const now = this.clock.now();
    const s = await this.settings();
    await this.pool.query(`UPDATE platform.notifications SET status = 'QUEUED', claimed_until = NULL, next_attempt_at = $1 WHERE status = 'SENDING' AND claimed_until < $1`, [now]);
    const { rows } = await this.pool.query(
      `UPDATE platform.notifications SET status = 'SENDING', claimed_until = $1
        WHERE id IN (SELECT id FROM platform.notifications WHERE status = 'QUEUED' AND next_attempt_at <= $2 ORDER BY next_attempt_at LIMIT $3 FOR UPDATE SKIP LOCKED)
        RETURNING *`, [new Date(now.getTime() + s.claimSeconds * 1000), now, limit]);
    for (const n of rows) await this.process(n, s.delays);
    return rows.length;
  }

  private async finish(id: string, prevAttempts: number, set: string, args: unknown[]): Promise<void> {
    await this.pool.query(`UPDATE platform.notifications SET ${set}, claimed_until = NULL WHERE id = $1 AND status = 'SENDING' AND attempts = $2`, [id, prevAttempts, ...args]);
  }

  private async process(n: Record<string, any>, delays: number[]): Promise<void> {
    const now = this.clock.now();
    const prev: number = n.attempts;
    if (!(await this.recipientActive(n))) return this.finish(n.id, prev, `status = 'SKIPPED', skip_reason = 'RECIPIENT_INACTIVE'`, []);
    if (n.payload?.relevance && !(await this.stillRelevant(n.booking_id, n.payload.relevance))) {
      return this.finish(n.id, prev, `status = 'SKIPPED', skip_reason = 'NO_LONGER_RELEVANT'`, []);
    }
    if (n.channel === 'IN_APP') {
      await this.finish(n.id, prev, `status = 'SENT', sent_at = $3, attempts = attempts + 1`, [now]);
      await this.pool.query(`INSERT INTO platform.notification_attempts (notification_id, attempt_no, started_at, finished_at, outcome) VALUES ($1, $2, $3, $3, 'SENT') ON CONFLICT DO NOTHING`, [n.id, prev + 1, now]);
      return;
    }
    const sender = this.senderFor(n.channel);
    if (!sender) return this.finish(n.id, prev, `status = 'SKIPPED', skip_reason = 'CHANNEL_INACTIVE'`, []); // never calls a sender
    const attemptNo = prev + 1;
    const to = await this.contact(n);
    const r = await sender.send({ channel: n.channel, to: to ?? '', subject: n.rendered_subject, body: n.rendered_body, idempotencyKey: n.id });
    const done = this.clock.now();
    await this.pool.query(
      `INSERT INTO platform.notification_attempts (notification_id, attempt_no, started_at, finished_at, outcome, error_code, error_message) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
      [n.id, attemptNo, now, done, r.ok ? 'SENT' : r.permanent ? 'PERMANENT_ERROR' : 'TEMPORARY_ERROR', r.ok ? null : r.code, r.ok ? null : r.message.slice(0, 300)]);
    if (r.ok) return this.finish(n.id, prev, `status = 'SENT', sent_at = $3, attempts = $4, provider_message_id = $5`, [done, attemptNo, r.providerMessageId]);
    if (r.permanent || attemptNo >= MAX_ATTEMPTS) {
      await this.finish(n.id, prev, `status = 'FAILED', failed_at = $3, attempts = $4, failure_reason = $5`, [done, attemptNo, r.message.slice(0, 300)]);
      await this.audit.record({ category: 'SECURITY', actorType: 'SYSTEM_JOB', action: 'NOTIFICATION_DELIVERY_FAILED', entityType: 'notification', entityId: n.id,
        metadata: { channel: n.channel, event: n.event_type, recipientType: n.recipient_type, recipientId: n.recipient_id, attempts: attemptNo, code: r.code } });
      this.logger.warn(`notification ${n.id} failed after ${attemptNo} attempt(s)`);
      return;
    }
    const next = new Date(done.getTime() + delays[attemptNo - 1] * 60_000);
    await this.finish(n.id, prev, `status = 'QUEUED', attempts = $3, next_attempt_at = $4, failure_reason = $5`, [attemptNo, next, r.message.slice(0, 300)]);
  }

  private async recipientActive(n: Record<string, any>): Promise<boolean> {
    if (n.recipient_type === 'STAFF') return !!(await this.pool.query('SELECT 1 FROM identity.staff_users WHERE id = $1 AND is_active', [n.recipient_id])).rows[0];
    return !!(await this.pool.query('SELECT 1 FROM partner.growth_partners WHERE id = $1', [n.recipient_id])).rows[0];
  }

  /** Contact details are looked up only at send time and are never stored on the notification. */
  private async contact(n: Record<string, any>): Promise<string | null> {
    if (n.recipient_type === 'STAFF') return (await this.pool.query('SELECT email FROM identity.staff_users WHERE id = $1', [n.recipient_id])).rows[0]?.email ?? null;
    const p = (await this.pool.query('SELECT mobile_e164, email FROM partner.growth_partners WHERE id = $1', [n.recipient_id])).rows[0];
    return n.channel === 'EMAIL' ? p?.email ?? null : p?.mobile_e164 ?? null;
  }

  private async stillRelevant(bookingId: string, rel: Record<string, any>): Promise<boolean> {
    const b = (await this.pool.query(
      `SELECT b.status, b.booking_date::text AS date, s.code AS slot_code, b.confirmed_at, b.checked_in_at FROM booking.bookings b JOIN master.slots s ON s.id = b.slot_id WHERE b.id = $1`, [bookingId])).rows[0];
    if (!b) return false;
    if (rel.kind === 'MEETING_REMINDER') {
      return b.status === 'CONFIRMED' && b.date === rel.date && b.slot_code === rel.slotCode && (b.confirmed_at ? new Date(b.confirmed_at).toISOString() : 'na') === rel.confirmedAt;
    }
    if (rel.kind === 'SLOT_ENDING_10_MIN') {
      return b.status === 'CHECKED_IN' && !!b.checked_in_at && new Date(b.checked_in_at).toISOString() === rel.checkedInAt;
    }
    if (rel.kind === 'ALTERNATIVE_SLOT_EXPIRING') {
      const d = (await this.pool.query(
        `SELECT id FROM booking.booking_decisions WHERE booking_id = $1 AND decision = 'NEW_SLOT_SUGGESTED' AND partner_response IS NULL ORDER BY decision_at DESC LIMIT 1`, [bookingId])).rows[0];
      return b.status === 'NEW_SLOT_SUGGESTED' && d?.id === rel.decisionId;
    }
    return true;
  }
}
