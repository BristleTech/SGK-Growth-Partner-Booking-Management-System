const INDIAN_MOBILE = /^\+91[6-9]\d{9}$/;

/** Normalises an Indian mobile number to +91XXXXXXXXXX (C27). Returns null if it is not valid. */
export function normaliseIndianMobile(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let digits = input.replace(/[\s-]/g, '');
  if (digits.startsWith('+91')) digits = digits.slice(3);
  else if (digits.startsWith('91') && digits.length === 12) digits = digits.slice(2);
  else if (digits.startsWith('0') && digits.length === 11) digits = digits.slice(1);
  const e164 = `+91${digits}`;
  return INDIAN_MOBILE.test(e164) ? e164 : null;
}

/** The number to show; an erased partner or guest (0073) has none. */
export const shownMobile = (e164: string): string => (e164.startsWith('+') ? e164 : '—');

export function maskMobile(e164: string): string {
  if (!e164.startsWith('+')) return '—';
  return `${e164.slice(0, 3)} ${e164.slice(3, 8)} •••${e164.slice(-2)}`;
}
