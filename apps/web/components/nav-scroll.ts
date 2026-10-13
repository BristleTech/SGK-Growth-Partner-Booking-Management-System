'use client';
import { useEffect, useRef } from 'react';

/**
 * On narrow screens the staff menu is one row that scrolls sideways (globals.css, below 1024px). This keeps the link of
 * the current page visible in that row. It moves only the menu's own scroll position (never the page); where the menu
 * does not scroll (desktop) it does nothing. It checks again once the web fonts have loaded (they change the text
 * widths) and after a resize or rotation.
 */
export function useActiveLinkInView(path: string | null, ready: boolean) {
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const reveal = () => {
      const el = nav.current;
      if (!el || el.scrollWidth <= el.clientWidth) return;
      const on = el.querySelector<HTMLElement>('a.on');
      if (!on) return;
      const left = on.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft;
      if (left < el.scrollLeft || left + on.offsetWidth > el.scrollLeft + el.clientWidth) el.scrollLeft = Math.max(0, left - 16);
    };
    reveal();
    let live = true;
    document.fonts?.ready.then(() => { if (live) reveal(); }).catch(() => undefined);
    document.fonts?.addEventListener('loadingdone', reveal);
    window.addEventListener('resize', reveal);
    return () => { live = false; document.fonts?.removeEventListener('loadingdone', reveal); window.removeEventListener('resize', reveal); };
  }, [path, ready]);
  return nav;
}
