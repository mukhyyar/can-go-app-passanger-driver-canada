'use client';

import Link from 'next/link';
import { useDismiss } from '../lib/use-dismiss';
import { useRef, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';

type Live = Record<string, number>;

/** What each count means and where it leads. Keys match /admin/notices. */
const ITEMS = [
  { key: 'pendingKyc', href: '/kyc', label: 'Drivers pending KYC' },
  { key: 'slaBreached', href: '/cases', label: 'Support cases past SLA' },
  { key: 'failedPayments', href: '/payments', label: 'Failed payments' },
  { key: 'vipPending', href: '/vip', label: 'VIP requests' },
  { key: 'ratingsReview', href: '/ratings', label: 'Ratings to review' },
] as const;

export function DriverNotices() {
  const { token } = useAuth();
  const canView = Boolean(token);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  useDismiss(wrapRef, open, () => setOpen(false));
  const [live, setLive] = useState<Live | null>(null);

  useEffect(() => {
    if (!canView) return;

    let active = true;
    function pull() {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      api<Live>('/admin/notices')
        .then((d) => {
          if (active) setLive(d);
        })
        .catch(() => undefined);
    }

    function onVisibility() {
      if (document.visibilityState === 'visible') pull();
    }

    pull();
    const t = setInterval(pull, 20000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [canView]);

  // Only what the API returned: items this admin cannot open are absent.
  const items = ITEMS.filter((i) => live && i.key in live).map((i) => ({
    ...i,
    value: live?.[i.key] ?? 0,
  }));
  const badge = items.reduce((n, i) => n + i.value, 0);
  const alert = badge > 0;

  return (
    <div className="notice-wrap" ref={wrapRef}>
      <button className="notice-btn" onClick={() => setOpen((o) => !o)} aria-label="Notifications">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.7 21a2 2 0 01-3.4 0" />
        </svg>
        {alert && <span className="dot" />}
        {badge > 0 && <span className="notice-count">{badge > 9 ? '9+' : badge}</span>}
      </button>
      {open && (
        <div className="notice-drop">
          <p className="muted" style={{ padding: '6px 10px', margin: 0 }}>Needs attention</p>
          {items.length === 0 && (
            <p className="muted" style={{ padding: '6px 10px', margin: 0 }}>Nothing to show.</p>
          )}
          {items.map((i) => (
            <Link key={i.key} href={i.href} onClick={() => setOpen(false)}>
              <span>{i.label}</span>
              <strong>{i.value}</strong>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
