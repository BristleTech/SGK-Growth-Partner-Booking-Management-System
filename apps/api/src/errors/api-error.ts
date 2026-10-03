/** Error codes and HTTP statuses from Schema V1.2 §23. */
const STATUS: Record<string, number> = {
  VALIDATION_FAILED: 400,
  INVALID_MOBILE_FORMAT: 400,
  UNAUTHENTICATED: 401,
  SESSION_REVOKED: 401,
  INVALID_CREDENTIALS: 401,
  OTP_INVALID: 401,
  OTP_EXPIRED: 401,
  OTP_ATTEMPTS_EXCEEDED: 429,
  OTP_RESEND_COOLDOWN: 429,
  RATE_LIMITED: 429,
  ACCOUNT_LOCKED: 423,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  EMAIL_ALREADY_REGISTERED: 409,
  INTERNAL_ERROR: 500,
};

const MESSAGES: Record<string, string> = {
  VALIDATION_FAILED: 'Some details are missing or invalid.',
  INVALID_MOBILE_FORMAT: 'Enter a valid 10-digit Indian mobile number.',
  UNAUTHENTICATED: 'Please log in.',
  SESSION_REVOKED: 'Your session has ended. Please log in again.',
  INVALID_CREDENTIALS: 'The email or password is incorrect.',
  OTP_INVALID: 'That code is incorrect.',
  OTP_EXPIRED: 'That code has expired. Request a new one.',
  OTP_ATTEMPTS_EXCEEDED: 'Too many incorrect codes. Try again later.',
  OTP_RESEND_COOLDOWN: 'Please wait before requesting another code.',
  RATE_LIMITED: 'Too many requests. Try again later.',
  ACCOUNT_LOCKED: 'Too many attempts. Try again later.',
  FORBIDDEN: 'You do not have permission to do this.',
  NOT_FOUND: 'Not found.',
  EMAIL_ALREADY_REGISTERED: 'This email is already in use.',
  INTERNAL_ERROR: 'Something went wrong.',
};

export class ApiError extends Error {
  readonly status: number;
  constructor(readonly code: keyof typeof STATUS | string, readonly details?: Record<string, unknown>, message?: string) {
    super(message ?? MESSAGES[code] ?? code);
    this.status = STATUS[code] ?? 500;
  }
}
