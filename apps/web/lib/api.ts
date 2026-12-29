/** Calls the API through this site (see next.config.mjs). Sends the CSRF header on changes. */
export class ApiCallError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}

export function csrfToken(): string | undefined {
  return document.cookie.split('; ').find((c) => c.startsWith('sgk_csrf='))?.slice('sgk_csrf='.length);
}

/**
 * Phase 12 (D-08): the access token lasts 15 minutes while the session lasts 30 days (partners) or 12 hours (staff).
 * When a request is refused as signed out (401), renew the session once — shared by every request on the page — and
 * retry that request once. If renewal fails, the original 401 stands (the session really has ended).
 */
let renewing: Promise<boolean> | null = null;
function renewSession(): Promise<boolean> {
  if (!renewing) {
    renewing = (async () => {
      const csrf = csrfToken();
      try {
        const r = await fetch('/api/v1/auth/refresh', {
          method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}) },
        });
        return r.ok;
      } catch {
        return false;
      }
    })();
    void renewing.finally(() => { renewing = null; });
  }
  return renewing;
}

/** Sign-in and renewal addresses answer 401 for wrong credentials — never renew for these. */
const NO_RENEW = ['/auth/refresh', '/auth/gp/request-otp', '/auth/gp/verify-otp', '/auth/investor/request-otp', '/auth/investor/verify-otp', '/auth/staff/login', '/auth/staff/second-factor', '/auth/staff/forgot-password', '/auth/staff/reset-password'];

async function send(path: string, build: () => RequestInit): Promise<Response> {
  const res = await fetch(`/api/v1${path}`, build());
  if (res.status !== 401 || NO_RENEW.some((p) => path.startsWith(p))) return res;
  return (await renewSession()) ? fetch(`/api/v1${path}`, build()) : res; // rebuilt: the CSRF token changes on renewal
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = init.method ?? 'GET';
  const res = await send(path, () => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    const csrf = csrfToken();
    if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = csrf;
    return { method, headers, credentials: 'same-origin', body: init.body === undefined ? undefined : JSON.stringify(init.body) };
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data?.error ?? {};
    throw new ApiCallError(res.status, e.code ?? 'INTERNAL_ERROR', e.message ?? 'Something went wrong.', e.details);
  }
  return data as T;
}

/** Multipart form submission (registration and resubmission uploads). */
export async function apiForm<T>(path: string, form: FormData): Promise<T> {
  const res = await send(path, () => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const csrf = csrfToken();
    if (csrf) headers['X-CSRF-Token'] = csrf;
    return { method: 'POST', headers, credentials: 'same-origin', body: form };
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data?.error ?? {};
    throw new ApiCallError(res.status, e.code ?? 'INTERNAL_ERROR', e.message ?? 'Something went wrong.', e.details);
  }
  return data as T;
}

/** A file the API streams itself (a watermarked letter, a statement PDF): the bytes as a Blob. */
export async function apiBlob(path: string): Promise<Blob> {
  const res = await send(path, () => ({ method: 'GET', credentials: 'same-origin' }));
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const e = data?.error ?? {};
    throw new ApiCallError(res.status, e.code ?? 'INTERNAL_ERROR', e.message ?? 'Could not open the file.', e.details);
  }
  return res.blob();
}
