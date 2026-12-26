'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { api, hasPermission } from '../../../../lib/api';
import { useAuth } from '../../../../lib/auth';
import { useToast } from '../../../../components/toast';
import { DataGrid } from '../../../../components/data-grid';
import { Chip, money, statusTone, when } from '../../../../components/ui';
import type { GridColumn } from '../../../../lib/grid';

type WalletDetail = {
  driver: {
    id: string;
    userId: string;
    fullName: string | null;
    email: string | null;
    phoneE164: string | null;
    approvalStatus: string;
    isActivated: boolean;
  };
  currency: string;
  available: string;
  pending: string;
  balance: string;
  processingPayouts: string;
  lifetimeEarned: string;
  lifetimePaidOut: string;
  nextAvailableAt: string | null;
  entries: Entry[];
  nextCursor: string | null;
};

type Entry = {
  id: string;
  type: string;
  direction: string;
  amount: string;
  currency: string;
  status: string;
  description: string;
  availableAt: string | null;
  createdAt: string;
  onHold?: boolean;
  rideId?: string | null;
};

const TYPES: Record<string, string> = {
  EARNING: 'Trip earning',
  PAYOUT: 'Withdrawal',
  ADJUSTMENT: 'Adjustment',
  REVERSAL: 'Reversal',
};

/** POSTED -> "Posted", PENDING_KYC -> "Pending kyc" */
const words = (v: string) => v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, ' ');
const as = (r: Record<string, unknown>) => r as unknown as Entry;
const signed = (e: Entry) => (e.direction === 'DEBIT' ? -1 : 1) * Number(e.amount);
/** Failed and reversed entries never changed the balance. */
const counted = (e: Entry) => e.status !== 'FAILED' && e.status !== 'REVERSED';

export default function DriverWalletDetailPage() {
  const { driverId } = useParams<{ driverId: string }>();
  const { me } = useAuth();
  const toast = useToast();
  const router = useRouter();
  const canView = hasPermission(me?.permissions, 'finance.view');
  const canManage = hasPermission(me?.permissions, 'finance.wallet_manage');
  const [data, setData] = useState<WalletDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');
  const [adjAmount, setAdjAmount] = useState('');
  const [adjDir, setAdjDir] = useState<'CREDIT' | 'DEBIT'>('CREDIT');
  const [adjReason, setAdjReason] = useState('');

  const load = useCallback(() => {
    if (!canView || !driverId) return;
    setLoading(true);
    setErr(null);
    api<WalletDetail>(`/admin/wallet/drivers/${driverId}`)
      .then(setData)
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [driverId, canView]);

  useEffect(() => {
    load();
  }, [load]);

  async function loadOlder() {
    if (!data?.nextCursor) return;
    setBusy(true);
    try {
      const page = await api<{ items: Entry[]; nextCursor: string | null }>(
        `/admin/wallet/entries?driverId=${driverId}&cursor=${data.nextCursor}`,
      );
      setData({ ...data, entries: [...data.entries, ...page.items], nextCursor: page.nextCursor });
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
    } finally {
      setBusy(false);
    }
  }

  async function releaseOne(entryId: string) {
    const r = reason.trim();
    if (r.length < 3) {
      toast.push('Enter a release reason', 'bad');
      return;
    }
    setBusy(true);
    try {
      await api(`/admin/wallet/entries/${entryId}/release`, {
        method: 'POST',
        body: JSON.stringify({ reason: r }),
      });
      toast.push('Released', 'ok');
      load();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
    } finally {
      setBusy(false);
    }
  }

  async function releaseAllPending() {
    const r = reason.trim();
    if (r.length < 3) {
      toast.push('Enter a release reason', 'bad');
      return;
    }
    setBusy(true);
    try {
      const res = await api<{ released: number }>(
        `/admin/wallet/drivers/${driverId}/release-pending`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: r }),
        },
      );
      toast.push(`Released ${res.released} entries`, 'ok');
      setReason('');
      load();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
    } finally {
      setBusy(false);
    }
  }

  async function adjust() {
    const r = adjReason.trim();
    if (r.length < 3) {
      toast.push('Adjustment reason required', 'bad');
      return;
    }
    const amount = Number(adjAmount);
    if (!(amount > 0)) {
      toast.push('Enter an amount above 0', 'bad');
      return;
    }
    const name = data?.driver.fullName || 'this driver';
    if (
      !window.confirm(
        adjDir === 'CREDIT'
          ? `Add ${money(amount, data?.currency)} to the wallet of ${name}?`
          : `Take ${money(amount, data?.currency)} from the wallet of ${name}?`,
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      await api(`/admin/wallet/drivers/${driverId}/adjust`, {
        method: 'POST',
        body: JSON.stringify({
          amount: adjAmount.trim(),
          direction: adjDir,
          reason: r,
        }),
      });
      toast.push('Adjustment saved', 'ok');
      setAdjAmount('');
      setAdjReason('');
      load();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
    } finally {
      setBusy(false);
    }
  }

  if (!canView) {
    return (
      <div>
        <h1 className="page-title">Driver Wallet</h1>
        <p className="muted">You need finance.view.</p>
      </div>
    );
  }

  if (loading && !data) return <p className="muted">Loading…</p>;
  if (err && !data) return <p className="err">{err}</p>;
  if (!data) return null;

  const { driver, currency } = data;
  const amount = (v: string) => money(Number(v), currency);
  const hasHold = Number(data.pending) > 0;

  const columns: GridColumn[] = [
    { key: 'createdAt', label: 'Date', type: 'date', filterable: false, render: (r) => when(as(r).createdAt) },
    { key: 'type', label: 'Type', type: 'enum', getValue: (r) => TYPES[as(r).type] ?? as(r).type },
    {
      key: 'description',
      label: 'Details',
      type: 'text',
      width: 320,
      render: (r) => (
        <span style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{as(r).description}</span>
      ),
    },
    {
      key: 'amount',
      label: 'Amount',
      type: 'number',
      align: 'right',
      getValue: (r) => signed(as(r)),
      render: (r) => {
        const e = as(r);
        const n = signed(e);
        return (
          <strong
            style={{
              color: !counted(e) ? 'var(--muted)' : n < 0 ? 'var(--brand)' : 'var(--green-dark)',
              textDecoration: counted(e) ? undefined : 'line-through',
            }}
          >
            {n < 0 ? '−' : '+'}
            {money(Math.abs(n), e.currency)}
          </strong>
        );
      },
    },
    {
      key: 'status',
      label: 'Status',
      type: 'enum',
      getValue: (r) => (as(r).onHold ? 'On hold' : words(as(r).status)),
      render: (r) => {
        const e = as(r);
        return (
          <>
            <Chip tone={e.onHold ? 'warn' : e.status === 'POSTED' ? 'ok' : statusTone(e.status)}>
              {e.onHold ? 'On hold' : words(e.status)}
            </Chip>
            {e.onHold && e.availableAt && (
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>until {when(e.availableAt)}</div>
            )}
          </>
        );
      },
    },
    ...(canManage && hasHold
      ? [
          {
            key: 'act',
            label: 'Actions',
            filterable: false,
            sortable: false,
            render: (r: Record<string, unknown>) =>
              as(r).onHold ? (
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={busy}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    void releaseOne(as(r).id);
                  }}
                >
                  Release
                </button>
              ) : null,
          },
        ]
      : []),
  ];

  return (
    <div>
      <p style={{ margin: '0 0 8px', fontSize: 13 }}>
        <Link href="/wallet" className="muted">← All driver wallets</Link>
      </p>
      <div className="table-toolbar" style={{ flexWrap: 'wrap' }}>
        <div>
          <h1 className="page-title">{driver.fullName || driver.email || driver.id}</h1>
          <div className="row">
            <Chip tone={statusTone(driver.approvalStatus)}>{words(driver.approvalStatus)}</Chip>
            {driver.isActivated && <Chip tone="ok">Activated</Chip>}
            <span className="muted" style={{ fontSize: 13 }}>
              {[driver.phoneE164, driver.email].filter(Boolean).join(' · ')}
            </span>
          </div>
        </div>
        <Link className="btn ghost sm" href={`/users/${driver.userId}?tab=wallet`}>Open profile</Link>
      </div>

      {err && <p className="err">{err}</p>}

      <div className="kpis" style={{ marginTop: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        {(
          [
            ['Balance', data.balance, 'Available + on hold'],
            ['Available', data.available, 'Can be withdrawn now'],
            ['On hold', data.pending, data.nextAvailableAt ? `Next release ${when(data.nextAvailableAt)}` : 'Nothing waiting'],
            ['Being paid out', data.processingPayouts, 'Withdrawals in progress'],
            ['Paid out', data.lifetimePaidOut, 'All time'],
            ['Earned', data.lifetimeEarned, 'All time'],
          ] as const
        ).map(([label, value, note]) => (
          <div className="kpi" key={label}>
            <div className="label">{label}</div>
            <div className="value">{amount(value)}</div>
            <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{note}</div>
          </div>
        ))}
      </div>

      {canManage && hasHold && (
        <div className="panel" style={{ marginBottom: 14 }}>
          <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>Release money on hold</h2>
          <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
            Write a reason, then release everything here or one entry in the list below.
          </p>
          <div className="row">
            <input
              className="field"
              style={{ flex: 1, minWidth: 200, margin: 0 }}
              placeholder="Reason (required)"
              aria-label="Reason for release"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <button type="button" className="btn" disabled={busy} onClick={() => void releaseAllPending()}>
              Release all ({amount(data.pending)})
            </button>
          </div>
        </div>
      )}

      {canManage && (
        <div className="panel" style={{ marginBottom: 20 }}>
          <h2 style={{ fontSize: 16, margin: '0 0 4px' }}>Correct the balance</h2>
          <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
            Adds or takes money by hand. It appears in the history below.
          </p>
          <div className="row">
            <select
              className="field"
              style={{ width: 150, margin: 0 }}
              aria-label="Add or take money"
              value={adjDir}
              onChange={(e) => setAdjDir(e.target.value as 'CREDIT' | 'DEBIT')}
            >
              <option value="CREDIT">Add money</option>
              <option value="DEBIT">Take money</option>
            </select>
            <input
              className="field"
              style={{ width: 140, margin: 0 }}
              inputMode="decimal"
              placeholder={`Amount (${currency})`}
              aria-label="Amount"
              value={adjAmount}
              onChange={(e) => setAdjAmount(e.target.value)}
            />
            <input
              className="field"
              style={{ flex: 1, minWidth: 200, margin: 0 }}
              placeholder="Reason (required)"
              aria-label="Reason for the correction"
              value={adjReason}
              onChange={(e) => setAdjReason(e.target.value)}
            />
            <button type="button" className="btn" disabled={busy} onClick={() => void adjust()}>
              Apply
            </button>
          </div>
        </div>
      )}

      <h2 style={{ fontSize: 16, margin: '0 0 8px' }}>Wallet history</h2>
      <DataGrid
        rows={data.entries as unknown as Record<string, unknown>[]}
        columns={columns}
        loading={loading}
        persistKey="wallet-driver"
        selectable={false}
        onRefresh={load}
        getRowId={(r) => as(r).id}
        onRowClick={(r) => {
          if (as(r).rideId) router.push(`/rides/${as(r).rideId}`);
        }}
      />
      {data.nextCursor && (
        <button
          type="button"
          className="btn ghost sm"
          style={{ marginTop: 12 }}
          disabled={busy}
          onClick={() => void loadOlder()}
        >
          Load older entries
        </button>
      )}
    </div>
  );
}
