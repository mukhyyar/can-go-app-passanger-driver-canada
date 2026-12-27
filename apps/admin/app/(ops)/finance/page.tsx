'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api } from '../../../lib/api';
import { Chip, money } from '../../../components/ui';

type FinanceOverviewResponse = {
  range?: { key: string; start: string; end: string };
  waterfall: {
    grossBookingValue: number;
    refunds: number;
    netCollected: number;
    grossRideFares: number;
    driverShare: number;
    passengerMarketplaceFee: number;
    driverCommission: number;
    discounts: number;
    canRideGrossRevenue: number;
    gatewayFee: number;
    tax: number;
    netRevenue: number;
  };
  counts: {
    attempts: number;
    succeeded: number;
    refunded?: number;
    failed: number;
    completedRides?: number;
  };
};

const RANGES = [
  { key: '7d', label: '7d' },
  { key: '30d', label: '30d' },
  { key: '90d', label: '90d' },
  { key: 'all', label: 'All time' },
] as const;

type Metric = { key: keyof FinanceOverviewResponse['waterfall']; label: string; hint: string };

const METRIC_GROUPS: Array<{ title: string; metrics: Metric[] }> = [
  {
    title: 'Money collected',
    metrics: [
      { key: 'grossBookingValue', label: 'Gross Collected (GMV)', hint: 'Captured charges incl. refunded' },
      { key: 'refunds', label: 'Refunds Issued', hint: 'Succeeded Stripe & cash refunds' },
      { key: 'netCollected', label: 'Net Collected', hint: 'Gross collected minus refunds' },
      { key: 'tax', label: 'Taxes Collected', hint: 'HST / GST across completed rides' },
    ],
  },
  {
    title: 'Completed rides',
    metrics: [
      { key: 'grossRideFares', label: 'Gross Ride Fares', hint: 'Completed trip fares before commission' },
      { key: 'driverShare', label: 'Driver Share (Net)', hint: 'Net driver profit after commission + tips' },
      { key: 'driverCommission', label: 'Driver Commission', hint: 'Commission deducted from drivers' },
      { key: 'passengerMarketplaceFee', label: 'Passenger Marketplace Fee', hint: 'Platform service fee paid by riders' },
    ],
  },
  {
    title: 'CAN-RIDE revenue',
    metrics: [
      { key: 'discounts', label: 'Discounts Absorbed', hint: 'Return-trip & enquiry discounts' },
      { key: 'canRideGrossRevenue', label: 'CAN-RIDE Gross Revenue', hint: 'Fees + commission − discounts' },
      { key: 'gatewayFee', label: 'Stripe Gateway Fee', hint: 'Recorded Stripe processing fees' },
      { key: 'netRevenue', label: 'CAN-RIDE Net Revenue', hint: 'Gross revenue − gateway fees − refunds' },
    ],
  },
];

export default function FinancePage() {
  const [range, setRange] = useState<(typeof RANGES)[number]['key']>('all');
  const [data, setData] = useState<FinanceOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setErr(null);
    api<FinanceOverviewResponse>(`/admin/finance/overview?range=${encodeURIComponent(range)}`)
      .then(setData)
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [range]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div>
      <div className="table-toolbar" style={{ marginBottom: 20 }}>
        <div>
          <h1 className="page-title">Finance overview</h1>
          <p className="page-sub" style={{ marginBottom: 0 }}>
            Reconciled waterfall across payments, completed rides, driver share, and CAN-RIDE net
            revenue.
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
          <button type="button" className="btn ghost sm" onClick={load} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {err && <p className="err">{err}</p>}

      {METRIC_GROUPS.map((g) => (
        <section className="band" key={g.title}>
          <h2>{g.title}</h2>
          <div className="kpis four">
            {g.metrics.map((m) => (
              <div className="kpi" key={m.key}>
                <div className="label">{m.label}</div>
                <div className="value">{data ? money(data.waterfall[m.key] ?? 0, 'CAD') : '—'}</div>
                <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                  {m.hint}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}

      <div className="grid-2" style={{ gap: 12 }}>
        <div className="panel">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
            <h3 style={{ margin: 0 }}>Payment &amp; trip activity</h3>
            <Chip tone="info">{range === 'all' ? 'All time' : `Last ${range}`}</Chip>
          </div>
          {data ? (
            <dl className="pay-dl">
              <div>
                <dt>Payment attempts</dt>
                <dd>{data.counts.attempts}</dd>
              </div>
              <div>
                <dt>Captured payments</dt>
                <dd>{data.counts.succeeded}</dd>
              </div>
              <div>
                <dt>Refunded / partial</dt>
                <dd>{data.counts.refunded ?? 0}</dd>
              </div>
              <div>
                <dt>Failed payments</dt>
                <dd>{data.counts.failed}</dd>
              </div>
              <div>
                <dt>Completed trips</dt>
                <dd>{data.counts.completedRides ?? 0}</dd>
              </div>
            </dl>
          ) : (
            <p className="muted">{loading ? 'Loading metrics…' : 'No data.'}</p>
          )}
        </div>

        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Finance workspaces</h3>
          <p className="muted" style={{ marginTop: 4 }}>
            Inspect commission rules &amp; trip take rates, audit wallet vs ledger parity, or drill
            into payments and driver earnings.
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
            <Link className="btn sm" href="/finance/commission">
              Commission Ledger
            </Link>
            <Link className="btn sm" href="/finance/reconciliation">
              Reconciliation Checks
            </Link>
            <Link className="btn ghost sm" href="/earnings">
              Driver Earnings
            </Link>
            <Link className="btn ghost sm" href="/wallet">
              Driver Wallet
            </Link>
            <Link className="btn ghost sm" href="/payments">
              Payments
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
