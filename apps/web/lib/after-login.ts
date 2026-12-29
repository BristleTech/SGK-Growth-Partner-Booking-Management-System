/**
 * Where a Growth Partner goes after signing in, when they opened a page (such as a shared project link) before they were
 * signed in. Kept in this tab only; only paths inside the app are accepted, never another site.
 */
const KEY = 'sgk_after_login';

export function rememberPage(path: string) {
  if (/^\/(?!\/)[\w\-/?=&.%]*$/.test(path) && !path.startsWith('/login')) sessionStorage.setItem(KEY, path);
}

/** The page to open after sign-in (and forget it), or null. */
export function takeRememberedPage(): string | null {
  const p = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  return p && /^\/(?!\/)/.test(p) ? p : null;
}

/** True while a shared project link is waiting for the sign-in. */
export function waitingSharedProject(): boolean {
  return (sessionStorage.getItem(KEY) ?? '').startsWith('/projects/invest?project=');
}
