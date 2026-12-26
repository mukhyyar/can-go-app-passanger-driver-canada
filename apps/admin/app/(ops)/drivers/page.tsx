'use client';
import { useState } from 'react';
import {
  ListPage,
  StatusCell,
  runBulkSuspend,
  runBulkWatchlist,
  type DataGridBulkHelpers,
} from '../../../components/list-page';
import { driverAccountColumn } from '../../../components/driver-account-column';
import { useToast } from '../../../components/toast';
import { CreateUserModal } from '../../../components/users/create-user-modal';
import { SuspendUserModal } from '../../../components/users/suspend-modal';
import { api, hasPermission } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import type { UserListRow } from '../../../lib/users';

type SuspendState = {
  users: UserListRow[];
  suspending: boolean;
  helpers: DataGridBulkHelpers;
} | null;

export default function Page() {
  const { me } = useAuth();
  const toast = useToast();
  const [createOpen, setCreateOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [suspendState, setSuspendState] = useState<SuspendState>(null);

  const canKyc =
    hasPermission(me?.permissions, 'kyc.review') ||
    hasPermission(me?.permissions, 'kyc.approve');
  const canRisk = hasPermission(me?.permissions, 'risk.act');
  const canSuspend = hasPermission(me?.permissions, 'users.suspend');

  function toUserRows(rows: Record<string, unknown>[]): UserListRow[] {
    return rows.map((r) => {
      const u = (r.user ?? {}) as { id?: string; email?: string; isSuspended?: boolean };
      return {
        id: String(u.id ?? ''),
        email: u.email ?? null,
        role: 'DRIVER',
        isSuspended: Boolean(u.isSuspended),
        createdAt: '',
        displayName: String(r.fullName || u.email || u.id || 'Driver'),
        accountStatus: u.isSuspended ? 'SUSPENDED' : 'ACTIVE',
        watchlisted: false,
        riskBand: 'LOW',
        riskOpen: 0,
      };
    });
  }

  async function bulkAssignKyc(
    rows: Record<string, unknown>[],
    helpers: DataGridBulkHelpers,
  ) {
    const driverIds = rows.map((r) => String(r.id ?? '')).filter(Boolean);
    if (!driverIds.length) return;
    setBulkBusy(true);
    try {
      await api('/admin/drivers/kyc/assign', {
        method: 'POST',
        body: JSON.stringify({ driverIds }),
      });
      toast.push(`Assigned ${driverIds.length} driver KYC(s) to you`);
      helpers.clearSelection();
      helpers.refresh();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkWatchlist(
    rows: Record<string, unknown>[],
    helpers: DataGridBulkHelpers,
  ) {
    const userIds = rows
      .map((r) => String((r.user as { id?: string } | undefined)?.id ?? ''))
      .filter(Boolean);
    if (!userIds.length) return;
    setBulkBusy(true);
    const { ok, failed } = await runBulkWatchlist(userIds, 'Bulk watchlisted from Drivers');
    setBulkBusy(false);
    toast.push(
      failed ? `Watchlist: ${ok} added, ${failed} failed` : `Watchlisted ${ok} driver(s)`,
      failed ? 'bad' : 'ok',
    );
    helpers.clearSelection();
    helpers.refresh();
  }

  async function confirmBulkSuspend(payload: { reason: string; notify: boolean }) {
    if (!suspendState) return;
    setBulkBusy(true);
    try {
      await runBulkSuspend(
        suspendState.users.map((u) => u.id),
        suspendState.suspending,
        payload,
      );
      toast.push(
        `${suspendState.suspending ? 'Suspended' : 'Reactivated'} ${suspendState.users.length} driver account(s)`,
      );
      suspendState.helpers.clearSelection();
      suspendState.helpers.refresh();
      setSuspendState(null);
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
    } finally {
      setBulkBusy(false);
    }
  }

  return (
    <>
      <ListPage
        key={refreshKey}
        title="Driver Operations"
        subtitle="Presence, KYC, trips, last ping"
        path="/admin/drivers"
        hrefFor={(r) => `/users/${(r.user as { id: string }).id}`}
        toolbar={
          <button
            type="button"
            className="btn sm"
            style={{ fontWeight: 600 }}
            onClick={() => setCreateOpen(true)}
          >
            + Create Driver
          </button>
        }
        bulkActions={(selectedRows, helpers) => (
          <>
            {canKyc && (
              <button
                type="button"
                className="btn sm"
                disabled={bulkBusy}
                onClick={() => void bulkAssignKyc(selectedRows, helpers)}
              >
                Assign KYC to me
              </button>
            )}
            {canRisk && (
              <button
                type="button"
                className="btn ghost sm"
                disabled={bulkBusy}
                onClick={() => void handleBulkWatchlist(selectedRows, helpers)}
              >
                Watchlist
              </button>
            )}
            {canSuspend && (
              <>
                <button
                  type="button"
                  className="btn danger sm"
                  disabled={bulkBusy}
                  onClick={() =>
                    setSuspendState({
                      users: toUserRows(selectedRows),
                      suspending: true,
                      helpers,
                    })
                  }
                >
                  Suspend
                </button>
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={bulkBusy}
                  onClick={() =>
                    setSuspendState({
                      users: toUserRows(selectedRows),
                      suspending: false,
                      helpers,
                    })
                  }
                >
                  Reactivate
                </button>
              </>
            )}
          </>
        )}
        columns={[
          { key: 'fullName', label: 'Name', type: 'text' },
          {
            key: 'contact',
            label: 'Contact',
            type: 'text',
            getValue: (r) => {
              const u = (r.user ?? {}) as { phoneE164?: string | null; email?: string | null };
              return u.phoneE164 || u.email;
            },
          },
          driverAccountColumn,
          { key: 'presence', label: 'Presence', type: 'enum', render: (r) => <StatusCell value={r.presence} /> },
          { key: 'approvalStatus', label: 'KYC', type: 'enum', render: (r) => <StatusCell value={r.approvalStatus} /> },
          { key: 'stats.completed', label: 'Completed', type: 'number', render: (r) => String((r.stats as { completed?: number })?.completed ?? 0) },
          { key: 'stats.cancelled', label: 'Cancelled', type: 'number', render: (r) => String((r.stats as { cancelled?: number })?.cancelled ?? 0) },
          { key: 'stats.active', label: 'On trip', type: 'number', render: (r) => String((r.stats as { active?: number })?.active ?? 0) },
          {
            key: 'locationCurrent',
            label: 'Last loc',
            type: 'date',
            getValue: (r) => (r.locationCurrent as { recordedAt?: string } | null)?.recordedAt,
            render: (r) => {
              const loc = r.locationCurrent as { recordedAt?: string } | null;
              return loc?.recordedAt ? new Date(loc.recordedAt).toLocaleString() : '—';
            },
          },
        ]}
      />
      {createOpen && (
        <CreateUserModal
          initialRole="DRIVER"
          onClose={() => setCreateOpen(false)}
          onCreated={() => setRefreshKey((k) => k + 1)}
        />
      )}
      {suspendState && (
        <SuspendUserModal
          users={suspendState.users}
          suspending={suspendState.suspending}
          busy={bulkBusy}
          onClose={() => setSuspendState(null)}
          onConfirm={confirmBulkSuspend}
        />
      )}
    </>
  );
}
