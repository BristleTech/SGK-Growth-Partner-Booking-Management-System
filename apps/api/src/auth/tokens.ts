import { createHmac } from 'node:crypto';
import { safeEqual } from '../common/crypto';

/** Small HMAC-signed tokens: the short-lived access token and the 5-minute "second factor pending" token. */
export interface SignedPayload {
  typ: 'access' | 'second_factor';
  exp: number; // epoch seconds
  sid?: string;
  staffId?: string;
  /** Sub Admin mobile + authenticator sign-in (no password): may not be used to set up an authenticator. */
  mfaOnly?: boolean;
}

export const ACCESS_TOKEN_SECONDS = 15 * 60;   // technical: every request is also checked against the session row
export const SECOND_FACTOR_TOKEN_SECONDS = 5 * 60;

export function signToken(payload: SignedPayload, key: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', key).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyToken(token: string | undefined, key: string, typ: SignedPayload['typ']): SignedPayload | null {
  if (!token || typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = createHmac('sha256', key).update(body).digest('base64url');
  if (!safeEqual(sig, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString()) as SignedPayload;
    if (p.typ !== typ || typeof p.exp !== 'number' || p.exp < Math.floor(Date.now() / 1000)) return null;
    return p;
  } catch {
    return null;
  }
}
