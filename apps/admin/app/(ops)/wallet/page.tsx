'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, hasPermission } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useToast } from '../../../components/toast';
import { Chip, money, statusTone, when } from '../../../components/ui';
import { DataGrid } from '../../../components/data-grid';
import { driverAccountColumn, driverJoinedColumn } from '../../../components/driver-account-column';
import type { GridColumn } from '../../../lib/grid';

type DriverWalletSummaryRow = {
  driverId: string;
  userId: string;
  fullName: string;
  email: string | null;
  phoneE164: string | null;
  account: string;
  joinedAt: string;
  approvalStatus: string;
  isActivated: boolean;
  completedTrips: number;
  onHoldCount: number;
  currency: string;
  balance: string;
  available: string;
  pending: string;
  processingPayouts: string;
  lifetimeEarned: string;
  lifetimePaidOut: string;
  nextAvailableAt: string | null;
};

type DriverWalletsResponse = {
  currency: string;
  summary: {
    totalDrivers: number;
    driversWithBalance: number;
    totalBalance: string;
    totalAvailable: string;
    totalPending: string;
    totalLifetimeEarned: string;
    totalPaidOut: string;
    totalOnHoldEntries: number;
  };
  items: DriverWalletSummaryRow[];
};

type WalletEntryRow = {
  id: string;
  type: string;
  direction: string;
  amount: string;
  currency: string;
  status: string;
  description: string;
  rideId: string | null;
  availableAt: string | null;
  createdAt: string;
  onHold?: boolean;
  driver?: {
    id: string;
    userId: string;
    fullName: string | null;
    email: string | null;
    phoneE164: string | null;
  };
};

const TABS = ['WALLETS', 'LEDGER'] as const;
const DRIVER_FILTERS = ['ALL', 'HAS_BALANCE', 'ON_HOLD'] as const;
const LEDGER_FILTERS = ['ALL', 'HOLD', 'EARNING', 'ADJUSTMENT', 'PAYOUT'] as const;

export default function DriverWalletPage() {
  const router = useRouter();
  const { me } = useAuth();
  const toast = useToast();
  const canView = hasPermission(me?.permissions, 'finance.view');
  const canManage = hasPermission(me?.permissions, 'finance.wallet_manage');

  const [tab, setTab] = useState<(typeof TABS)[number]>('WALLETS');

  // Tab 1: Synced driver wallets
  const [driverFilter, setDriverFilter] = useState<(typeof DRIVER_FILTERS)[number]>('ALL');
  const [walletsData, setWalletsData] = useState<DriverWalletsResponse | null>(null);
  const [walletsLoading, setWalletsLoading] = useState(true);
  const [walletsErr, setWalletsErr] = useState<string | null>(null);

  // Tab 2: Ledger & Holds (default ALL)
  const [filter, setFilter] = useState<(typeof LEDGER_FILTERS)[number]>('ALL');
  const [rows, setRows] = useState<WalletEntryRow[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');

  const loadWallets = useCallback(() => {
    if (!canView) return;
    setWalletsLoading(true);
    setWalletsErr(null);
    api<DriverWalletsResponse>('/admin/wallet/drivers')
      .then(setWalletsData)
      .catch((e) => setWalletsErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setWalletsLoading(false));
  }, [canView]);

  const loadEntries = useCallback(() => {
    if (!canView) return;
    setLoading(true);
    setErr(null);
    const q = new URLSearchParams();
    if (filter === 'HOLD') q.set('holdOnly', 'true');
    else if (filter !== 'ALL') q.set('type', filter);
    q.set('limit', '100');
    api<{ items: WalletEntryRow[] }>(`/admin/wallet/entries?${q}`)
      .then((d) => {
        setRows(Array.isArray(d?.items) ? d.items : []);
        setSelected(new Set());
      })
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [filter, canView]);

  useEffect(() => {
    loadWallets();
  }, [loadWallets]);

  useEffect(() => {
    if (tab === 'LEDGER') loadEntries();
  }, [tab, loadEntries]);

  async function releaseIds(ids: string[]) {
    const r = reason.trim();
    if (r.length < 3) {
      toast.push('Enter a reason (min 3 characters)', 'bad');
      return;
    }
    if (!ids.length) {
      toast.push('Select at least one entry', 'bad');
      return;
    }
    setBusy(true);
    try {
      const res = await api<{
        released: number;
        skipped: number;
        failed: number;
      }>('/admin/wallet/entries/release-bulk', {
        method: 'POST',
        body: JSON.stringify({ entryIds: ids, reason: r }),
      });
      toast.push(
        `Released ${res.released}, skipped ${res.skipped}, failed ${res.failed}`,
        res.failed ? 'bad' : 'ok',
      );
      setReason('');
      loadEntries();
      loadWallets();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
    } finally {
      setBusy(false);
    }
  }

  const filteredDrivers = useMemo(() => {
    const items = walletsData?.items ?? [];
    if (driverFilter === 'HAS_BALANCE') {
      return items.filter((d) => Number(d.balance) > 0 || Number(d.lifetimeEarned) > 0);
    }
    if (driverFilter === 'ON_HOLD') {
      return items.filter((d) => Number(d.pending) > 0 || d.onHoldCount > 0);
    }
    return items;
  }, [walletsData, driverFilter]);

  const driverColumns: GridColumn[] = [
    {
      key: 'fullName',
      label: 'Driver',
      type: 'text',
      render: (r) => <strong>{String(r.fullName || r.email || r.driverId)}</strong>,
    },
    {
      key: 'contact',
      label: 'Contact',
      type: 'text',
      getValue: (r) => r.phoneE164 || r.email,
      render: (r) => (
        <span className="muted">{String(r.phoneE164 || r.email || '—')}</span>
      ),
    },
    driverAccountColumn,
    driverJoinedColumn,
    { key: 'completedTrips', label: 'Trips', type: 'number', align: 'right' },
    {
      key: 'balance',
      label: 'Wallet Balance',
      type: 'number',
      align: 'right',
      render: (r) => <strong>{money(Number(r.balance ?? 0), String(r.currency || 'CAD'))}</strong>,
    },
    {
      key: 'available',
      label: 'Available',
      type: 'number',
      align: 'right',
      render: (r) => <>{money(Number(r.available ?? 0), String(r.currency || 'CAD'))}</>,
    },
    {
      key: 'pending',
      label: 'On Hold',
      type: 'number',
      align: 'right',
      render: (r) => {
        const p = Number(r.pending ?? 0);
        return p > 0 ? (
          <Chip tone="warn">{money(p, String(r.currency || 'CAD'))}</Chip>
        ) : (
          money(0, String(r.currency || 'CAD'))
        );
      },
    },
    {
      key: 'lifetimeEarned',
      label: 'Lifetime Earned',
      type: 'number',
      align: 'right',
      render: (r) => <>{money(Number(r.lifetimeEarned ?? 0), String(r.currency || 'CAD'))}</>,
    },
    {
      key: 'lifetimePaidOut',
      label: 'Paid Out',
      type: 'number',
      align: 'right',
      render: (r) => <>{money(Number(r.lifetimePaidOut ?? 0), String(r.currency || 'CAD'))}</>,
    },
    {
      key: 'approvalStatus',
      label: 'KYC',
      type: 'enum',
      render: (r) => (
        <Chip tone={statusTone(String(r.approvalStatus))}>
          {String(r.approvalStatus)}
        </Chip>
      ),
    },
  ];

  const gridRows = useMemo(
    () =>
      rows.map((e) => ({
        ...e,
        driverName: e.driver?.fullName || e.driver?.email || e.driver?.id || '—',
        userId: e.driver?.userId || '',
        driverId: e.driver?.id || '',
        holdLabel: e.onHold ? 'ON HOLD' : e.status,
      })),
    [rows],
  );

  const ledgerColumns: GridColumn[] = [
    { key: 'driverName', label: 'Driver', type: 'text' },
    { key: 'type', label: 'Type', type: 'enum' },
    { key: 'direction', label: 'Dir', type: 'enum' },
    {
      key: 'amount',
      label: 'Amount',
      type: 'text',
      render: (r) => (
        <>
          {String(r.currency)} {String(r.amount)}
        </>
      ),
    },
    {
      key: 'holdLabel',
      label: 'Status',
      type: 'enum',
      render: (r) => (
        <Chip tone={r.onHold ? 'warn' : statusTone(String(r.status))}>
          {String(r.holdLabel)}
        </Chip>
      ),
    },
    {
      key: 'availableAt',
      label: 'Available at',
      type: 'date',
      render: (r) => <>{r.availableAt ? when(String(r.availableAt)) : '—'}</>,
    },
    {
      key: 'createdAt',
      label: 'Created',
      type: 'date',
      render: (r) => <>{when(String(r.createdAt))}</>,
    },
    {
      key: 'description',
      label: 'Description',
      type: 'text',
    },
  ];

  if (!canView) {
    return (
      <div>
        <h1 className="page-title">Driver Wallet</h1>
        <p className="muted">You need the finance.view permission.</p>
      </div>
    );
  }

  const ws = walletsData?.summary;

  return (
    <div>
      <div className="table-toolbar">
        <div>
          <h1 className="page-title">Driver Wallet</h1>
          <p className="page-sub" style={{ marginBottom: 0 }}>
            Synced driver balances, hold earnings, Release Now, and ledger adjustments.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`btn sm ${tab === 'WALLETS' ? '' : 'ghost'}`}
            onClick={() => setTab('WALLETS')}
          >
            Driver Wallets ({ws?.totalDrivers ?? '…'})
          </button>
          <button
            type="button"
            className={`btn sm ${tab === 'LEDGER' ? '' : 'ghost'}`}
            onClick={() => setTab('LEDGER')}
          >
            Ledger &amp; Holds
            {ws && ws.totalOnHoldEntries > 0 ? ` (${ws.totalOnHoldEntries} on hold)` : ''}
          </button>
        </div>
      </div>

      <div className="kpis" style={{ marginBottom: 14 }}>
        <div className="kpi">
          <div className="label">Total Wallet Balance</div>
          <div className="value">{ws ? money(Number(ws.totalBalance), ws ? walletsData?.currency : 'CAD') : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">Available Now</div>
          <div className="value">{ws ? money(Number(ws.totalAvailable), walletsData?.currency) : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">On Hold</div>
          <div className="value">{ws ? money(Number(ws.totalPending), walletsData?.currency) : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">Total Paid Out</div>
          <div className="value">{ws ? money(Number(ws.totalPaidOut), walletsData?.currency) : '—'}</div>
        </div>
        <div className="kpi">
          <div className="label">Drivers with Balance</div>
          <div className="value">
            {ws ? `${ws.driversWithBalance} / ${ws.totalDrivers}` : '—'}
          </div>
        </div>
      </div>

      {tab === 'WALLETS' ? (
        <>
          <div
            className="panel"
            style={{
              marginBottom: 12,
              padding: 12,
              display: 'flex',
              gap: 8,
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {DRIVER_FILTERS.map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`btn sm ${driverFilter === f ? '' : 'ghost'}`}
                  onClick={() => setDriverFilter(f)}
                >
                  {f === 'ALL' ? 'All Drivers' : f === 'HAS_BALANCE' ? 'Has Balance' : 'On Hold'}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn ghost sm"
              onClick={loadWallets}
              disabled={walletsLoading}
            >
              {walletsLoading ? 'Syncing wallets…' : 'Sync Wallets'}
            </button>
          </div>

          <DataGrid
            rows={filteredDrivers as unknown as Record<string, unknown>[]}
            columns={driverColumns}
            loading={walletsLoading}
            error={walletsErr}
            persistKey={`/admin/wallet/drivers/${driverFilter}`}
            onRefresh={loadWallets}
            getRowId={(r) => String(r.driverId)}
            onRowClick={(row) => {
              const driverId = String(row.driverId || '');
              if (driverId) router.push(`/wallet/${driverId}`);
            }}
          />
        </>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            {LEDGER_FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                className={`btn sm ${filter === f ? '' : 'ghost'}`}
                onClick={() => setFilter(f)}
              >
                {f === 'HOLD' ? 'On hold' : f}
              </button>
            ))}
          </div>

          {canManage && (
            <div
              className="panel"
              style={{
                marginBottom: 12,
                padding: 12,
                display: 'flex',
                gap: 8,
                flexWrap: 'wrap',
                alignItems: 'center',
              }}
            >
              <input
                className="field"
                style={{ flex: 1, minWidth: 220, margin: 0 }}
                placeholder="Reason for release (required)"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <button
                type="button"
                className="btn sm"
                disabled={busy || selected.size === 0}
                onClick={() => void releaseIds([...selected])}
              >
                Release selected ({selected.size})
              </button>
            </div>
          )}

          <DataGrid
            rows={gridRows as unknown as Record<string, unknown>[]}
            columns={ledgerColumns}
            loading={loading}
            error={err}
            persistKey={`/admin/wallet/${filter}`}
            onRefresh={loadEntries}
            getRowId={(r) => String(r.id)}
            onRowClick={(row) => {
              const driverId = String(row.driverId || '');
              if (driverId) router.push(`/wallet/${driverId}`);
              else if (row.userId) router.push(`/users/${String(row.userId)}?tab=wallet`);
            }}
            toolbar={
              canManage ? (
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={
                      gridRows.length > 0 &&
                      gridRows.every((r) => selected.has(r.id))
                    }
                    onChange={(e) => {
                      if (e.target.checked) {
                        setSelected(new Set(gridRows.filter((r) => r.onHold).map((r) => r.id)));
                      } else {
                        setSelected(new Set());
                      }
                    }}
                  />
                  Select all on-hold
                </label>
              ) : null
            }
          />

          {canManage && gridRows.some((r) => r.onHold) && (
            <div style={{ marginTop: 12 }}>
              <p className="muted" style={{ fontSize: 13 }}>
                Tip: open a row for driver wallet detail, or tick on-hold rows above then Release
                selected. Click a driver name row to manage.
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                {gridRows
                  .filter((r) => r.onHold)
                  .slice(0, 20)
                  .map((r) => (
                    <label
                      key={r.id}
                      className="chip"
                      style={{
                        display: 'inline-flex',
                        gap: 6,
                        alignItems: 'center',
                        cursor: 'pointer',
                        padding: '4px 8px',
                        border: '1px solid var(--border, #ddd)',
                        borderRadius: 8,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selected.has(r.id)}
                        onChange={(e) => {
                          setSelected((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(r.id);
                            else next.delete(r.id);
                            return next;
                          });
                        }}
                      />
                      <span>
                        {r.driverName} · {r.currency} {r.amount}
                      </span>
                      <button
                        type="button"
                        className="btn ghost sm"
                        disabled={busy}
                        onClick={(ev) => {
                          ev.preventDefault();
                          void releaseIds([r.id]);
                        }}
                      >
                        Release
                      </button>
                    </label>
                  ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
