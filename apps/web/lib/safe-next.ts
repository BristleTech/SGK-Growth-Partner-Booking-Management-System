/** Return-to after staff sign-in (Phase 8, decision 4). Only SGK's own scan pages are allowed — never another site. */
export function safeNext(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw === '/scan') return raw;
  return /^\/p\/[0-9]{1,4}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{22}$/.test(raw) ? raw : null;
}
