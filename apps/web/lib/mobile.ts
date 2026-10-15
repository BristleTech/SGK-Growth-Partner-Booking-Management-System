/** Same rule as the API: a valid Indian mobile number (C27). */
export function normaliseMobile(input: string): string | null {
  let d = input.replace(/[\s-]/g, '');
  if (d.startsWith('+91')) d = d.slice(3);
  else if (d.startsWith('0') && d.length === 11) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

export const maskMobile = (d: string): string => `+91 ${d.slice(0, 2)}xxx xx${d.slice(-3)}`;

/** Phase 13: masks an email address for display — "r•••@example.com". */
export const maskEmail = (e: string): string => { const [l, d] = e.split('@'); return `${(l ?? '').slice(0, 1)}•••@${d ?? ''}`; };
