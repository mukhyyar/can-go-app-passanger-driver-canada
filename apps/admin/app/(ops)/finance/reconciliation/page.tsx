'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, hasPermission } from '../../../../lib/api';
import { useAuth } from '../../../../lib/auth';
import { useToast } from '../../../../components/toast';
import { Chip, money } from '../../../../components/ui';
import { DataGrid } from '../../../../components/data-grid';
import type { GridColumn } from '../../../../lib/grid';

type ReconciliationCheck = {
  id: string;
  title: string;
  expected: number;
  actual: number;
  variance: number;
  status: 'OK' | 'WARN';
  detail: string;
};

type ReconciliationDiscrepancy = {
  id: string;
  category: 'WALLET_SYNC' | 'PAYMENT_CHARGE' | 'REFUND_SYNC' | 'FINANCIAL_RECORD';
  entityType: 'RIDE' | 'PAYMENT';
  entityId: string;
  publicCode: string;
  driverId: string | null;
  driverName: string;
  expected: number;
  actual: number;
  variance: number;
  reason: string;
};

type ReconciliationResponse = {
  summary: {
    totalChecks: number;
    passedChecks: number;
    warningChecks: number;
    discrepancyCount: number;
  };
  checks: ReconciliationCheck[];
  discrepancies: ReconciliationDiscrepancy[];
};

const RANGES = [
  { key: '7d', label: '7d' },
  { key: '30d', label: '30d' },
  { key: '90d', label: '90d' },
  { key: 'all', label: 'All time' },
] as const;

export default function ReconciliationPage() {
  const router = useRouter();
  const { me } = useAuth();
  const toast = useToast();
  const canManageWallet = hasPermission(me?.permissions, 'finance.wallet_manage');
  const [range, setRange] = useState<(typeof RANGES)[number]['key']>('all');
  const [data, setData] = useState<ReconciliationResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setErr(null);
    api<ReconciliationResponse>(
      `/admin/finance/reconciliation?range=${encodeURIComponent(range)}`,
    )
      .then(setData)
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [range]);

  useEffect(() => {
    load();
  }, [load]);

  async function syncWallets() {
    setSyncing(true);
    try {
      const res = await api<{ driversChecked: number; entriesCreated: number }>(
        '/admin/finance/reconcile-wallets',
        { method: 'POST' },
      );
      toast.push(
        `Checked ${res.driversChecked} drivers · created ${res.entriesCreated} missing wallet entries`,
        'ok',
      );
      load();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
    } finally {
      setSyncing(false);
    }
  }

  const columns: GridColumn[] = [
    {
      key: 'category',
      label: 'Category',
      type: 'enum',
      render: (r) => <Chip tone="warn">{String(r.category)}</Chip>,
    },
    {
      key: 'publicCode',
      label: 'Ride / Entity',
      type: 'text',
      render: (r) => <span className="mono">{String(r.publicCode)}</span>,
    },
    { key: 'driverName', label: 'Driver', type: 'text' },
    {
      key: 'expected',
      label: 'Expected',
      type: 'number',
      align: 'right',
      render: (r) => <>{money(Number(r.expected), 'CAD')}</>,
    },
    {
      key: 'actual',
      label: 'Actual',
      type: 'number',
      align: 'right',
      render: (r) => <>{money(Number(r.actual), 'CAD')}</>,
    },
    {
      key: 'variance',
      label: 'Variance',
      type: 'number',
      align: 'right',
      render: (r) => {
        const v = Number(r.variance);
        return (
          <strong style={{ color: Math.abs(v) > 0.05 ? 'var(--bad, #dc2626)' : undefined }}>
            {v >= 0 ? `+${money(v, 'CAD')}` : money(v, 'CAD')}
          </strong>
        );
      },
    },
    { key: 'reason', label: 'Details', type: 'text' },
  ];

  return (
    <div>
      <div className="table-toolbar">
        <div>
          <h1 className="page-title">Finance Reconciliation</h1>
          <p className="page-sub" style={{ marginBottom: 0 }}>
            Live cross-checks across Stripe payments, completed rides, RideFinancial records, and
            driver wallet ledgers.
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
          {canManageWallet && (
            <button
              type="button"
              className="btn sm"
              disabled={syncing || loading}
              onClick={syncWallets}
            >
              {syncing ? 'Syncing wallets…' : 'Reconcile Wallets'}
            </button>
          )}
          <button type="button" className="btn ghost sm" onClick={load} disabled={loading}>
            Refresh
          </button>
        </div>
      </div>

      {err && <p className="err">{err}</p>}

      <div className="grid-2" style={{ gap: 12, marginBottom: 16 }}>
        {(data?.checks ?? []).map((chk) => {
          const isCount = chk.id === 'ride_financial_coverage';
          return (
            <div className="panel" key={chk.id}>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                <strong>{chk.title}</strong>
                <Chip tone={chk.status === 'OK' ? 'ok' : 'warn'}>
                  {chk.status === 'OK' ? 'Balanced' : 'Variance'}
                </Chip>
              </div>
              <div
                style={{
                  display: 'flex',
                  gap: 16,
                  flexWrap: 'wrap',
                  fontSize: 13,
                  marginBottom: 6,
                }}
              >
                <span>
                  Expected:{' '}
                  <strong>{isCount ? chk.expected : money(chk.expected, 'CAD')}</strong>
                </span>
                <span>
                  Actual: <strong>{isCount ? chk.actual : money(chk.actual, 'CAD')}</strong>
                </span>
                <span>
                  Variance:{' '}
                  <strong>
                    {isCount
                      ? chk.variance
                      : chk.variance >= 0
                        ? `+${money(chk.variance, 'CAD')}`
                        : money(chk.variance, 'CAD')}
                  </strong>
                </span>
              </div>
              <div className="muted" style={{ fontSize: 12 }}>
                {chk.detail}
              </div>
            </div>
          );
        })}
      </div>

      <div className="panel" style={{ marginBottom: 12 }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>Discrepancy Queue</h3>
          {data && (
            <Chip tone={data.summary.discrepancyCount === 0 ? 'ok' : 'warn'}>
              {data.summary.discrepancyCount === 0
                ? 'All checks balanced'
                : `${data.summary.discrepancyCount} discrepancies`}
            </Chip>
          )}
        </div>
        {data && data.discrepancies.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            All checks balanced — no discrepancies found for this range.
          </p>
        ) : (
          <DataGrid
            rows={(data?.discrepancies ?? []) as unknown as Record<string, unknown>[]}
            columns={columns}
            loading={loading}
            error={err}
            persistKey={`/admin/finance/reconciliation/${range}`}
            onRefresh={load}
            getRowId={(r) => String(r.id)}
            onRowClick={(r) => {
              if (r.category === 'WALLET_SYNC' && r.driverId) {
                router.push(`/wallet/${String(r.driverId)}`);
              } else if (r.entityType === 'PAYMENT') {
                router.push(`/payments/${String(r.entityId)}`);
              } else {
                router.push(`/rides/${String(r.entityId)}`);
              }
            }}
          />
        )}
      </div>
    </div>
  );
}
