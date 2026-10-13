'use client';
import { CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Ntf, listNotifications, markAllRead, openNotification, unreadCount, when } from '../lib/notifications';

export function BellIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

function Item({ n, onOpen }: { n: Ntf; onOpen: (n: Ntf) => void }) {
  return (
    <button type="button" className={`ntf${n.read ? '' : ' unread'}`} onClick={() => onOpen(n)}>
      <span className="ic"><BellIcon /></span>
      <span className="tx"><b>{n.title}</b><span>{n.body}</span><small>{when(n.at)}{n.referenceId ? ` · ${n.referenceId}` : ''}</small></span>
      {n.read ? <span style={{ width: 10 }} /> : <span className="udot" aria-label="Unread" />}
    </button>
  );
}

/** Popup width and the minimum gap it keeps from the screen edges. */
const PANEL_MAX_WIDTH = 420;
const PANEL_EDGE = 16;

/**
 * Where the open panel goes: just below the bell, right-aligned to it (as on desktop), but always fully on screen —
 * when the header wraps on a narrow screen the bell can sit at the left edge, so the panel is clamped to the viewport.
 */
function panelPosition(bell: DOMRect, viewportWidth: number, viewportHeight: number): CSSProperties {
  const width = Math.min(PANEL_MAX_WIDTH, viewportWidth - 2 * PANEL_EDGE);
  const right = Math.min(Math.max(PANEL_EDGE, viewportWidth - bell.right), viewportWidth - PANEL_EDGE - width);
  const top = Math.max(PANEL_EDGE, bell.bottom + 8);
  return { position: 'fixed', top, right, width, maxWidth: 'none', maxHeight: Math.max(160, viewportHeight - top - PANEL_EDGE), overflowY: 'auto' };
}

/**
 * Bell (approved Phase 9 design). Staff: opens a panel with the latest 4 and "See all". Partner (V0.5): goes to the
 * Notifications page. Never rendered for Reception (N19).
 */
export function NotificationBell({ allHref, panel, active }: { allHref: string; panel: boolean; active?: boolean }) {
  const router = useRouter();
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Ntf[]>([]);
  const wrap = useRef<HTMLDivElement>(null);
  const bellButton = useRef<HTMLButtonElement>(null);
  const [placement, setPlacement] = useState<CSSProperties | undefined>(undefined);
  const refresh = useCallback(() => unreadCount().then(setCount).catch(() => undefined), []);
  // Keep the open panel on screen and next to the bell, also after a resize, rotation or scroll.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => { if (bellButton.current) setPlacement(panelPosition(bellButton.current.getBoundingClientRect(), document.documentElement.clientWidth, window.innerHeight)); };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, { passive: true });
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place); };
  }, [open]);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 60_000);
    return () => clearInterval(t);
  }, [refresh]);
  useEffect(() => {
    if (!open) return;
    listNotifications({ pageSize: 4 }).then((p) => { setItems(p.items); setCount(p.unreadCount); }).catch(() => undefined);
    const close = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    // Escape closes the panel and returns focus to the bell (keyboard users).
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); bellButton.current?.focus(); } };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', onKey); };
  }, [open]);
  const label = count ? `Notifications, ${count} unread` : 'Notifications';
  const go = async (n: Ntf) => { setOpen(false); router.push(await openNotification(n.id)); };
  if (!panel) return <Link href={allHref} className={`bell${active ? ' on' : ''}`} aria-label={label}><BellIcon />{count > 0 && <span className="dot" />}</Link>;
  return (
    <div className="bell-wrap" ref={wrap}>
      <button ref={bellButton} type="button" className={`bell${active || open ? ' on' : ''}`} aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}><BellIcon />{count > 0 && <span className="dot" />}</button>
      {open && (
        <section className="bell-panel" aria-label="Latest notifications" style={placement}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 className="section-title" style={{ fontSize: 16 }}>Notifications</h2>
            {count > 0 && <button type="button" className="link" onClick={async () => { await markAllRead(); setItems(items.map((i) => ({ ...i, read: true }))); setCount(0); }}>Mark all as read</button>}
          </div>
          {items.length ? items.map((n) => <Item key={n.id} n={n} onOpen={go} />) : <p className="help" style={{ textAlign: 'center' }}>You’re all caught up</p>}
          <Link href={allHref} className="link" style={{ textAlign: 'center', padding: 8 }} onClick={() => setOpen(false)}>See all notifications</Link>
        </section>
      )}
    </div>
  );
}

/** Full Notifications page (V0.5 partner page; approved staff design): All / Unread, Mark all as read, newest first, paged. */
export function NotificationList({ eyebrow, emptyText, scopeNote }: { eyebrow: string; emptyText: string; scopeNote?: string }) {
  const router = useRouter();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: Ntf[]; total: number; pageSize: number; unreadCount: number } | null>(null);
  const load = useCallback(() => listNotifications({ page, unread: unreadOnly }).then(setData).catch(() => undefined), [page, unreadOnly]);
  useEffect(() => {
    load();
  }, [load]);
  if (!data) return null;
  const from = data.total ? (page - 1) * data.pageSize + 1 : 0;
  const to = Math.min(data.total, page * data.pageSize);
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <div><span className="label">{eyebrow}</span><h1 className="h1">Notifications</h1></div>
        {data.unreadCount > 0 && <button className="btn btn-outline btn-sm" onClick={async () => { await markAllRead(); load(); }}>Mark all as read</button>}
      </div>
      <section className="panel">
        <div className="ntf-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={!unreadOnly} onClick={() => { setUnreadOnly(false); setPage(1); }}>All</button>
          <button type="button" role="tab" aria-selected={unreadOnly} onClick={() => { setUnreadOnly(true); setPage(1); }}>Unread ({data.unreadCount})</button>
        </div>
        {data.items.length ? (
          <div style={{ display: 'grid', gap: 10 }}>{data.items.map((n) => <Item key={n.id} n={n} onOpen={async (x) => router.push(await openNotification(x.id))} />)}</div>
        ) : (
          <div className="ntf-empty"><span style={{ width: 52, height: 52, borderRadius: '50%', background: '#EEF5E3', color: '#3B7A14', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><BellIcon /></span><h2 className="section-title">You’re all caught up</h2><p className="help">{emptyText}</p></div>
        )}
        {data.total > data.pageSize && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span className="help">Showing {from}–{to} of {data.total} · newest first</span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-outline btn-sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
              <button className="btn btn-outline btn-sm" disabled={to >= data.total} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          </div>
        )}
      </section>
      {scopeNote && <p className="help">{scopeNote}</p>}
    </>
  );
}
