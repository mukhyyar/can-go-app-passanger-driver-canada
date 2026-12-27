'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '../../../lib/api';
import { Chip, money } from '../../../components/ui';
import { DataGrid } from '../../../components/data-grid';
import { driverAccountColumn, driverJoinedColumn } from '../../../components/driver-account-column';
import type { GridColumn } from '../../../lib/grid';

type DriverEarningRow = {
  id: string;
  fullName: string;
  userId: string;
  email: string | null;
  phoneE164: string | null;
  account: string;
  joinedAt: string;
  n: number;
  grossFare: number;
  commission: number;
  tips: number;
  netEarning: number;
  earning: number;
  walletBalance: string;
  available: string;
  pending: string;
  lifetimeEarned: string;
  lifetimePaidOut: string;
  walletVariance: number;
};

type EarningsResponse = {
  summary: {
    trips: number;
    grossFare: number;
    commission: number;
    tips: number;
    netEarning: number;
    walletBalance: number;
    available: number;
    pending: number;
    lifetimePaidOut: number;
  };
  items: DriverEarningRow[];
};

const RANGES = [
  { key: '7d', label: '7d' },
  { key: '30d', label: '30d' },
  { key: '90d', label: '90d' },
  { key: 'all', label: 'All time' },
] as const;

export default function DriverEarningsPage() {
  const router = useRouter();
  const [range, setRange] = useState<(typeof RANGES)[number]['key']>('all');
  const [data, setData] = useState<EarningsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setErr(null);
    api<EarningsResponse>(`/admin/earnings?range=${encodeURIComponent(range)}`)
      .then(setData)
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [range]);

  useEffect(() => {
    load();
  }, [load]);

  const columns: GridColumn[] = [
    { key: 'fullName', label: 'Driver', type: 'text', render: (r) => <strong>{String(r.fullName)}</strong> },
    {
      key: 'contact',
      label: 'Contact',
      type: 'text',
      getValue: (r) => r.phoneE164 || r.email,
      render: (r) => <span className="muted">{String(r.phoneE164 || r.email || '—')}</span>,
    },
    driverAccountColumn,
    driverJoinedColumn,
    { key: 'n', label: 'Trips', type: 'number', align: 'right' },
    {
      key: 'grossFare',
      label: 'Gross Fare',
      type: 'number',
      align: 'right',
      render: (r) => <>{money(Number(r.grossFare ?? 0), 'CAD')}</>,
    },
    {
      key: 'commission',
      label: 'Driver Commission',
      type: 'number',
      align: 'right',
      render: (r) => <>{money(Number(r.commission ?? 0), 'CAD')}</>,
    },
    {
      key: 'netEarning',
      label: 'Net Profit',
      type: 'number',
      align: 'right',
      render: (r) => <strong>{money(Number(r.netEarning ?? r.earning ?? 0), 'CAD')}</strong>,
    },
    {
      key: 'walletBalance',
      label: 'Wallet Balance',
      type: 'number',
      align: 'right',
      render: (r) => <>{money(Number(r.walletBalance ?? 0), 'CAD')}</>,
    },
    {
      key: 'available',
      label: 'Available',
      type: 'number',
      align: 'right',
      render: (r) => <>{money(Number(r.available ?? 0), 'CAD')}</>,
    },
    {
      key: 'pending',
      label: 'On Hold',
      type: 'number',
      align: 'right',
      render: (r) => <>{money(Number(r.pending ?? 0), 'CAD')}</>,
    },
    {
      key: 'lifetimePaidOut',
      label: 'Paid Out',
      type: 'number',
      align: 'right',
      render: (r) => <>{money(Number(r.lifetimePaidOut ?? 0), 'CAD')}</>,
    },
    {
      key: 'walletVariance',
      label: 'Sync',
      type: 'number',
      render: (r) => {
        const v = Number(r.walletVariance ?? 0);
        if (Math.abs(v) <= 0.05) return <Chip tone="ok">Synced</Chip>;
        return (
          <Chip tone="warn" title={`Wallet vs trip net variance: ${money(v, 'CAD')}`}>
            {v >= 0 ? `+${money(v, 'CAD')}` : money(v, 'CAD')}
          </Chip>
        );
      },
    },
  ];

  const s = data?.summary;

  return (
    <div>
      <div className="table-toolbar">
        <div>
          <h1 className="page-title">Driver earnings</h1>
          <p className="page-sub" style={{ marginBottom: 0 }}>
            Every driver, newest first, including those without trips. Click a column name to sort. Trips and fares follow the chosen period;
            wallet amounts are always current. Test accounts are listed but not counted in the totals.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              className={`btn sm ${range === r.key ? '' : 'ghost'}`}
              onClick={() => setRange(r.key)}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {err && <p className="err">{err}</p>}

      <div className="kpis" style={{ marginBottom: 14 }}>
        <div className="kpi">
          <div className="label">Completed Trips</div>
          <div className="value">{s ? s.trips : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">Gross Fares</div>
          <div className="value">{s ? money(s.grossFare, 'CAD') : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">Driver Commission</div>
          <div className="value">{s ? money(s.commission, 'CAD') : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">Net Driver Profit</div>
          <div className="value">{s ? money(s.netEarning, 'CAD') : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">Total Wallet Balance</div>
          <div className="value">{s ? money(s.walletBalance, 'CAD') : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">Total Paid Out</div>
          <div className="value">{s ? money(s.lifetimePaidOut, 'CAD') : '—'}</div>
        </div>
      </div>

      <DataGrid
        rows={(data?.items ?? []) as unknown as Record<string, unknown>[]}
        columns={columns}
        loading={loading}
        error={err}
        persistKey={`/admin/earnings/${range}`}
        onRefresh={load}
        getRowId={(r) => String(r.id)}
        onRowClick={(r) => router.push(`/wallet/${String(r.id)}`)}
      />
    </div>
  );
}
