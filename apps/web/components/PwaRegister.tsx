'use client';
import { useEffect } from 'react';

/**
 * Registers the service worker that makes the site installable (GP PRM Phase 1). Skipped in automated browsers so
 * end-to-end tests see the network exactly as before.
 */
export function PwaRegister() {
  useEffect(() => {
    if (!('serviceWorker' in navigator) || navigator.webdriver) return;
    if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
  }, []);
  return null;
}
