/** @type {import('next').NextConfig} */
const apiOrigin = process.env.API_ORIGIN ?? 'http://localhost:4000';

const nextConfig = {
  reactStrictMode: true,
  experimental: {
    // Every API call is forwarded through this site (rewrites below). Next.js forwards only the first 10 MB of a
    // request body by default and then leaves the upload hanging, so a registration with several phone photos
    // (up to 7 files) failed in the browser with no answer. Match the edge limit (Caddy request_body max_size 60MB);
    // the API still applies its own per-file limits and messages below this.
    middlewareClientMaxBodySize: '60mb',
  },
  // The browser talks only to this site; API calls are forwarded so login cookies stay first-party.
  // Phase 8: pages that carry or show a QR pass never send their address to other sites (no referrer leakage).
  async headers() {
    const noReferrer = [{ key: 'Referrer-Policy', value: 'no-referrer' }];
    // Phase 12 (TS §37 "secure HTTP headers"): baseline headers on every page; the QR pages below keep no-referrer.
    const baseline = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      // GP PRM: the land-deal site photo is stamped with the phone's location, so this site (only) may ask for it.
      { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(self), payment=()' },
      ...(process.env.COOKIE_SECURE === 'true' ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }] : []),
    ];
    return [
      { source: '/((?!api/).*)', headers: baseline }, // API responses carry their own headers (the KYC viewer frames same-site)
      { source: '/p/:code*', headers: noReferrer },
      { source: '/scan', headers: noReferrer },
      { source: '/bookings/:ref/pass', headers: noReferrer },
    ];
  },
  async rewrites() {
    return [{ source: '/api/v1/:path*', destination: `${apiOrigin}/api/v1/:path*` }];
  },
};
export default nextConfig;
