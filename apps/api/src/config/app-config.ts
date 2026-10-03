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
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
