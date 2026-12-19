'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, hasPermission } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Chip } from '../ui';

const ITEMS = [
  { key: 'pendingKyc', label: 'Drivers pending KYC', href: '/kyc', permission: 'kyc.view', tone: 'warn' },
  { key: 'slaBreached', label: 'Support cases past SLA', href: '/cases?queue=sla', permission: 'cases.view', tone: 'bad' },
  { key: 'failedPayments', label: 'Failed payments (all time)', href: '/payments', permission: 'payments.view', tone: 'bad' },
  { key: 'ratingsReview', label: 'Ratings awaiting review', href: '/ratings', permission: 'ratings.view', tone: 'info' },
  { key: 'vipPending', label: 'VIP requests', href: '/vip', permission: 'users.vip', tone: 'info' },
] as const;

/** Queues an admin has to act on. Not affected by the dashboard filters. */
export function NeedsAttention() {
  const { me } = useAuth();
  const [counts, setCounts] = useState<Record<string, number> | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const load = () =>
      api<{ live: Record<string, number> }>('/admin/dashboard/kpis?range=today')
        .then((d) => {
          setCounts(d.live);
          setErr(null);
        })
        .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
    void load();
    const id = window.setInterval(load, 30_000);
    return () => window.clearInterval(id);
  }, []);

  const items = ITEMS.filter((i) => hasPermission(me?.permissions, i.permission));
  if (!items.length) return null;

  return (
    <section className="band">
      <h2>Needs attention</h2>
      {err && <p className="err">{err}</p>}
      <div className="kpis">
        {items.map((i) => (
          <Link className="kpi" key={i.key} href={i.href}>
            <div className="label">{i.label}</div>
            <div className="value">
              {counts ? <Chip tone={counts[i.key] ? i.tone : 'ok'}>{counts[i.key] ?? 0}</Chip> : '—'}
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
