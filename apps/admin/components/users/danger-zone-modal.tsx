'use client';

import { useEffect, useState } from 'react';
import { api, hasPermission } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { Modal } from '../ui';
import { useToast } from '../toast';

type Mode = 'archive' | 'unarchive';

type LifecycleImpact = {
  user: {
    id: string;
    role: string;
    email?: string | null;
    displayName: string;
    isSuspended: boolean;
    archivedAt?: string | null;
    anonymizedAt?: string | null;
  };
  counts: {
    passengerRides: number;
    driverAssignedRides: number;
    activeTrips: number;
    payments: number;
    refunds: number;
    openCases: number;
  };
  warnings: string[];
  hasMarketplaceHistory: boolean;
  hasActiveTrip: boolean;
};

export function DangerZoneModal({
  userId,
  displayName,
  archived,
  anonymized,
  initialMode,
  onClose,
  onDone,
}: {
  userId: string;
  displayName: string;
  archived?: boolean;
  anonymized?: boolean;
  initialMode?: Mode;
  onClose: () => void;
  onDone: (result: { status: string; redirected?: boolean }) => void;
}) {
  const { me } = useAuth();
  const toast = useToast();
  const [mode, setMode] = useState<Mode>(
    initialMode ?? (archived ? 'unarchive' : 'archive'),
  );
  const [impact, setImpact] = useState<LifecycleImpact | null>(null);
  const [reason, setReason] = useState('');
  const [confirmName, setConfirmName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const canArchive = hasPermission(me?.permissions, 'users.archive');

  useEffect(() => {
    api<LifecycleImpact>(`/admin/users/${userId}/lifecycle`)
      .then(setImpact)
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, [userId]);

  const name = impact?.user.displayName || displayName;
  const expected = `DELETE ${name}`.toUpperCase();
  const title = mode === 'archive' ? 'Delete account' : 'Restore account';

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      await api(`/admin/users/${userId}/archive`, {
        method: 'POST',
        body: JSON.stringify({ reason, unarchive: mode === 'unarchive' }),
      });
      toast.push(
        mode === 'unarchive'
          ? 'Account restored. It stays suspended until you reactivate it.'
          : 'Account marked as deleted',
      );
      onDone({ status: mode === 'unarchive' ? 'ACTIVE' : 'ARCHIVED' });
      onClose();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setErr(msg);
      toast.push(msg, 'bad');
    } finally {
      setBusy(false);
    }
  }

  const needsTyped = mode === 'archive';
  const typedOk = !needsTyped || confirmName.trim().toUpperCase() === expected;
  const reasonOk = reason.trim().length >= 4;

  return (
    <Modal title={title} onClose={onClose} wide>
      <div className="danger-zone">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          {canArchive && !anonymized && (
            <button type="button" className="btn ghost sm on">
              {archived ? 'Restore account' : 'Delete account'}
            </button>
          )}
        </div>

        <p>
          <strong>{name}</strong>
          <span className="muted">
            {' '}
            · {impact?.user.role ?? '—'} · {impact?.user.email || 'no email'}
          </span>
        </p>

        {impact && (
          <div className="danger-impact">
            <div className="label-xs muted">Impact</div>
            <ul>
              <li>Passenger rides: {impact.counts.passengerRides}</li>
              <li>Driver assigned rides: {impact.counts.driverAssignedRides}</li>
              <li>Active trips: {impact.counts.activeTrips}</li>
              <li>Payments: {impact.counts.payments}</li>
              <li>Refunds requested: {impact.counts.refunds}</li>
              <li>Support cases: {impact.counts.openCases}</li>
            </ul>
            {impact.warnings.map((w) => (
              <p key={w} className="err" style={{ margin: '6px 0' }}>
                {w}
              </p>
            ))}
            {mode === 'archive' && (
              <p className="muted">
                The user loses access immediately and is marked “Account deleted”. All their data,
                rides, payments and history are kept.
              </p>
            )}
          </div>
        )}

        <label>
          <span className="label-xs muted">Reason *</span>
          <textarea
            className="field"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Why is this action required?"
          />
        </label>

        {needsTyped && (
          <label>
            <span className="label-xs muted">
              Type <code>{expected}</code> to confirm
            </span>
            <input
              className="field"
              value={confirmName}
              onChange={(e) => setConfirmName(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        )}

        {err && <p className="err">{err}</p>}

        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
          <button type="button" className="btn ghost sm" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className={`btn sm ${mode === 'archive' ? 'danger' : ''}`}
            disabled={
              busy ||
              !canArchive ||
              !reasonOk ||
              !typedOk ||
              (mode === 'archive' && !!impact?.hasActiveTrip)
            }
            onClick={() => void submit()}
          >
            {busy ? 'Working…' : title}
          </button>
        </div>
      </div>
    </Modal>
  );
}
