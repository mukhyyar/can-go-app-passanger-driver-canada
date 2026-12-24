'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { Modal } from '../../../components/ui';
import { useToast } from '../../../components/toast';

type Member = {
  id: string;
  name: string | null;
  email: string | null;
  role: { id: string; name: string } | null;
  active: boolean;
  twoFactor: boolean;
  mustChangePassword: boolean;
  lastSeenAt: string | null;
};

type Role = { id: string; name: string; description?: string | null };

type Secret = { email: string | null; password: string };

function signInSteps(secret: Secret) {
  return [
    `Sign in at ${window.location.origin}/login`,
    `Email: ${secret.email}`,
    `Temporary password: ${secret.password}`,
    'Leave the authenticator code empty the first time.',
    'Then change your password and set up 2FA with an authenticator app. The portal opens after that.',
  ].join('\n');
}

export default function TeamPage() {
  const { me } = useAuth();
  const toast = useToast();
  const isSuper = me?.role === 'SUPER_ADMIN';
  const [members, setMembers] = useState<Member[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState('');
  const [secret, setSecret] = useState<Secret | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [m, r] = await Promise.all([
        api<Member[]>('/admin/team'),
        api<Role[]>('/admin/roles'),
      ]);
      setMembers(m);
      setRoles(r);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    if (isSuper) void load();
  }, [isSuper, load]);

  async function act<T>(work: () => Promise<T>, done?: string) {
    setBusy(true);
    try {
      const result = await work();
      if (done) toast.push(done);
      await load();
      return result;
    } catch (e) {
      toast.push(e instanceof Error ? e.message : String(e), 'bad');
    } finally {
      setBusy(false);
    }
  }

  const post = <T,>(path: string, body?: unknown) =>
    api<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined });

  async function add() {
    const res = await act(() => post<Secret>('/admin/team', { name, email, roleId }));
    if (!res) return;
    setAdding(false);
    setName('');
    setEmail('');
    setRoleId('');
    setSecret(res);
  }

  function confirmThen(question: string, work: () => void) {
    if (window.confirm(question)) work();
  }

  async function resetPassword(m: Member) {
    const res = await act(() => post<Secret>(`/admin/team/${m.id}/reset-password`));
    if (res) setSecret(res);
  }

  if (!isSuper) {
    return <p className="muted">Only a Super Admin can manage the team.</p>;
  }

  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h1 className="page-title">Team</h1>
          <p className="page-sub">People who can sign in to this portal.</p>
        </div>
        <button type="button" className="btn sm" onClick={() => setAdding(true)}>
          + Add team member
        </button>
      </div>
      {err && <p className="err">{err}</p>}
      <div className="panel table-wrap">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Role</th>
              <th>Status</th>
              <th>2FA</th>
              <th>Last seen</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const self = m.id === me?.id;
              return (
                <tr key={m.id}>
                  <td>
                    <strong>{m.name || '—'}</strong>
                    {self && <span className="muted"> (you)</span>}
                    <div className="muted">{m.email}</div>
                  </td>
                  <td>
                    <select
                      className="field"
                      style={{ margin: 0, width: 190 }}
                      aria-label={`Role for ${m.email}`}
                      disabled={self || busy}
                      value={m.role?.id ?? ''}
                      onChange={(e) => {
                        const next = roles.find((r) => r.id === e.target.value);
                        confirmThen(
                          `Change ${m.email} to ${next?.name}? They will be signed out.`,
                          () =>
                            void act(
                              () =>
                                api(`/admin/team/${m.id}/role`, {
                                  method: 'PATCH',
                                  body: JSON.stringify({ roleId: next?.id }),
                                }),
                              'Role changed',
                            ),
                        );
                      }}
                    >
                      {!m.role && <option value="">No role</option>}
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    {!m.active ? 'Deactivated' : m.mustChangePassword
                        ? m.lastSeenAt
                          ? 'Has to change temporary password'
                          : 'Not signed in yet'
                        : 'Active'}
                  </td>
                  <td>{m.twoFactor ? 'On' : 'Not set up'}</td>
                  <td>{m.lastSeenAt ? new Date(m.lastSeenAt).toLocaleString() : '—'}</td>
                  <td>
                    {!self && (
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn ghost sm"
                          disabled={busy}
                          onClick={() =>
                            confirmThen(`Reset the password for ${m.email}?`, () => void resetPassword(m))
                          }
                        >
                          Reset password
                        </button>
                        {m.twoFactor && (
                          <button
                            type="button"
                            className="btn ghost sm"
                            disabled={busy}
                            onClick={() =>
                              confirmThen(`Reset 2FA for ${m.email}?`, () =>
                                void act(() => post(`/admin/team/${m.id}/reset-2fa`), '2FA reset'),
                              )
                            }
                          >
                            Reset 2FA
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn ghost sm"
                          disabled={busy}
                          onClick={() => void act(() => post(`/admin/team/${m.id}/sign-out`), 'Signed out')}
                        >
                          Sign out
                        </button>
                        <button
                          type="button"
                          className={`btn sm ${m.active ? 'danger' : ''}`}
                          disabled={busy}
                          onClick={() =>
                            confirmThen(`${m.active ? 'Deactivate' : 'Reactivate'} ${m.email}?`, () =>
                              void act(
                                () => post(`/admin/team/${m.id}/${m.active ? 'deactivate' : 'reactivate'}`),
                                m.active ? 'Deactivated' : 'Reactivated',
                              ),
                            )
                          }
                        >
                          {m.active ? 'Deactivate' : 'Reactivate'}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {adding && (
        <Modal title="Add team member" onClose={() => setAdding(false)}>
          <label>
            <span className="label-xs muted">Name *</span>
            <input className="field" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            <span className="label-xs muted">Email * (not used by a passenger or driver account)</span>
            <input className="field" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            <span className="label-xs muted">Role *</span>
            <select className="field" value={roleId} onChange={(e) => setRoleId(e.target.value)}>
              <option value="">Choose a role</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <p className="muted">{roles.find((r) => r.id === roleId)?.description}</p>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn ghost sm" onClick={() => setAdding(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={busy || !name.trim() || !email.includes('@') || !roleId}
              onClick={() => void add()}
            >
              Add
            </button>
          </div>
        </Modal>
      )}

      {secret && (
        <Modal title="Sign-in details" onClose={() => setSecret(null)}>
          <p className="muted">
            Shown only once, and not emailed: send this to <strong>{secret.email}</strong> yourself.
            If you are testing it on this computer, sign out first or use a private window.
          </p>
          <textarea className="field mono" readOnly rows={8} value={signInSteps(secret)} aria-label="Sign-in details" />
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                void navigator.clipboard.writeText(signInSteps(secret));
                toast.push('Sign-in details copied');
              }}
            >
              Copy
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
