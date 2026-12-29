'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api } from '../../../../lib/api';
import { serviceLabel } from '../../../../lib/fare';
import { Chip, money, when } from '../../../../components/ui';
import { DataGrid } from '../../../../components/data-grid';
import type { GridColumn } from '../../../../lib/grid';

type CommissionItem = {
  rideId: string;
  publicCode: string;
  createdAt: string;
  driverId: string | null;
  driverName: string;
  serviceType: string;
  currency: string;
  grossFare: number;
  marketplaceFee: number;
  driverCommission: number;
  driverCommissionRate: number;
  discounts: number;
  driverNetTotal: number;
  canRideGrossRevenue: number;
  source: 'ride_financial' | 'price_snapshot';
  model: string;
};

type CommissionResponse = {
  summary: {
    completedTrips: number;
    totalGrossFares: number;
    passengerMarketplaceFees: number;
    driverCommissions: number;
    totalDiscounts: number;
    canRideGrossRevenue: number;
    effectiveTakeRatePct: number;
  };
  rules: Array<{
    id: string;
    serviceType: string;
    vehicleClass: string;
    currency: string;
    platformCommissionPct: number;
    taxPct: number;
  }>;
  items: CommissionItem[];
};

const RANGES = [
  { key: '7d', label: '7d' },
  { key: '30d', label: '30d' },
  { key: '90d', label: '90d' },
  { key: 'all', label: 'All time' },
] as const;

export default function CommissionPage() {
  const router = useRouter();
  const [range, setRange] = useState<(typeof RANGES)[number]['key']>('all');
  const [data, setData] = useState<CommissionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setErr(null);
    api<CommissionResponse>(`/admin/finance/commission?range=${encodeURIComponent(range)}`)
      .then(setData)
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [range]);

  useEffect(() => {
    load();
  }, [load]);

  const columns: GridColumn[] = [
    {
      key: 'publicCode',
      label: 'Ride',
      type: 'text',
      render: (r) => <span className="mono">{String(r.publicCode)}</span>,
    },
    {
      key: 'createdAt',
      label: 'Date',
      type: 'date',
      render: (r) => <>{when(r.createdAt as string)}</>,
    },
    { key: 'driverName', label: 'Driver', type: 'text' },
    {
      key: 'serviceType',
      label: 'Service',
      type: 'enum',
      render: (r) => <Chip>{serviceLabel(String(r.serviceType))}</Chip>,
    },
    {
      key: 'grossFare',
      label: 'Gross Fare',
      type: 'number',
      align: 'right',
      render: (r) => <>{money(Number(r.grossFare), String(r.currency || 'CAD'))}</>,
    },
    {
      key: 'marketplaceFee',
      label: 'Passenger Fee',
      type: 'number',
      align: 'right',
      render: (r) => <>{money(Number(r.marketplaceFee), String(r.currency || 'CAD'))}</>,
    },
    {
      key: 'driverCommission',
      label: 'Driver Comm.',
      type: 'number',
      align: 'right',
      render: (r) => <>{money(Number(r.driverCommission), String(r.currency || 'CAD'))}</>,
    },
    {
      key: 'driverCommissionRate',
      label: 'Rate',
      type: 'number',
      align: 'right',
      render: (r) => <>{(Number(r.driverCommissionRate ?? 0) * 100).toFixed(1)}%</>,
    },
    {
      key: 'discounts',
      label: 'Discounts',
      type: 'number',
      align: 'right',
      render: (r) => {
        const d = Number(r.discounts ?? 0);
        return d > 0 ? money(d, String(r.currency || 'CAD')) : <span className="muted">—</span>;
      },
    },
    {
      key: 'canRideGrossRevenue',
      label: 'CAN-RIDE Rev.',
      type: 'number',
      align: 'right',
      render: (r) => <strong>{money(Number(r.canRideGrossRevenue), String(r.currency || 'CAD'))}</strong>,
    },
    {
      key: 'source',
      label: 'Source',
      type: 'enum',
      render: (r) => (
        <Chip tone={r.source === 'ride_financial' ? 'ok' : 'info'}>
          {r.source === 'ride_financial' ? 'RideFinancial' : String(r.model)}
        </Chip>
      ),
    },
  ];

  const s = data?.summary;

  return (
    <div>
      <div className="table-toolbar">
        <div>
          <h1 className="page-title">Commission &amp; Fees</h1>
          <p className="page-sub" style={{ marginBottom: 0 }}>
            Per-trip passenger marketplace fees, driver commissions, discounts absorbed, and
            effective CAN-RIDE take rate.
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
          <Link className="btn ghost sm" href="/pricing">
            Edit Fare Rules
          </Link>
        </div>
      </div>

      {err && <p className="err">{err}</p>}

      <div className="kpis" style={{ marginBottom: 14 }}>
        <div className="kpi">
          <div className="label">Completed Trips</div>
          <div className="value">{s ? s.completedTrips : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">Gross Ride Fares</div>
          <div className="value">{s ? money(s.totalGrossFares, 'CAD') : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">Passenger Marketplace Fees</div>
          <div className="value">{s ? money(s.passengerMarketplaceFees, 'CAD') : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">Driver Commissions</div>
          <div className="value">{s ? money(s.driverCommissions, 'CAD') : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">Discounts Absorbed</div>
          <div className="value">{s ? money(s.totalDiscounts, 'CAD') : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">CAN-RIDE Gross Revenue</div>
          <div className="value">{s ? money(s.canRideGrossRevenue, 'CAD') : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">Effective Take Rate</div>
          <div className="value">{s ? `${s.effectiveTakeRatePct.toFixed(1)}%` : '—'}</div>
        </div>
      </div>

      {data && data.rules.length > 0 && (
        <div className="panel" style={{ marginBottom: 14 }}>
          <h3 style={{ marginTop: 0 }}>Active Fare Rules</h3>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {data.rules.map((rule) => (
              <Chip key={rule.id} tone="info">
                {serviceLabel(rule.serviceType)} · {rule.vehicleClass} · {rule.platformCommissionPct}% comm ·{' '}
                {rule.taxPct}% tax
              </Chip>
            ))}
          </div>
        </div>
      )}

      <DataGrid
        rows={(data?.items ?? []) as unknown as Record<string, unknown>[]}
        columns={columns}
        loading={loading}
        error={err}
        persistKey={`/admin/finance/commission/${range}`}
        onRefresh={load}
        getRowId={(r) => String(r.rideId)}
        onRowClick={(r) => router.push(`/rides/${String(r.rideId)}`)}
      />
    </div>
  );
}
