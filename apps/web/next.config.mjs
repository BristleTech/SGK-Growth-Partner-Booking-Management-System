/** @type {import('next').NextConfig} */
const apiOrigin = process.env.API_ORIGIN ?? 'http://localhost:4000';

const nextConfig = {
  reactStrictMode: true,
  // The browser talks only to this site; API calls are forwarded so login cookies stay first-party.
  // Phase 8: pages that carry or show a QR pass never send their address to other sites (no referrer leakage).
  async headers() {
    const noReferrer = [{ key: 'Referrer-Policy', value: 'no-referrer' }];
    return [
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
