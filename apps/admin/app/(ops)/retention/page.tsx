'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Chip, Empty, money } from '../../../components/ui';
import { api, hasPermission } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';

type Growth = {
  passengers: { total: number; rode: number; returned: number; repeatRate: number };
  vip: { active: number; share: number };
  referrals: { count: number; credit: number };
  promos: Array<{
    id: string;
    code: string;
    percentOff: number | null;
    amountOff: number | null;
    active: boolean;
    rides: number;
    discount: number;
  }>;
};

export default function Page() {
  const { me } = useAuth();
  const [data, setData] = useState<Growth | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api<Growth>('/admin/growth')
      .then(setData)
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);

  const kpis = data && [
    { label: 'Passengers', value: data.passengers.total, note: `${data.passengers.rode} have completed a ride` },
    {
      label: 'Came back',
      value: `${data.passengers.repeatRate}%`,
      note: `${data.passengers.returned} of ${data.passengers.rode} riders took 2 or more rides`,
    },
    { label: 'VIP passengers', value: data.vip.active, note: `${data.vip.share}% of all passengers` },
    { label: 'Referrals used', value: data.referrals.count, note: `${money(data.referrals.credit)} credit given` },
  ];

  return (
    <div>
      <h1 className="page-title">Retention</h1>
      <p className="page-sub">
        Do passengers come back, and do promo codes help? All time, completed rides only.
        {hasPermission(me?.permissions, 'analytics.view') && (
          <> <Link href="/?tab=retention" style={{ color: 'var(--brand)', fontWeight: 600 }}>See week-by-week retention</Link></>
        )}
      </p>
      {err && <p className="err">{err}</p>}
      {!data && !err && <Empty text="Loading…" />}
      {data && kpis && (
        <>
          <div className="kpis">
            {kpis.map((k) => (
              <div className="kpi" key={k.label}>
                <div className="label">{k.label}</div>
                <div className="value">{k.value}</div>
                <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{k.note}</div>
              </div>
            ))}
          </div>
          <h2 style={{ fontSize: 16, margin: '20px 0 8px' }}>Promo code results</h2>
          <div className="panel table-wrap">
            {data.promos.length === 0 ? (
              <Empty text="No promo codes yet." />
            ) : (
              <table className="data">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Discount</th>
                    <th>Status</th>
                    <th>Completed rides</th>
                    <th>Total discount given</th>
                  </tr>
                </thead>
                <tbody>
                  {data.promos.map((p) => (
                    <tr key={p.id}>
                      <td><strong>{p.code}</strong></td>
                      <td>{p.percentOff ? `${p.percentOff}%` : p.amountOff ? money(p.amountOff) : '—'}</td>
                      <td><Chip tone={p.active ? 'ok' : 'default'}>{p.active ? 'Active' : 'Off'}</Chip></td>
                      <td>{p.rides}</td>
                      <td>{money(p.discount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}
