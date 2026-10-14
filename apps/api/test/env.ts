// Test-only configuration. These values are throwaway test secrets, never used anywhere else.
process.env.APP_ENV = 'test';
process.env.OTP_DELIVERY_MODE = 'test';
process.env.OTP_HMAC_KEY = 'test-only-otp-hmac-key-0123456789abcdef';
process.env.SESSION_SIGNING_KEY = 'test-only-session-signing-key-0123456789';
process.env.TOTP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
delete process.env.COOKIE_SECURE; // cookies are Secure by default
process.env.FILE_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
process.env.FILE_STORAGE_DIR = require('node:path').join(require('node:os').tmpdir(), 'sgk-test-files');
// QR signing keys are generated at random for every test run — no key is stored in the repository.
process.env.QR_SIGNING_KEYS = process.env.QR_SIGNING_KEYS ?? `1:${require('node:crypto').randomBytes(32).toString('base64')},2:${require('node:crypto').randomBytes(32).toString('base64')}`;
process.env.QR_SIGNING_ACTIVE_VERSION = '1';
process.env.PUBLIC_WEB_URL = 'http://localhost:3000';
// Pre-launch request limits: the suites sign in many times from one test address, so the limits are raised here;
// test/rate-limit.spec.ts runs with the real limits (RATE_LIMIT_SCALE=1). Servers refuse any other value.
process.env.RATE_LIMIT_SCALE = process.env.RATE_LIMIT_SCALE ?? '1000';
