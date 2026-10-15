import type { MetadataRoute } from 'next';

/**
 * Production search-engine rules: only the public entry pages (home, register, log in, privacy policy) may be indexed.
 * Signed-in screens, QR pass links and the API are excluded. Staging replaces /robots.txt at the edge (disallow all).
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/api/', '/p/', '/scan', '/admin', '/reception', '/leader', '/staff', '/account', '/dashboard', '/book', '/bookings', '/profile', '/notifications', '/resubmit', '/login/otp'],
    },
  };
}
