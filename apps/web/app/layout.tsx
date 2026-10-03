import type { ReactNode } from 'react';

export const metadata = {
  title: 'SGK Growth Partner Platform',
  description: 'Shri Gurukeshav Projects — Growth Partner cabin booking',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN">
      <body>{children}</body>
    </html>
  );
}
