'use client';

import Link from 'next/link';
import { useDismiss } from '../lib/use-dismiss';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { when } from './ui';

type Notice = {
  kind: string;
  id: string;
  title: string;
  detail: string;
  href: string;
  at: string;
};

/** `unread` covers everything; `items` holds the newest of each kind. */
type Feed = { asOf: string; unread: number; items: Notice[] };

export function DriverNotices() {
  const { token } = useAuth();
  const canView = Boolean(token);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  useDismiss(wrapRef, open, () => setOpen(false));
  const [feed, setFeed] = useState<Feed | null>(null);
  // Only the latest request may update the bell, so a slow one cannot bring
  // back something that was just opened.
  const latest = useRef(0);

  const pull = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const next = await api<Feed>('/admin/notices');
      if (mine === latest.current) setFeed(next);
    } catch {
      // Keep what is shown; the next pull tries again.
    }
  }, []);

  useEffect(() => {
    if (!canView) return;
    const pullIfVisible = () => {
      if (document.visibilityState === 'visible') void pull();
    };
    pullIfVisible();
    const t = setInterval(pullIfVisible, 20000);
    document.addEventListener('visibilitychange', pullIfVisible);
    return () => {
      latest.current++;
      clearInterval(t);
      document.removeEventListener('visibilitychange', pullIfVisible);
    };
  }, [canView, pull]);

  async function save(path: string, body: object, next: Feed) {
    latest.current++;
    setFeed(next);
    await api(path, { method: 'POST', body: JSON.stringify(body) }).catch(() => undefined);
    await pull();
  }

  function openNotice(n: Notice) {
    setOpen(false);
    if (!feed) return;
    void save(
      '/admin/notices/read',
      { kind: n.kind, id: n.id },
      {
        ...feed,
        unread: Math.max(0, feed.unread - 1),
        items: feed.items.filter((i) => i.kind !== n.kind || i.id !== n.id),
      },
    );
  }

  const unread = feed?.unread ?? 0;
  const items = feed?.items ?? [];

  return (
    <div className="notice-wrap" ref={wrapRef}>
      <button
        className="notice-btn"
        onClick={() => setOpen((o) => !o)}
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.7 21a2 2 0 01-3.4 0" />
        </svg>
        {unread > 0 && <span className="notice-count">{unread}</span>}
      </button>
      {open && (
        <div className="notice-drop">
          <div className="notice-head">
            <strong>Notifications</strong>
            {feed && unread > 0 && (
              <button
                type="button"
                className="btn ghost sm"
                onClick={() =>
                  void save(
                    '/admin/notices/read-all',
                    { before: feed.asOf },
                    { ...feed, unread: 0, items: [] },
                  )
                }
              >
                Mark all as read
              </button>
            )}
          </div>
          {!items.length && (
            <p className="muted notice-empty">
              {feed ? 'You are all caught up.' : 'Loading…'}
            </p>
          )}
          <div className="notice-list">
            {items.map((n) => (
              <Link key={`${n.kind}:${n.id}`} href={n.href} onClick={() => openNotice(n)}>
                <span className="notice-text">
                  <strong>{n.title}</strong>
                  <span className="muted">{n.detail}</span>
                </span>
                <span className="muted notice-time">{when(n.at)}</span>
              </Link>
            ))}
          </div>
          {unread > items.length && items.length > 0 && (
            <p className="muted notice-empty">
              Showing {items.length} of {unread}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
