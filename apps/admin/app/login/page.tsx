'use client';

import { FormEvent, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '../../lib/auth';
import { BrandLogo } from '../../components/brand-logo';

export default function LoginPage() {
  const { login, token, ready } = useAuth();
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (ready && token) router.replace('/');
  }, [ready, token, router]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await login(email.trim(), password, totpCode.replace(/\s/g, '') || undefined);
      router.replace('/');
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-shell">
      <section className="login-card">
        <form onSubmit={onSubmit}>
          <BrandLogo variant="lockup" size={60} />
          <h1>Sign in</h1>
          <p className="muted" style={{ marginBottom: 18 }}>
            CAN-RIDE admin portal. For staff only.
          </p>
          {err && <p className="err">{err}</p>}
          <label className="muted" htmlFor="email">Email</label>
          <input id="email" className="field" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
          <label className="muted" htmlFor="password">Password</label>
          <input
            id="password"
            className="field"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
          <label className="muted" htmlFor="totp">Authenticator code (leave empty the first time)</label>
          <input
            id="totp"
            className="field"
            value={totpCode}
            onChange={(e) => setTotpCode(e.target.value)}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="6-digit code"
          />
          <button className="cta" disabled={busy}>
            {busy ? 'Signing in…' : 'Continue'}
          </button>
        </form>
      </section>
    </div>
  );
}
