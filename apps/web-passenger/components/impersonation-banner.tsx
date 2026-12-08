'use client';

import { useEffect, useState } from 'react';
import { useAuth } from './auth-provider';
import { api, readTokens } from '../lib/api';
import { clearAdminReturnUrl, getAdminReturnUrl } from '../lib/impersonation';

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function ImpersonationBanner() {
  const { me, token, logout } = useAuth();
  const [remainingMs, setRemainingMs] = useState<number | null>(null);
  const [ending, setEnding] = useState(false);

  const enabled = Boolean(me?.impersonation?.enabled);
  const expiresAtIso =
    me?.impersonation?.expiresAt ?? readTokens()?.impersonation?.expiresAt;

  useEffect(() => {
    if (!enabled || !expiresAtIso) {
      setRemainingMs(null);
      return;
    }
    const targetMs = new Date(expiresAtIso).getTime();
    if (Number.isNaN(targetMs)) return;

    const tick = () => {
      const left = targetMs - Date.now();
      setRemainingMs(left);
      if (left <= 0) {
        const dest = getAdminReturnUrl();
        logout();
        clearAdminReturnUrl();
        window.location.href = dest;
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [enabled, expiresAtIso, logout]);

  if (!enabled || !me?.impersonation) return null;
  const name = me.passenger?.fullName || me.driver?.fullName || me.email || 'user';
  const isReadOnly = me.impersonation.readOnly !== false;

  async function end() {
    setEnding(true);
    let dest = getAdminReturnUrl();
    try {
      if (token) {
        const res = await api<{ ok: boolean; adminUrl?: string }>('/auth/impersonation/end', {
          method: 'POST',
          token,
        });
        if (res?.adminUrl) dest = res.adminUrl;
      }
    } catch {
      /* still return */
    }
    logout();
    clearAdminReturnUrl();
    window.location.href = dest;
  }

  return (
    <div
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 60,
        background: isReadOnly ? '#3d3414' : '#7f1d1d',
        color: isReadOnly ? '#f5d565' : '#fee2e2',
        padding: '10px 16px',
        display: 'flex',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: 12,
        alignItems: 'center',
        fontSize: 13,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span>
          Viewing CAN-RIDE as <strong>{name}</strong>
          {me.email ? ` (${me.email})` : ''}
        </span>
        <span
          style={{
            fontSize: 11,
            fontWeight: 700,
            padding: '2px 8px',
            borderRadius: 999,
            background: isReadOnly ? 'rgba(245, 213, 101, 0.2)' : 'rgba(255, 255, 255, 0.2)',
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
          }}
        >
          {isReadOnly ? 'Read-Only' : 'Full Takeover'}
        </span>
        {remainingMs !== null && (
          <span
            style={{
              fontFamily: 'ui-monospace, monospace',
              fontSize: 12,
              opacity: 0.9,
            }}
          >
            Expires in {formatCountdown(remainingMs)}
          </span>
        )}
      </div>
      <button
        type="button"
        disabled={ending}
        onClick={() => void end()}
        style={{
          background: '#111',
          color: '#fff',
          border: 0,
          borderRadius: 8,
          padding: '6px 12px',
          cursor: 'pointer',
          fontWeight: 600,
        }}
      >
        {ending ? 'Ending…' : 'End & Return to Admin'}
      </button>
    </div>
  );
}
