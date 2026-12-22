import { appendFileSync } from 'node:fs';
import { Inject, Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { createTransport, Transporter } from 'nodemailer';
import { APP_CONFIG, AppConfig } from '../config/app-config';

/**
 * Where a code goes. `email` is the partner's verified address (login), the address being registered, or a staff
 * member's sign-in address (password reset). `mobileE164` is the test-outbox key (for staff: the lower-cased email).
 */
export interface OtpDestination {
  mobileE164: string;
  email: string;
  purpose: 'GP_LOGIN' | 'GP_REGISTRATION' | 'STAFF_PASSWORD_RESET' | 'INVESTOR_LOGIN' | 'INVESTOR_STEP_UP';
}

/** A delivery failure reduced to a safe category: never the SMTP server's text, the address, the code or credentials. */
export class OtpDeliveryError extends Error {
  constructor(readonly category: string) {
    super(`OTP email could not be sent (${category})`);
  }
}

export function deliveryFailureCategory(e: unknown): string {
  const err = e as { code?: unknown; responseCode?: unknown };
  const code = typeof err?.code === 'string' && /^[A-Z_]{3,20}$/.test(err.code) ? err.code : 'UNKNOWN';
  const smtp = typeof err?.responseCode === 'number' ? ` ${err.responseCode}` : '';
  return `${code}${smtp}`;
}

/**
 * A single, plain mailbox address — the only form a code is ever sent to. Rejects lists ("a@x.com,b@y.com"), display
 * names, quotes and anything else an SMTP library could read as extra recipients or headers.
 */
const DELIVERABLE_EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*\.[A-Za-z]{2,24}$/;
export function isDeliverableEmail(email: unknown): email is string {
  return typeof email === 'string' && email.length <= 254 && DELIVERABLE_EMAIL_RE.test(email);
}

/** Masks an email address for messages and audit entries: "r•••@example.com". */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  return `${(local ?? '').slice(0, 1)}•••@${domain ?? ''}`;
}

export const OTP_EMAIL_SUBJECT = 'Your SGK Growth Partner one-time code';
export const STAFF_RESET_EMAIL_SUBJECT = 'Your SGK staff password reset code';
export const INVESTOR_EMAIL_SUBJECT = 'Your SGK Investor one-time code';

export function otpEmailSubject(purpose: OtpDestination['purpose']): string {
  if (purpose === 'STAFF_PASSWORD_RESET') return STAFF_RESET_EMAIL_SUBJECT;
  if (purpose === 'INVESTOR_LOGIN' || purpose === 'INVESTOR_STEP_UP') return INVESTOR_EMAIL_SUBJECT;
  return OTP_EMAIL_SUBJECT;
}

/**
 * The code lifetime as written in the email. It comes from the same setting that sets the challenge's expires_at
 * (platform.system_settings `otp_ttl_seconds`, 300 = 5 minutes), and is rounded DOWN so the email never promises
 * more time than the code really has.
 */
export function otpLifetimeText(ttlSeconds: number): string {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds < 60) return 'less than a minute';
  const minutes = Math.floor(ttlSeconds / 60);
  return minutes === 1 ? '1 minute' : `${minutes} minutes`;
}

/** The OTP email (plain text, lines under 76 characters so the code is never split). Wording awaiting SGK approval. */
export function otpEmailBody(code: string, purpose: OtpDestination['purpose'], ttlSeconds: number): string {
  const intro = purpose === 'GP_REGISTRATION'
    ? 'Use this one-time code to finish your SGK Growth Partner registration:'
    : purpose === 'STAFF_PASSWORD_RESET'
      ? 'Use this one-time code to set a new password for your SGK staff account:'
      : purpose === 'INVESTOR_LOGIN'
        ? 'Use this one-time code to sign in to your SGK Investor account:'
        : purpose === 'INVESTOR_STEP_UP'
          ? 'Use this one-time code to confirm a change to your SGK Investor account:'
          : 'Use this one-time code to log in to your SGK Growth Partner account:';
  return [
    'Hello,',
    '',
    intro,
    '',
    `    ${code}`,
    '',
    `The code expires in ${otpLifetimeText(ttlSeconds)} and can be used only once.`,
    'Do not share this code with anyone. SGK staff will never ask for it.',
    '',
    purpose === 'STAFF_PASSWORD_RESET'
      ? 'If you did not ask to reset your password, ignore this email; your password stays the same.'
      : 'If you did not request this code, you can safely ignore this email.',
    '',
    'Shri Gurukeshav Projects',
    'This is an automated email. Please do not reply.',
  ].join('\n');
}

/**
 * Partner OTP delivery (Phase 13: email first; WhatsApp and SMS later).
 *
 * - "email": the code is sent over SMTP (TLS) to the destination address only. It is never logged; a failure raises an
 *   OtpDeliveryError with a safe category and NEVER falls back to logging the code.
 * - "test" (development and test only — refused in staging and production by configuration): no message is sent; the
 *   code is written to the server log and, if OTP_TEST_OUTBOX_FILE is set, to that file (browser tests).
 */
@Injectable()
export class OtpDeliveryService implements OnApplicationShutdown {
  private readonly logger = new Logger('OtpDelivery');
  /** Test mode only: last code per mobile, for automated tests in this process. */
  readonly testOutbox = new Map<string, string>();
  /** Test mode only: last destination address per mobile (lets tests check where a code would have gone). */
  readonly testDestinations = new Map<string, string>();
  private transport: Transporter | null = null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get mode(): AppConfig['otpDeliveryMode'] {
    return this.config.otpDeliveryMode;
  }

  private smtp(): Transporter {
    const s = this.config.smtp;
    if (!s) throw new OtpDeliveryError('NOT_CONFIGURED');
    if (!this.transport) {
      this.transport = createTransport({
        host: s.host,
        port: s.port,
        secure: s.secure,
        requireTLS: !s.secure && s.requireTls,
        auth: { user: s.user, pass: s.password },
        tls: { rejectUnauthorized: s.rejectUnauthorized, minVersion: 'TLSv1.2' },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
        logger: false, // nodemailer's own logging would include message content (the code)
        debug: false,
      });
    }
    return this.transport;
  }

  async send(to: OtpDestination, code: string, ttlSeconds: number): Promise<void> {
    if (!isDeliverableEmail(to.email)) throw new OtpDeliveryError('INVALID_ADDRESS');
    if (this.config.otpDeliveryMode === 'email') {
      try {
        await this.smtp().sendMail({ from: this.config.smtp!.from, to: to.email, subject: otpEmailSubject(to.purpose), text: otpEmailBody(code, to.purpose, ttlSeconds) });
      } catch (e) {
        throw e instanceof OtpDeliveryError ? e : new OtpDeliveryError(deliveryFailureCategory(e));
      }
      return;
    }
    // test mode (development / test only)
    if (this.config.appEnv === 'production' || this.config.appEnv === 'staging') throw new OtpDeliveryError('TEST_MODE_REFUSED');
    this.testOutbox.set(to.mobileE164, code);
    this.testDestinations.set(to.mobileE164, to.email);
    this.logger.log(`[TEST MODE] OTP for ${to.mobileE164}: ${code}`);
    if (this.config.otpTestOutboxFile) appendFileSync(this.config.otpTestOutboxFile, `${to.mobileE164} ${code}\n`);
  }

  /**
   * PRM acceptance code (landowner accepts the price; an investor accepts the amount and share). The email lists what
   * is being accepted, then the code. Test mode keeps the code under `key` (e.g. "prm:<dealId>:LANDOWNER").
   */
  async sendAcceptanceCode(key: string, email: string, code: string, lines: string[], ttlSeconds: number): Promise<void> {
    if (!isDeliverableEmail(email)) throw new OtpDeliveryError('INVALID_ADDRESS');
    const text = [
      'Hello,',
      '',
      'A Growth Partner of Shri Gurukeshav Projects (SGK) has asked you to accept the following:',
      '',
      ...lines.map((l) => `  ${l}`),
      '',
      'If you agree, give this code to the Growth Partner:',
      '',
      `    ${code}`,
      '',
      `The code expires in ${otpLifetimeText(ttlSeconds)}. Giving it means you accept the above.`,
      'If you do not agree, do not share the code; nothing will happen.',
      '',
      'Shri Gurukeshav Projects',
      'This is an automated email. Please do not reply.',
    ].join('\n');
    if (this.config.otpDeliveryMode === 'email') {
      try {
        await this.smtp().sendMail({ from: this.config.smtp!.from, to: email, subject: 'SGK: please confirm with this code', text });
      } catch (e) {
        throw e instanceof OtpDeliveryError ? e : new OtpDeliveryError(deliveryFailureCategory(e));
      }
      return;
    }
    if (this.config.appEnv === 'production' || this.config.appEnv === 'staging') throw new OtpDeliveryError('TEST_MODE_REFUSED');
    this.testOutbox.set(key, code);
    this.testDestinations.set(key, email);
    this.logger.log(`[TEST MODE] acceptance code for ${key}: ${code}`);
    if (this.config.otpTestOutboxFile) appendFileSync(this.config.otpTestOutboxFile, `${key} ${code}\n`);
  }

  onApplicationShutdown(): void {
    this.transport?.close();
  }
}
