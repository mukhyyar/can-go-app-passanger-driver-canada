'use client';
import { useState } from 'react';
import {
  ListPage,
  type DataGridBulkHelpers,
} from '../../../components/list-page';
import { useToast } from '../../../components/toast';
import { api, hasPermission } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { humanize } from '../../../lib/format';

export default function Page() {
  const { me } = useAuth();
  const toast = useToast();
  const [refreshKey, setRefreshKey] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const canApprove = hasPermission(me?.permissions, 'kyc.approve');

  async function approveVehicle(id: string) {
    setBusyId(id);
    try {
      await api(`/admin/vehicles/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          approvalStatus: 'APPROVED',
          inspectionStatus: 'APPROVED',
        }),
      });
      toast.push('Vehicle approved');
      setRefreshKey((k) => k + 1);
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
    } finally {
      setBusyId(null);
    }
  }

  async function bulkPatchVehicles(
    rows: Record<string, unknown>[],
    patch: { approvalStatus?: string; inspectionStatus?: string; isActive?: boolean },
    label: string,
    helpers: DataGridBulkHelpers,
  ) {
    const ids = rows.map((r) => String(r.id ?? '')).filter(Boolean);
    if (!ids.length) return;
    setBulkBusy(true);
    let ok = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        await api(`/admin/vehicles/${id}`, {
          method: 'PATCH',
          body: JSON.stringify(patch),
        });
        ok += 1;
      } catch {
        failed += 1;
      }
    }
    setBulkBusy(false);
    toast.push(
      failed ? `${label}: ${ok} updated, ${failed} failed` : `${label}: ${ok} vehicle(s) updated`,
      failed ? 'bad' : 'ok',
    );
    helpers.clearSelection();
    helpers.refresh();
  }

  return (
    <ListPage
      key={refreshKey}
      title="Vehicles"
      path="/admin/vehicles"
      bulkActions={(selectedRows, helpers) =>
        canApprove ? (
          <>
            <button
              type="button"
              className="btn sm"
              disabled={bulkBusy}
              onClick={() =>
                void bulkPatchVehicles(
                  selectedRows,
                  { approvalStatus: 'APPROVED', inspectionStatus: 'APPROVED' },
                  'Approved',
                  helpers,
                )
              }
            >
              Approve
            </button>
            <button
              type="button"
              className="btn danger sm"
              disabled={bulkBusy}
              onClick={() => {
                if (!window.confirm(`Reject ${selectedRows.length} selected vehicle(s)?`)) return;
                void bulkPatchVehicles(
                  selectedRows,
                  { approvalStatus: 'REJECTED', inspectionStatus: 'REJECTED' },
                  'Rejected',
                  helpers,
                );
              }}
            >
              Reject
            </button>
            <button
              type="button"
              className="btn ghost sm"
              disabled={bulkBusy}
              onClick={() =>
                void bulkPatchVehicles(selectedRows, { isActive: true }, 'Activated', helpers)
              }
            >
              Activate
            </button>
            <button
              type="button"
              className="btn ghost sm"
              disabled={bulkBusy}
              onClick={() =>
                void bulkPatchVehicles(selectedRows, { isActive: false }, 'Deactivated', helpers)
              }
            >
              Deactivate
            </button>
          </>
        ) : null
      }
      columns={[
        { key: 'plate', label: 'Plate' },
        { key: 'make', label: 'Make', render: (r) => String((r as { make?: string })?.make ?? '—') },
        { key: 'model', label: 'Model', render: (r) => String((r as { model?: string })?.model ?? (r as { name?: string })?.name ?? '—') },
        { key: 'year', label: 'Year', render: (r) => String((r as { year?: number })?.year ?? '—') },
        { key: 'vehicleClass', label: 'Category' },
        { key: 'passengerSeats', label: 'Seats', render: (r) => String((r as { passengerSeats?: number })?.passengerSeats ?? '—') },
        { key: 'luggagePlaces', label: 'Luggage', render: (r) => String((r as { luggagePlaces?: number })?.luggagePlaces ?? '—') },
        { key: 'inspectionStatus', label: 'Inspection', render: (r) => String((r as { inspectionStatus?: string })?.inspectionStatus ?? 'PENDING') },
        { key: 'approvalStatus', label: 'Approval', render: (r) => String((r as { approvalStatus?: string })?.approvalStatus ?? 'PENDING') },
        {
          key: 'documents',
          label: 'Documents',
          render: (r) => {
            const docs = (r as { documents?: Array<{ docType: string; status: string }> })?.documents ?? [];
            if (docs.length === 0) return 'None';
            return docs.map((d) => `${humanize(d.docType)}: ${humanize(d.status)}`).join(', ');
          },
        },
        { key: 'driver.fullName', label: 'Driver', render: (r) => String((r.driver as { fullName?: string })?.fullName ?? '—') },
        {
          key: 'actions',
          label: 'Action',
          render: (r) => {
            const id = String((r as { id?: string })?.id ?? '');
            const approval = String((r as { approvalStatus?: string })?.approvalStatus ?? 'PENDING').toUpperCase();
            const inspection = String((r as { inspectionStatus?: string })?.inspectionStatus ?? 'PENDING').toUpperCase();
            if (approval === 'APPROVED' && inspection === 'APPROVED') {
              return <span className="muted">Approved</span>;
            }
            return (
              <button
                className="btn sm"
                type="button"
                disabled={busyId === id}
                onClick={(e) => {
                  e.stopPropagation();
                  void approveVehicle(id);
                }}
              >
                {busyId === id ? 'Approving…' : 'Approve'}
              </button>
            );
          },
        },
      ]}
      hrefFor={(r) => `/users/${(r.driver as { userId?: string })?.userId ?? ''}`}
    />
  );
}
