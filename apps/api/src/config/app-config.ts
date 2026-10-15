/** Environment configuration, validated once at start-up. Secrets come only from the environment. */
export type AppEnv = 'development' | 'test' | 'staging' | 'production';

export interface AppConfig {
  appEnv: AppEnv;
  otpHmacKey: string;
  sessionSigningKey: string;
  totpEncryptionKey: Buffer; // 32 bytes, AES-256-GCM
  /** Phase 13: "email" (SMTP, to the partner's verified address) or "test" (development / test only: server log). */
  otpDeliveryMode: OtpDeliveryMode;
  otpTestOutboxFile?: string;
  /** SMTP settings for email OTP; null unless otpDeliveryMode is "email". The password is never logged or echoed. */
  smtp: SmtpConfig | null;
  cookieSecure: boolean;
  fileStorageDir: string;    // private encrypted storage (AES-256-GCM); on servers a Docker volume backed up off-server (P3-8)
  fileEncryptionKey: Buffer; // 32 bytes, AES-256-GCM encryption of stored files
  qrSigningKeys: Map<number, Buffer>; // Phase 8: version → key (≥ 32 bytes each), from the environment only
  qrActiveVersion: number;
  publicWebUrl: string;               // base of the QR link (https in staging/production)
  notifyDrivers: { SMS: 'none' | 'test'; WHATSAPP: 'none' | 'test'; EMAIL: 'none' | 'test' }; // Phase 9: no real providers
  notifyTestOutboxFile: string | null;
  /** Pre-launch: multiplier for the request limits (src/security/rate-limit.ts). 1 in staging and production; automated
   *  test runs, which sign in many times from one address, may raise it. */
  rateLimitScale: number;
  /** P3-20: malware scanning of uploads. Required ("clamav") in staging and production; "none" only in development / test. */
  uploadScan: UploadScanConfig;
}

export type UploadScanConfig = { mode: 'none' } | { mode: 'clamav'; host: string; port: number; timeoutMs: number };

export type OtpDeliveryMode = 'test' | 'email';

export interface SmtpConfig {
  host: string;
  port: number;
  /** true: TLS from the first byte (port 465). false: plain connect upgraded with STARTTLS. */
  secure: boolean;
  /** STARTTLS is mandatory when not `secure`; only development / test may turn this off (local stub servers). */
  requireTls: boolean;
  /** Certificate checks; only development / test may turn them off. */
  rejectUnauthorized: boolean;
  user: string;
  password: string;
  /** Sender, e.g. `SGK Growth Partners <no-reply@example.com>`. */
  from: string;
}

const SENDER_ADDR = '[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,24}';
/** One sender: "otp@example.com" or "Display Name <otp@example.com>" (no lists, quotes or line breaks). */
const SENDER_RE = new RegExp(`^(?:${SENDER_ADDR}|[^<>@,;"\\r\\n]{1,100} <${SENDER_ADDR}>)$`);

/** SMTP settings for email OTP. Error messages name the variable, never its value. */
function loadSmtp(appEnv: AppEnv): SmtpConfig {
  const strict = appEnv === 'staging' || appEnv === 'production';
  const bool = (name: string, dflt: boolean): boolean => {
    const v = (process.env[name] ?? '').trim().toLowerCase();
    if (v === '') return dflt;
    if (v !== 'true' && v !== 'false') throw new Error(`${name} must be "true" or "false"`);
    return v === 'true';
  };
  const host = required('SMTP_HOST').trim();
  if (!/^[A-Za-z0-9.-]+$/.test(host)) throw new Error('SMTP_HOST must be a host name');
  const port = Number(required('SMTP_PORT'));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SMTP_PORT must be a port number');
  const secure = bool('SMTP_SECURE', true);
  const requireTls = bool('SMTP_REQUIRE_TLS', true);
  const rejectUnauthorized = bool('SMTP_TLS_REJECT_UNAUTHORIZED', true);
  if (strict && !secure && !requireTls) throw new Error(`SMTP_REQUIRE_TLS=false is not allowed in ${appEnv}: email OTP must use TLS`);
  if (strict && !rejectUnauthorized) throw new Error(`SMTP_TLS_REJECT_UNAUTHORIZED=false is not allowed in ${appEnv}`);
  const user = required('SMTP_USER');
  const password = required('SMTP_PASSWORD');
  const from = required('OTP_EMAIL_FROM').trim();
  if (!SENDER_RE.test(from)) throw new Error('OTP_EMAIL_FROM must be an email address, optionally with a display name');
  return { host, port, secure, requireTls, rejectUnauthorized, user, password, from };
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

export function loadConfig(): AppConfig {
  const appEnv = (process.env.APP_ENV ?? 'development') as AppEnv;
  if (!['development', 'test', 'staging', 'production'].includes(appEnv)) throw new Error(`Unknown APP_ENV: ${appEnv}`);
  // Servers (staging and production) get the same strict rules. Production was approved on 2026-10-15 with email OTP
  // as the partner sign-in method (WhatsApp and SMS remain unavailable).
  const strictEnv = appEnv === 'staging' || appEnv === 'production';
  // Phase 13: email OTP. "test" writes codes to the server log, so it is refused outside development and test.
  const mode = (process.env.OTP_DELIVERY_MODE ?? 'test').trim();
  if (mode !== 'test' && mode !== 'email') throw new Error('OTP_DELIVERY_MODE must be "email" or "test" (WhatsApp and SMS are not available yet)');
  if (mode === 'test' && strictEnv) throw new Error(`OTP_DELIVERY_MODE=test is not allowed in ${appEnv}: codes would appear in the server log; use "email"`);
  if (process.env.OTP_TEST_OUTBOX_FILE && strictEnv) throw new Error(`OTP_TEST_OUTBOX_FILE is not allowed in ${appEnv}`);
  const smtp = mode === 'email' ? loadSmtp(appEnv) : null;
  const key = Buffer.from(required('TOTP_ENCRYPTION_KEY'), 'base64');
  if (key.length !== 32) throw new Error('TOTP_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  const fileKey = Buffer.from(required('FILE_ENCRYPTION_KEY'), 'base64');
  if (fileKey.length !== 32) throw new Error('FILE_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  // Phase 8 QR signing keys: "1:<base64>,2:<base64>". Kept outside Git and source code.
  const qrSigningKeys = new Map<number, Buffer>();
  for (const part of required('QR_SIGNING_KEYS').split(',')) {
    const [v, b64] = part.split(':');
    const k = Buffer.from((b64 ?? '').trim(), 'base64');
    if (!/^\d+$/.test((v ?? '').trim()) || k.length < 32) throw new Error('QR_SIGNING_KEYS must be "version:base64key" pairs with keys of at least 32 bytes');
    qrSigningKeys.set(Number(v), k);
  }
  const qrActiveVersion = Number(required('QR_SIGNING_ACTIVE_VERSION'));
  if (!qrSigningKeys.has(qrActiveVersion)) throw new Error('QR_SIGNING_ACTIVE_VERSION has no key in QR_SIGNING_KEYS');
  const publicWebUrl = required('PUBLIC_WEB_URL').replace(/\/+$/, '');
  if ((['production', 'staging'] as AppEnv[]).includes(appEnv) && !publicWebUrl.startsWith('https://')) throw new Error('PUBLIC_WEB_URL must use https in staging and production');
  // Phase 9 (N1): external channels have no real provider; the test driver is for development and tests only.
  const driver = (name: string): 'none' | 'test' => {
    const v = (process.env[name] ?? 'none').trim();
    if (v !== 'none' && v !== 'test') throw new Error(`${name} must be "none" or "test" in Phase 9`);
    if (v === 'test' && (['production', 'staging'] as AppEnv[]).includes(appEnv)) throw new Error(`${name}=test is not allowed in ${appEnv}`);
    return v;
  };
  const notifyDrivers = { SMS: driver('NOTIFY_SMS_DRIVER'), WHATSAPP: driver('NOTIFY_WHATSAPP_DRIVER'), EMAIL: driver('NOTIFY_EMAIL_DRIVER') };
  // Request limits: RATE_LIMIT_SCALE raises them for automated test runs only; a server always uses the approved limits.
  const scaleRaw = (process.env.RATE_LIMIT_SCALE ?? '1').trim();
  const rateLimitScale = Number(scaleRaw);
  if (!/^\d+(\.\d+)?$/.test(scaleRaw) || !(rateLimitScale >= 1) || rateLimitScale > 10_000) throw new Error('RATE_LIMIT_SCALE must be a number from 1 to 10000');
  if (rateLimitScale !== 1 && strictEnv) throw new Error(`RATE_LIMIT_SCALE is not allowed in ${appEnv}: servers use the approved request limits`);
  if (strictEnv && process.env.COOKIE_SECURE === 'false') throw new Error(`COOKIE_SECURE=false is not allowed in ${appEnv}`);
  const uploadScan = loadUploadScan(appEnv, strictEnv);
  const otpHmacKey = required('OTP_HMAC_KEY');
  const sessionSigningKey = required('SESSION_SIGNING_KEY');
  if (otpHmacKey.length < 32 || sessionSigningKey.length < 32) throw new Error('OTP_HMAC_KEY and SESSION_SIGNING_KEY must be at least 32 characters');
  return {
    appEnv,
    otpHmacKey,
    sessionSigningKey,
    totpEncryptionKey: key,
    otpDeliveryMode: mode,
    otpTestOutboxFile: mode === 'test' ? process.env.OTP_TEST_OUTBOX_FILE || undefined : undefined,
    smtp,
    cookieSecure: process.env.COOKIE_SECURE !== 'false',
    fileStorageDir: required('FILE_STORAGE_DIR'),
    fileEncryptionKey: fileKey,
    qrSigningKeys,
    qrActiveVersion,
    publicWebUrl,
    notifyDrivers,
    notifyTestOutboxFile: process.env.NOTIFY_TEST_OUTBOX_FILE || null,
    rateLimitScale,
    uploadScan,
  };
}

/** P3-20: uploads are scanned by ClamAV (clamd) before anything is stored. Servers must scan; there is no opt-out. */
function loadUploadScan(appEnv: AppEnv, strictEnv: boolean): UploadScanConfig {
  const mode = (process.env.UPLOAD_SCAN_MODE ?? (strictEnv ? 'clamav' : 'none')).trim();
  if (mode !== 'none' && mode !== 'clamav') throw new Error('UPLOAD_SCAN_MODE must be "clamav" or "none"');
  if (mode === 'none') {
    if (strictEnv) throw new Error(`UPLOAD_SCAN_MODE=none is not allowed in ${appEnv}: uploads must be scanned for malware`);
    return { mode };
  }
  const host = (process.env.CLAMAV_HOST ?? '127.0.0.1').trim();
  if (!/^[A-Za-z0-9.:-]+$/.test(host)) throw new Error('CLAMAV_HOST must be a host name or address');
  const port = Number(process.env.CLAMAV_PORT ?? 3310);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('CLAMAV_PORT must be a port number');
  const timeoutMs = Number(process.env.CLAMAV_TIMEOUT_MS ?? 30_000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 120_000) throw new Error('CLAMAV_TIMEOUT_MS must be 1000–120000');
  return { mode, host, port, timeoutMs };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
