import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * QR pass token architecture (TS §25; Q2 = A).
 *  - token: 32 random bytes (256 bits), base64url — opaque, contains no booking data;
 *  - signature: HMAC-SHA-256 over "qr<version>.<token>" with that version's key, first 16 bytes, base64url;
 *  - the QR holds only: <PUBLIC_WEB_URL>/p/<version>.<token>.<signature>
 */
export const newToken = (): string => randomBytes(32).toString('base64url');

export function sign(keys: Map<number, Buffer>, version: number, token: string): string {
  const key = keys.get(version);
  if (!key) throw new Error('Unknown QR key version');
  return createHmac('sha256', key).update(`qr${version}.${token}`).digest().subarray(0, 16).toString('base64url');
}

export const passCode = (keys: Map<number, Buffer>, version: number, token: string): string => `${version}.${token}.${sign(keys, version, token)}`;
export const passLink = (base: string, code: string): string => `${base}/p/${code}`;

/** Accepts the full link or just the code. Returns null for anything malformed, unknown-version or wrongly signed. */
export function parsePayload(keys: Map<number, Buffer>, raw: unknown): { version: number; token: string } | null {
  if (typeof raw !== 'string' || raw.length > 300) return null;
  let code = raw.trim();
  const i = code.lastIndexOf('/p/');
  if (i >= 0) code = code.slice(i + 3);
  code = code.split(/[?#]/)[0];
  const m = /^(\d{1,4})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{22})$/.exec(code);
  if (!m) return null;
  const version = Number(m[1]);
  if (!keys.has(version)) return null;
  const expected = Buffer.from(sign(keys, version, m[2]));
  const given = Buffer.from(m[3]);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return { version, token: m[2] };
}
