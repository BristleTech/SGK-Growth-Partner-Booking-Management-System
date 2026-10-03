import { CookieOptions, Response } from 'express';

export const COOKIE = {
  access: 'sgk_at',
  refresh: 'sgk_rt',
  csrf: 'sgk_csrf',
  secondFactor: 'sgk_2fa',
} as const;

const AUTH_PATH = '/api/v1/auth';

function base(secure: boolean): CookieOptions {
  return { secure, sameSite: 'lax', path: '/' };
}

export function setSessionCookies(
  res: Response,
  secure: boolean,
  t: { access: string; refresh: string; csrf: string; accessMaxAgeMs: number; sessionMaxAgeMs: number },
): void {
  res.cookie(COOKIE.access, t.access, { ...base(secure), httpOnly: true, maxAge: t.accessMaxAgeMs });
  res.cookie(COOKIE.refresh, t.refresh, { ...base(secure), httpOnly: true, path: AUTH_PATH, maxAge: t.sessionMaxAgeMs });
  // Readable by the page so it can echo it in the X-CSRF-Token header (double-submit, Schema §19).
  res.cookie(COOKIE.csrf, t.csrf, { ...base(secure), httpOnly: false, maxAge: t.sessionMaxAgeMs });
}

export function setSecondFactorCookie(res: Response, secure: boolean, token: string, maxAgeMs: number): void {
  res.cookie(COOKIE.secondFactor, token, { ...base(secure), httpOnly: true, path: AUTH_PATH, maxAge: maxAgeMs });
}

export function clearAuthCookies(res: Response, secure: boolean): void {
  res.clearCookie(COOKIE.access, { ...base(secure) });
  res.clearCookie(COOKIE.refresh, { ...base(secure), path: AUTH_PATH });
  res.clearCookie(COOKIE.csrf, { ...base(secure) });
  res.clearCookie(COOKIE.secondFactor, { ...base(secure), path: AUTH_PATH });
}
