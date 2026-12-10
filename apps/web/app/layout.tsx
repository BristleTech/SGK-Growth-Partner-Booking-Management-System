import type { ReactNode } from 'react';
import './globals.css';
import { NavTracker } from '../components/BackLink';

export const metadata = {
  title: 'SGK Growth Partner Platform',
  description: 'Shri Gurukeshav Projects — Growth Partner cabin booking',
};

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
