'use client';
import { useState } from 'react';
import {
  ListPage,
  StatusCell,
  runBulkSuspend,
  runBulkWatchlist,
  type DataGridBulkHelpers,
} from '../../../components/list-page';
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

  const canVip = hasPermission(me?.permissions, 'users.vip');
  const canRisk = hasPermission(me?.permissions, 'risk.act');
  const canSuspend = hasPermission(me?.permissions, 'users.suspend');

  function toUserRows(rows: Record<string, unknown>[]): UserListRow[] {
    return rows.map((r) => {
      const u = (r.user ?? {}) as { id?: string; email?: string; isSuspended?: boolean };
      return {
        id: String(u.id ?? ''),
        email: u.email ?? null,
        role: 'PASSENGER',
        isSuspended: Boolean(u.isSuspended),
        createdAt: '',
        displayName: String(r.fullName || u.email || u.id || 'Passenger'),
        accountStatus: u.isSuspended ? 'SUSPENDED' : 'ACTIVE',
        watchlisted: false,
        riskBand: 'LOW',
        riskOpen: 0,
      };
    });
  }

  async function bulkSetVip(
    rows: Record<string, unknown>[],
    isVip: boolean,
    helpers: DataGridBulkHelpers,
  ) {
    const profileIds = rows.map((r) => String(r.id ?? '')).filter(Boolean);
    if (!profileIds.length) return;
    setBulkBusy(true);
    let ok = 0;
    let failed = 0;
    for (const id of profileIds) {
      try {
        await api(`/admin/passengers/${id}/vip`, {
          method: 'POST',
          body: JSON.stringify({ isVip }),
        });
        ok += 1;
      } catch {
        failed += 1;
      }
    }
    setBulkBusy(false);
    toast.push(
      failed
        ? `VIP update: ${ok} updated, ${failed} failed`
        : `${isVip ? 'Marked VIP' : 'Removed VIP'}: ${ok} passenger(s)`,
      failed ? 'bad' : 'ok',
    );
    helpers.clearSelection();
    helpers.refresh();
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
    const { ok, failed } = await runBulkWatchlist(userIds, 'Bulk watchlisted from Passengers');
    setBulkBusy(false);
    toast.push(
      failed ? `Watchlist: ${ok} added, ${failed} failed` : `Watchlisted ${ok} passenger(s)`,
      failed ? 'bad' : 'ok',
    );
    helpers.clearSelection();
    helpers.refresh();
  }

  async function confirmBulkSuspend(payload: { reason: string; category: string }) {
    if (!suspendState) return;
    setBulkBusy(true);
    try {
      await runBulkSuspend(
        suspendState.users.map((u) => u.id),
        suspendState.suspending,
        `${payload.category}: ${payload.reason}`,
      );
      toast.push(
        `${suspendState.suspending ? 'Suspended' : 'Reactivated'} ${suspendState.users.length} account(s)`,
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
        title="Passengers"
        path="/admin/passengers"
        hrefFor={(r) => `/users/${(r.user as { id: string }).id}`}
        toolbar={
          <button
            type="button"
            className="btn sm"
            style={{ fontWeight: 600 }}
            onClick={() => setCreateOpen(true)}
          >
            + Create Passenger
          </button>
        }
        bulkActions={(selectedRows, helpers) => (
          <>
            {canVip && (
              <>
                <button
                  type="button"
                  className="btn sm"
                  disabled={bulkBusy}
                  onClick={() => void bulkSetVip(selectedRows, true, helpers)}
                >
                  Make VIP
                </button>
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={bulkBusy}
                  onClick={() => void bulkSetVip(selectedRows, false, helpers)}
                >
                  Remove VIP
                </button>
              </>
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
          { key: 'user.email', label: 'Email', type: 'text', render: (r) => String((r.user as { email?: string })?.email ?? '—') },
          { key: 'isVip', label: 'VIP', type: 'boolean', render: (r) => <StatusCell value={r.isVip ? 'VIP' : '—'} /> },
          { key: '_count.rides', label: 'Rides', type: 'number', render: (r) => String((r._count as { rides?: number })?.rides ?? 0) },
        ]}
      />
      {createOpen && (
        <CreateUserModal
          initialRole="PASSENGER"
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
