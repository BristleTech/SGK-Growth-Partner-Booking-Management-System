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
  REGISTRATION_NOT_COMPLETED: 422,
  NOT_ALLOWED_IN_STATUS: 422,
  KYC_MINIMUM_NOT_MET: 422,
  KYC_FILE_INVALID: 400,
  KYC_FILE_TOO_LARGE: 400,
  FILE_INVALID: 400,
  FILE_TOO_LARGE: 400,
  CONSENT_REQUIRED: 400,
  CHECK_NOT_CONFIRMED: 400,
  REASON_REQUIRED: 400,
  GP_NOT_ACTIVE: 403,
  INVALID_STATE_TRANSITION: 409,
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
  REGISTRATION_NOT_COMPLETED: "We couldn't complete registration with these details. If you have registered before, log in instead.",
  NOT_ALLOWED_IN_STATUS: 'This is not possible for this account at the moment.',
  KYC_MINIMUM_NOT_MET: 'Upload at least 2 different identity documents.',
  KYC_FILE_INVALID: 'This file type is not accepted. Use PDF, JPG or PNG.',
  KYC_FILE_TOO_LARGE: 'This file is larger than 5 MB.',
  FILE_INVALID: 'This file type is not accepted. Use JPG or PNG.',
  FILE_TOO_LARGE: 'This file is larger than 5 MB.',
  CONSENT_REQUIRED: 'Please agree so SGK can verify your identity.',
  CHECK_NOT_CONFIRMED: 'Confirm that you checked the profile picture and identity documents.',
  REASON_REQUIRED: 'Choose a reason.',
  GP_NOT_ACTIVE: 'Your account is not active yet.',
  INVALID_STATE_TRANSITION: 'This action is no longer possible. Refresh and try again.',
  INTERNAL_ERROR: 'Something went wrong.',
};

export class ApiError extends Error {
  readonly status: number;
  constructor(readonly code: keyof typeof STATUS | string, readonly details?: Record<string, unknown>, message?: string) {
    super(message ?? MESSAGES[code] ?? code);
    this.status = STATUS[code] ?? 500;
  }
}
