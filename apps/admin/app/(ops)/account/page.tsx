'use client';

import { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';

export default function AccountPage() {
  const { me, refreshMe } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [setup, setSetup] = useState<{ otpauthUrl: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await work();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const changePassword = () =>
    run(async () => {
      await api('/auth/admin/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      setCurrent('');
      setNext('');
      setAgain('');
      setMsg('Password changed');
      await refreshMe();
    });

  const beginTwoFactor = () =>
    run(async () => {
      setSetup(await api('/auth/admin/2fa/setup', { method: 'POST' }));
    });

  const enableTwoFactor = () =>
    run(async () => {
      await api('/auth/admin/2fa/enable', { method: 'POST', body: JSON.stringify({ code: code.replace(/\s/g, '') }) });
      setSetup(null);
      setCode('');
      setMsg('2FA is on');
      await refreshMe();
    });

  const twoFactorRequired = Boolean(me?.twoFactorRequired);
  const twoFactorOn = Boolean(me?.twoFactorEnabled);

  return (
    <div style={{ maxWidth: 560 }}>
      <h1 className="page-title">My account</h1>
      <p className="page-sub">
        {me?.adminName ? `${me.adminName} · ` : ''}
        {me?.email} · {me?.adminRole?.name}
      </p>
      {(me?.mustChangePassword || twoFactorRequired) && (
        <p className="err">
          Finish setting up your account to use the portal:
          {me?.mustChangePassword ? ' change your temporary password' : ''}
          {me?.mustChangePassword && twoFactorRequired ? ' and' : ''}
          {twoFactorRequired ? ' turn on 2FA' : ''}.
        </p>
      )}
      {err && <p className="err">{err}</p>}
      {msg && <p className="muted">{msg}</p>}

      <div className="panel" style={{ padding: 16, marginBottom: 16 }}>
        <h3>Change password</h3>
        <label>
          <span className="label-xs muted">Current password</span>
          <input className="field" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <label>
          <span className="label-xs muted">New password (at least 10 characters)</span>
          <input className="field" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        <label>
          <span className="label-xs muted">New password again</span>
          <input className="field" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
        </label>
        <button
          type="button"
          className="btn sm"
          disabled={busy || !current || next.length < 10 || next !== again}
          onClick={() => void changePassword()}
        >
          Change password
        </button>
      </div>

      <div className="panel" style={{ padding: 16 }}>
        <h3>Two-factor authentication (2FA)</h3>
        {twoFactorOn && !setup && (
          <p className="muted">2FA is on for your account. If you lose your phone, another Super Admin can reset 2FA under Team.</p>
        )}
        {!twoFactorOn && !setup && (
          <button type="button" className="btn sm" disabled={busy} onClick={() => void beginTwoFactor()}>
            Set up 2FA
          </button>
        )}
        {setup && (
          <>
            <p className="muted">
              Scan this with Google Authenticator, Microsoft Authenticator or similar, then type the
              6-digit code it shows below. Can’t scan? Choose “Enter a setup key” in the app and use the
              key under the picture.
            </p>
            <div style={{ background: '#fff', padding: 12, width: 'fit-content', marginBottom: 12 }}>
              <QRCodeSVG value={setup.otpauthUrl} size={180} title="2FA setup QR code" />
            </div>
            <input className="field mono" readOnly value={setup.secret} aria-label="Setup key" />
            <p>
              <a href={setup.otpauthUrl}>Open in an authenticator app on this device</a>
            </p>
            <input
              className="field"
              inputMode="numeric"
              placeholder="6-digit code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
            <button type="button" className="btn sm" disabled={busy || code.replace(/\s/g, '').length !== 6} onClick={() => void enableTwoFactor()}>
              Turn on 2FA
            </button>
          </>
        )}
      </div>
    </div>
  );
}
