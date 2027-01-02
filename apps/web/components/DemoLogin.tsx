'use client';
import { useEffect, useState } from 'react';
import { api, ApiCallError } from '../lib/api';
import { longDate } from '../lib/time';

interface Demo { on: boolean; mobile: string; expiresAt: string | null; code?: string }

/** Admin → Booking settings: the look-only login Google Play's reviewer uses (0074). The code is shown once. */
export function DemoLogin() {
  const [d, setD] = useState<Demo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function call(method: 'GET' | 'POST' | 'DELETE') {
    setBusy(true);
    setError(null);
    try {
      setD(await api<Demo>('/admin/demo-login', { method }));
    } catch (e) {
      setError(e instanceof ApiCallError ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => { void call('GET'); }, []);

  return (
    <section className="panel">
      <h2 className="section-title">Demo login for app reviewers</h2>
      <p className="body-sm">Lets Google Play&apos;s reviewer open the app as a demo Growth Partner. It can look around, but it cannot book or send anything, and it never sees real projects.</p>
      {d && (d.on ? (
        <p className="body-sm"><span className="badge badge-ok">On</span> until {longDate(d.expiresAt!.slice(0, 10))}</p>
      ) : <p className="body-sm"><span className="badge badge-neutral">Off</span></p>)}
      {d?.code && (
        <div className="banner banner-info" role="status">
          Mobile number <b>{d.mobile}</b>, code <b>{d.code}</b>. Copy the code now: it is not shown again. Put both in Play Console under App access.
        </div>
      )}
      {error && <div className="banner banner-error" role="alert">{error}</div>}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-outline btn-sm" disabled={busy || !d} onClick={() => call('POST')}>{d?.on ? 'Make a new code' : 'Turn on'}</button>
        {d?.on && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => call('DELETE')}>Turn off</button>}
      </div>
      {d?.on && <p className="help">A new code replaces the old one and signs the reviewer out.</p>}
    </section>
  );
}
