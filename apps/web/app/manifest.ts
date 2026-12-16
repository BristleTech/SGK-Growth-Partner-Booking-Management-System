import type { MetadataRoute } from 'next';

/**
 * GP PRM Phase 1: the site can be installed on a phone, tablet or PC ("Add to Home screen") and opens like an app.
 * The same manifest is what a Play Store listing (Trusted Web Activity) will wrap later, so no rebuild is needed then.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'SGK Growth Partner',
    short_name: 'SGK Partner',
    description: 'Shri Gurukeshav Projects: cabin bookings and projects for Growth Partners',
    id: '/',
    start_url: '/dashboard',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#FBFAF6',
    theme_color: '#304C0F',
    lang: 'en-IN',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
