import type { ReactNode } from 'react';
import './globals.css';
import { NavTracker } from '../components/BackLink';
import { PwaRegister } from '../components/PwaRegister';

export const metadata = {
  title: 'SGK Growth Partner Platform',
  description: 'Shri Gurukeshav Projects — Growth Partner cabin booking and projects',
  applicationName: 'SGK Growth Partner',
  appleWebApp: { capable: true, title: 'SGK Partner', statusBarStyle: 'default' as const },
  icons: { icon: '/icons/icon-192.png', apple: '/icons/apple-touch-icon.png' },
};

export const viewport = { themeColor: '#304C0F' };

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
        <PwaRegister />
        {children}
      </body>
    </html>
  );
}
