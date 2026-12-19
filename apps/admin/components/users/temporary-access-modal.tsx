'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Modal } from '../ui';
import { useToast } from '../toast';

type AppRole = 'PASSENGER' | 'DRIVER';

type Created = {
  loginEmail: string;
  password: string;
  appRole: AppRole;
  readOnly: boolean;
  expiresAt: string;
  userNotified: boolean;
};

type Grant = {
  id: string;
  loginEmail: string;
  appRole: AppRole;
  readOnly: boolean;
  reason: string;
  expiresAt: string;
  lastUsedAt: string | null;
  status: 'ACTIVE' | 'REVOKED' | 'EXPIRED';
};

const DURATIONS = [
  { label: '15 minutes', value: 15 },
  { label: '30 minutes', value: 30 },
  { label: '1 hour', value: 60 },
  { label: '4 hours', value: 240 },
  { label: '24 hours', value: 1440 },
];

const appName = (role: AppRole) => (role === 'DRIVER' ? 'Driver app' : 'Passenger app');

export function TemporaryAccessModal({
  userId,
  name,
  hasPassenger,
  hasDriver,
  defaultRole,
  onClose,
}: {
  userId: string;
  name: string;
  hasPassenger: boolean;
  hasDriver: boolean;
  defaultRole: AppRole;
  onClose: () => void;
}) {
  const toast = useToast();
  const [appRole, setAppRole] = useState<AppRole>(defaultRole);
  const [minutes, setMinutes] = useState(30);
  const [readOnly, setReadOnly] = useState(true);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [grants, setGrants] = useState<Grant[]>([]);

  const load = useCallback(async () => {
    try {
      setGrants(await api<Grant[]>(`/admin/users/${userId}/temporary-access`));
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
    }
    // toast is stable enough for a one-shot load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function generate() {
    setBusy(true);
    try {
      setCreated(
        await api<Created>(`/admin/users/${userId}/temporary-access`, {
          method: 'POST',
          body: JSON.stringify({
            appRole,
            readOnly,
            expiresInMinutes: minutes,
            reason: reason.trim(),
          }),
        }),
      );
      await load();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    try {
      await api(`/admin/users/temporary-access/${id}/revoke`, { method: 'POST' });
      toast.push('Temporary access revoked');
      await load();
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
    } finally {
      setBusy(false);
    }
  }

  async function copy(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.push(`${label} copied`);
    } catch {
      toast.push(`Could not copy ${label.toLowerCase()}`, 'bad');
    }
  }

  const active = grants.filter((g) => g.status === 'ACTIVE');

  return (
    <Modal title="Temporary access" onClose={onClose}>
      <p className="muted">
        Sign in to the app as <strong>{name}</strong>. Their own password does not change.
      </p>

      {created ? (
        <>
          <p className="muted">
            Type these into the {appName(created.appRole)} sign-in screen. The password is shown only
            once.
          </p>
          {(
            [
              ['Email', created.loginEmail],
              ['Password', created.password],
            ] as const
          ).map(([label, value]) => (
            <label key={label}>
              <span className="label-xs muted">{label}</span>
              <div className="row" style={{ gap: 8 }}>
                <input className="field mono" readOnly value={value} style={{ marginBottom: 0, flex: 1 }} />
                <button type="button" className="btn sm" onClick={() => void copy(label, value)}>
                  Copy
                </button>
              </div>
            </label>
          ))}
          <p className="muted" style={{ marginTop: 8 }}>
            {created.readOnly ? 'View only' : 'Full access'} · expires{' '}
            {new Date(created.expiresAt).toLocaleString()} ·{' '}
            {created.userNotified ? 'notice emailed to the user' : 'user not notified by email'}
          </p>
        </>
      ) : (
        <>
          {hasPassenger && hasDriver && (
            <label>
              <span className="label-xs muted">App</span>
              <select className="field" value={appRole} onChange={(e) => setAppRole(e.target.value as AppRole)}>
                <option value="PASSENGER">Passenger app</option>
                <option value="DRIVER">Driver app</option>
              </select>
            </label>
          )}
          <label>
            <span className="label-xs muted">Access</span>
            <select
              className="field"
              value={readOnly ? 'view' : 'full'}
              onChange={(e) => setReadOnly(e.target.value === 'view')}
            >
              <option value="view">View only (recommended)</option>
              <option value="full">Full access</option>
            </select>
          </label>
          {!readOnly && (
            <p className="muted">
              You will be able to book, bid and cancel as this user, with real effects.
            </p>
          )}
          <label>
            <span className="label-xs muted">Expires in</span>
            <select className="field" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
              {DURATIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="label-xs muted">Reason * (at least 8 characters)</span>
            <input
              className="field"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Support ticket #1234"
            />
          </label>
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
            <button
              type="button"
              className="btn sm"
              disabled={busy || reason.trim().length < 8}
              onClick={() => void generate()}
            >
              {busy ? 'Generating…' : 'Generate'}
            </button>
          </div>
        </>
      )}

      {active.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <span className="label-xs muted">Active now</span>
          {active.map((g) => (
            <div key={g.id} className="row" style={{ justifyContent: 'space-between', gap: 8, marginTop: 8 }}>
              <span>
                <span className="mono" style={{ fontSize: 12 }}>
                  {g.loginEmail}
                </span>
                <br />
                <span className="muted" style={{ fontSize: 12 }}>
                  {appName(g.appRole)} · {g.readOnly ? 'view only' : 'full access'} · until{' '}
                  {new Date(g.expiresAt).toLocaleTimeString()} · {g.lastUsedAt ? 'used' : 'not used'}
                </span>
              </span>
              <button type="button" className="btn danger sm" disabled={busy} onClick={() => void revoke(g.id)}>
                Revoke
              </button>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
