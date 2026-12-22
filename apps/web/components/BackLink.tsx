'use client';
import { MouseEvent, ReactNode, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';

/**
 * In-app "back": returns to the page the user actually came from (keeping its tab, filters and scroll), not to a
 * fixed page. The pages visited in this browser tab are kept in sessionStorage by <NavTracker />, so we know whether
 * the previous page belongs to this site. When it does not (a link opened in a new tab, a page reloaded after
 * signing in), the link goes to `fallback` instead.
 */
const KEY = 'sgk-nav-stack';
const MAX = 50;
/** Sign-in steps are never a "previous page". */
const SKIP = [/^\/login/, /^\/staff\/(login|second-factor|forgot-password)/, /^\/register/];

function read(): string[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function write(stack: string[]) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(stack.slice(-MAX)));
  } catch {
    /* storage unavailable (private mode): the fallback links still work */
  }
}

/** Mounted once in the root layout: records each page visited in this tab. Renders nothing. */
export function NavTracker() {
  const path = usePathname();
  useEffect(() => {
    const here = window.location.pathname + window.location.search;
    const stack = read();
    if (stack[stack.length - 1] === here) return;
    if (stack[stack.length - 2] === here) stack.pop(); // the user went back
    else stack.push(here);
    write(stack);
  }, [path]);
  return null;
}

function previousInApp(): string | null {
  const stack = read();
  const prev = stack[stack.length - 2];
  if (!prev) return null;
  const prevPath = prev.split('?')[0];
  if (SKIP.some((r) => r.test(prevPath))) return null;
  if (prevPath === window.location.pathname) return null;
  return prev;
}

/** The back arrow, drawn (not the "←" text character) so it lines up with the word at every font size. Used on every Back. */
export function BackIcon({ className = 'back-icon' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function BackLink({ fallback, children, className = 'backlink' }: { fallback: string; children: ReactNode; className?: string }) {
  const router = useRouter();
  function go(e: MouseEvent<HTMLAnchorElement>) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; // opening in a new tab keeps the normal link
    if (previousInApp()) {
      e.preventDefault();
      router.back();
    }
  }
  return (
    <Link className={className} href={fallback} onClick={go}>
      <BackIcon className="backlink-icon" />
      <span className="backlink-text">{children}</span>
    </Link>
  );
}
