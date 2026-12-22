import type { MetadataRoute } from 'next';

/**
 * GP PRM Phase 1: the platform installs on a phone, tablet or PC home screen (a PWA). The same manifest is what a
 * Play Store wrapper (Trusted Web Activity) uses later, so no rebuild is needed when SGK has a Play developer account.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'SGK Growth Partner',
    short_name: 'SGK Partner',
    description: 'Shri Gurukeshav Projects: cabin bookings and projects for Growth Partners and SGK staff',
    start_url: '/account',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#FBFAF6',
    theme_color: '#304C0F',
    lang: 'en-IN',
    categories: ['business', 'productivity'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
