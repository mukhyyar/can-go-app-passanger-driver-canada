'use client';

import { useState } from 'react';
import { api, hasPermission } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Modal } from './ui';

export type ImpersonateRole = 'PASSENGER' | 'DRIVER';

export type ImpersonateModalProps = {
  userId: string;
  name?: string;
  hasPassenger?: boolean;
  hasDriver?: boolean;
  defaultRole?: ImpersonateRole;
  onClose: () => void;
  onIssued?: () => void;
};

type IssueResponse = {
  sessionId: string;
  expiresAt: string;
  readOnly: boolean;
  loginUrl: string;
  target: {
    id: string;
    role: string;
    effectiveRole?: ImpersonateRole;
    displayName: string;
  };
};

export function ImpersonateModal({
  userId,
  name,
  hasPassenger = false,
  hasDriver = false,
  defaultRole = 'PASSENGER',
  onClose,
  onIssued,
}: ImpersonateModalProps) {
  const { me } = useAuth();
  const isSuperAdmin = me?.role === 'SUPER_ADMIN';
  const showRolePicker = hasPassenger && hasDriver;

  const [asRole, setAsRole] = useState<ImpersonateRole>(defaultRole);
  const [ttlMinutes, setTtlMinutes] = useState<number>(15);
  const [reason, setReason] = useState('');
  const [readOnly, setReadOnly] = useState(true);
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [popupBlocked, setPopupBlocked] = useState(false);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function issue(openTab: boolean) {
    setBusy(true);
    setErr(null);
    setPopupBlocked(false);
    setCopied(false);

    // Open blank window synchronously during click to avoid browser popup blockers.
    const popup = openTab ? window.open('about:blank', '_blank') : null;
    if (openTab && !popup) {
      setPopupBlocked(true);
    }

    try {
      const payload: {
        reason: string;
        readOnly: boolean;
        ttlMinutes: number;
        asRole?: ImpersonateRole;
      } = {
        reason: reason.trim(),
        readOnly: isSuperAdmin ? readOnly : true,
        ttlMinutes,
      };
      if (showRolePicker || defaultRole) {
        payload.asRole = asRole;
      }

      const res = await api<IssueResponse>(`/admin/users/${userId}/impersonate`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setUrl(res.loginUrl);
      onIssued?.();

      if (openTab) {
        if (popup && !popup.closed) {
          popup.location.href = res.loginUrl;
        } else {
          setPopupBlocked(true);
        }
      } else {
        try {
          await navigator.clipboard.writeText(res.loginUrl);
          setCopied(true);
        } catch {
          /* URL is shown below for manual copy */
        }
      }
    } catch (e) {
      if (popup && !popup.closed) popup.close();
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Login as ${name || 'user'}`} onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>
        Issues a single-use, audited impersonation link without exposing passwords.
      </p>

      {showRolePicker && (
        <div style={{ marginBottom: 12 }}>
          <div className="label-xs muted" style={{ marginBottom: 6 }}>
            Take over as (Dual account)
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className={`btn sm ${asRole === 'PASSENGER' ? '' : 'ghost'}`}
              onClick={() => setAsRole('PASSENGER')}
            >
              Passenger (Web)
            </button>
            <button
              type="button"
              className={`btn sm ${asRole === 'DRIVER' ? '' : 'ghost'}`}
              onClick={() => setAsRole('DRIVER')}
            >
              Driver (Console)
            </button>
          </div>
        </div>
      )}

      <div style={{ marginBottom: 12 }}>
        <label>
          <span className="label-xs muted">Session duration</span>
          <select
            className="field"
            value={ttlMinutes}
            onChange={(e) => setTtlMinutes(Number(e.target.value))}
          >
            <option value={15}>15 minutes</option>
            <option value={30}>30 minutes</option>
            <option value={60}>60 minutes</option>
          </select>
        </label>
      </div>

      <label className="label-xs muted" htmlFor="imp-reason">
        Audit reason (required, min 8 characters)
      </label>
      <textarea
        id="imp-reason"
        className="field"
        rows={3}
        placeholder="e.g. Support ticket #4821 — inspect trip pricing & driver offers"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />

      <div style={{ marginTop: 10 }}>
        <label className="row muted" style={{ gap: 8 }}>
          <input
            type="checkbox"
            checked={isSuperAdmin ? readOnly : true}
            disabled={!isSuperAdmin}
            onChange={(e) => setReadOnly(e.target.checked)}
          />
          <span>Read-only impersonation (blocks account writes)</span>
        </label>
        {!isSuperAdmin ? (
          <p className="muted" style={{ fontSize: 12, margin: '4px 0 0 22px' }}>
            Full takeover (write-mode) is restricted to Super Admins.
          </p>
        ) : !readOnly ? (
          <div
            style={{
              marginTop: 8,
              padding: '8px 10px',
              borderRadius: 8,
              background: '#fff7ed',
              border: '1px solid #fed7aa',
              color: '#9a3412',
              fontSize: 12,
            }}
          >
            <strong>Full Takeover enabled:</strong> actions performed will modify this
            user&apos;s live account and are permanently logged in the audit trail.
          </div>
        ) : null}
      </div>

      {err && <p className="err" style={{ marginTop: 10 }}>{err}</p>}

      {url && (
        <div
          style={{
            marginTop: 12,
            padding: 10,
            borderRadius: 8,
            background: '#fafafa',
            border: '1px solid var(--line)',
          }}
        >
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
            <span className="label-xs muted">Single-use login URL</span>
            {copied && <span style={{ fontSize: 11, color: 'var(--green-dark)', fontWeight: 700 }}>Copied</span>}
          </div>
          <p className="mono" style={{ fontSize: 11, wordBreak: 'break-all', margin: 0 }}>
            {url}
          </p>
          {popupBlocked && (
            <div style={{ marginTop: 8 }}>
              <p className="muted" style={{ fontSize: 12, margin: '0 0 6px' }}>
                Browser blocked automatic popup — open manually:
              </p>
              <a
                className="btn sm"
                href={url}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open session tab
              </a>
            </div>
          )}
        </div>
      )}

      <div className="row" style={{ marginTop: 14, gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn sm"
          disabled={busy || reason.trim().length < 8}
          onClick={() => void issue(true)}
        >
          {busy ? 'Opening…' : 'Open as user'}
        </button>
        <button
          type="button"
          className="btn ghost sm"
          disabled={busy || reason.trim().length < 8}
          onClick={() => void issue(false)}
        >
          Copy login URL
        </button>
        {url && (
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => {
              void navigator.clipboard.writeText(url);
              setCopied(true);
            }}
          >
            Copy again
          </button>
        )}
      </div>
    </Modal>
  );
}

export function ImpersonateButton({
  userId,
  name,
  hasPassenger,
  hasDriver,
  defaultRole,
  variant = 'button',
  onIssued,
}: {
  userId: string;
  name?: string;
  hasPassenger?: boolean;
  hasDriver?: boolean;
  defaultRole?: ImpersonateRole;
  variant?: 'button' | 'ghost' | 'menu';
  onIssued?: () => void;
}) {
  const { me } = useAuth();
  const [open, setOpen] = useState(false);

  if (!hasPermission(me?.permissions, 'users.impersonate')) return null;

  return (
    <>
      {variant === 'menu' ? (
        <button type="button" className="menu-item" onClick={() => setOpen(true)}>
          Login as user
        </button>
      ) : (
        <button type="button" className={`btn sm ${variant === 'ghost' ? 'ghost' : ''}`} onClick={() => setOpen(true)}>
          {variant === 'ghost' ? 'Login as' : `Login as ${name ? name.split(' ')[0] : 'user'}`}
        </button>
      )}
      {open && (
        <ImpersonateModal
          userId={userId}
          name={name}
          hasPassenger={hasPassenger}
          hasDriver={hasDriver}
          defaultRole={defaultRole}
          onClose={() => setOpen(false)}
          onIssued={onIssued}
        />
      )}
    </>
  );
}
