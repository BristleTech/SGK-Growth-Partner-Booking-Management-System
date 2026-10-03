// Test-only configuration. These values are throwaway test secrets, never used anywhere else.
process.env.APP_ENV = 'test';
process.env.OTP_DELIVERY_MODE = 'test';
process.env.OTP_HMAC_KEY = 'test-only-otp-hmac-key-0123456789abcdef';
process.env.SESSION_SIGNING_KEY = 'test-only-session-signing-key-0123456789';
process.env.TOTP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
delete process.env.COOKIE_SECURE; // cookies are Secure by default
