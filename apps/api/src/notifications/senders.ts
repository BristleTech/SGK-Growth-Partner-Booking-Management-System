import { appendFileSync } from 'node:fs';

/** Provider-independent sender interface (TS §2, §29). Phase 9 has NO real providers (N1). */
export interface OutboundMessage { channel: 'SMS' | 'WHATSAPP' | 'EMAIL'; to: string; subject: string | null; body: string; idempotencyKey: string }
export type SendResult = { ok: true; providerMessageId: string | null } | { ok: false; permanent: boolean; code: string; message: string };
export interface Sender { send(m: OutboundMessage): Promise<SendResult> }

/**
 * Development / test driver only — refused in staging and production by configuration. It never contacts anything
 * external and never produces a provider message id. Tests can queue outcomes to exercise the retry lifecycle.
 */
export class TestDriverSender implements Sender {
  static planned: Array<'OK' | 'TEMPORARY' | 'PERMANENT'> = [];
  static sent: OutboundMessage[] = [];
  constructor(private readonly outboxFile: string | null) {}
  async send(m: OutboundMessage): Promise<SendResult> {
    // development smoke tests can force an outcome; the test driver itself is refused in staging and production
    const outcome = TestDriverSender.planned.shift() ?? ((process.env.NOTIFY_TEST_DRIVER_OUTCOME as 'OK' | 'TEMPORARY' | 'PERMANENT' | undefined) ?? 'OK');
    if (outcome === 'TEMPORARY') return { ok: false, permanent: false, code: 'TEST_TEMPORARY', message: 'Test driver: simulated temporary error' };
    if (outcome === 'PERMANENT') return { ok: false, permanent: true, code: 'TEST_PERMANENT', message: 'Test driver: simulated permanent error' };
    TestDriverSender.sent.push(m);
    if (this.outboxFile) appendFileSync(this.outboxFile, `${JSON.stringify({ channel: m.channel, key: m.idempotencyKey, subject: m.subject, body: m.body })}\n`);
    return { ok: true, providerMessageId: null };
  }
}
