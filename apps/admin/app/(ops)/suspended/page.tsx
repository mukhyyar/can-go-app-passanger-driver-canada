'use client';
import { useState } from 'react';
import {
  ListPage,
  StatusCell,
  runBulkSuspend,
  type DataGridBulkHelpers,
} from '../../../components/list-page';
import { useToast } from '../../../components/toast';
import { SuspendUserModal } from '../../../components/users/suspend-modal';
import { hasPermission } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import type { UserListRow } from '../../../lib/users';

type ReactivateState = {
  users: UserListRow[];
  helpers: DataGridBulkHelpers;
} | null;

export default function Page() {
  const { me } = useAuth();
  const toast = useToast();
  const [bulkBusy, setBulkBusy] = useState(false);
  const [reactivateState, setReactivateState] = useState<ReactivateState>(null);
  const canSuspend = hasPermission(me?.permissions, 'users.suspend');

  async function confirmReactivate(payload: { reason: string; category: string }) {
    if (!reactivateState) return;
    setBulkBusy(true);
    try {
      await runBulkSuspend(
        reactivateState.users.map((u) => u.id),
        false,
        `${payload.category}: ${payload.reason}`,
      );
      toast.push(`Reactivated ${reactivateState.users.length} account(s)`);
      reactivateState.helpers.clearSelection();
      reactivateState.helpers.refresh();
      setReactivateState(null);
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
    } finally {
      setBulkBusy(false);
    }
  }

  return (
    <>
      <ListPage
        title="Suspended accounts"
        path="/admin/users?suspended=true"
        hrefFor={(r) => `/users/${r.id}`}
        bulkActions={(selectedRows, helpers) =>
          canSuspend ? (
            <button
              type="button"
              className="btn sm"
              disabled={bulkBusy}
              onClick={() =>
                setReactivateState({
                  users: selectedRows.map((r) => ({
                    id: String(r.id ?? ''),
                    email: (r.email as string | null) ?? null,
                    role: String(r.role ?? 'PASSENGER'),
                    isSuspended: true,
                    createdAt: String(r.createdAt ?? ''),
                    displayName: String(r.displayName || r.email || r.id || 'User'),
                    accountStatus: 'SUSPENDED',
                    watchlisted: Boolean(r.watchlisted),
                    riskBand: String(r.riskBand ?? 'LOW'),
                    riskOpen: Number(r.riskOpen ?? 0),
                  })),
                  helpers,
                })
              }
            >
              Reactivate selected
            </button>
          ) : null
        }
        columns={[
          { key: 'email', label: 'Email' },
          { key: 'role', label: 'Role' },
          { key: 'isSuspended', label: 'Status', render: () => <StatusCell value="SUSPENDED" /> },
        ]}
      />
      {reactivateState && (
        <SuspendUserModal
          users={reactivateState.users}
          suspending={false}
          busy={bulkBusy}
          onClose={() => setReactivateState(null)}
          onConfirm={confirmReactivate}
        />
      )}
    </>
  );
}
