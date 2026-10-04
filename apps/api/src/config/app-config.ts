/** Environment configuration, validated once at start-up. Secrets come only from the environment. */
export type AppEnv = 'development' | 'test' | 'staging' | 'production';

export interface AppConfig {
  appEnv: AppEnv;
  otpHmacKey: string;
  sessionSigningKey: string;
  totpEncryptionKey: Buffer; // 32 bytes, AES-256-GCM
  otpDeliveryMode: 'test';   // the only mode until an SMS provider is chosen (Phase 9)
  otpTestOutboxFile?: string;
  cookieSecure: boolean;
  fileStorageDir: string;    // private local storage for development/test (production provider: P3-8)
  fileEncryptionKey: Buffer; // 32 bytes, AES-256-GCM encryption of stored files
  qrSigningKeys: Map<number, Buffer>; // Phase 8: version → key (≥ 32 bytes each), from the environment only
  qrActiveVersion: number;
  publicWebUrl: string;               // base of the QR link (https in staging/production)
  notifyDrivers: { SMS: 'none' | 'test'; WHATSAPP: 'none' | 'test'; EMAIL: 'none' | 'test' }; // Phase 9: no real providers
  notifyTestOutboxFile: string | null;
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

export function loadConfig(): AppConfig {
  const appEnv = (process.env.APP_ENV ?? 'development') as AppEnv;
  if (!['development', 'test', 'staging', 'production'].includes(appEnv)) throw new Error(`Unknown APP_ENV: ${appEnv}`);
  const mode = process.env.OTP_DELIVERY_MODE ?? 'test';
  if (mode !== 'test') throw new Error(`OTP_DELIVERY_MODE "${mode}" is not available: no SMS provider until Phase 9`);
  if (appEnv === 'production') {
    throw new Error('Production is not supported yet: partner OTP has no SMS provider (Phase 9), so codes cannot be delivered');
  }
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
  const otpHmacKey = required('OTP_HMAC_KEY');
  const sessionSigningKey = required('SESSION_SIGNING_KEY');
  if (otpHmacKey.length < 32 || sessionSigningKey.length < 32) throw new Error('OTP_HMAC_KEY and SESSION_SIGNING_KEY must be at least 32 characters');
  return {
    appEnv,
    otpHmacKey,
    sessionSigningKey,
    totpEncryptionKey: key,
    otpDeliveryMode: 'test',
    otpTestOutboxFile: process.env.OTP_TEST_OUTBOX_FILE || undefined,
    cookieSecure: process.env.COOKIE_SECURE !== 'false',
    fileStorageDir: required('FILE_STORAGE_DIR'),
    fileEncryptionKey: fileKey,
    qrSigningKeys,
    qrActiveVersion,
    publicWebUrl,
    notifyDrivers,
    notifyTestOutboxFile: process.env.NOTIFY_TEST_OUTBOX_FILE || null,
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
