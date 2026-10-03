import type { ReactNode } from 'react';

/** V0.5 auth card: logo on top, content below. */
export function AuthCard({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <main className="auth">
      <div className={wide ? 'card wide' : 'card'}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/sgk-logo.png" alt="Shri Gurukeshav Projects" className="logo" width={170} height={123} />
        {children}
      </div>
    </main>
  );
}
