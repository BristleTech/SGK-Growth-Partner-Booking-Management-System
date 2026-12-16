import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { NavTracker } from '../components/BackLink';

export const metadata: Metadata = {
  title: 'SGK Growth Partner Platform',
  description: 'Shri Gurukeshav Projects — Growth Partner cabin booking and projects',
  // GP PRM Phase 1: installable on phone, tablet and PC (see app/manifest.ts).
  applicationName: 'SGK Growth Partner',
  appleWebApp: { capable: true, title: 'SGK Partner', statusBarStyle: 'default' },
  icons: { icon: [{ url: '/icon-192.png', sizes: '192x192', type: 'image/png' }], apple: [{ url: '/apple-touch-icon.png', sizes: '180x180' }] },
};

export const viewport: Viewport = { themeColor: '#304C0F' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN">
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@400;500;600;700&family=IBM+Plex+Mono:wght@500&display=swap"
        />
      </head>
      <body>
        <NavTracker />
        {children}
      </body>
    </html>
  );
}
