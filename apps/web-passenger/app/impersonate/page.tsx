'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { api, saveImpersonationTokens } from '../../lib/api';
import { getAdminReturnUrl, saveAdminReturnUrl } from '../../lib/impersonation';
import type { Tokens } from '../../lib/types';

function Inner() {
  const sp = useSearchParams();
  const [err, setErr] = useState<string | null>(null);
  const consumedRef = useRef(false);

  useEffect(() => {
    if (consumedRef.current) return;
    consumedRef.current = true;

    const t = sp.get('t');
    if (!t) {
      setErr('Missing impersonation token');
      return;
    }
    const as = sp.get('as');
    api<Tokens>('/auth/impersonation/consume', {
      method: 'POST',
      body: JSON.stringify({
        token: t,
        asRole: as === 'driver' ? 'DRIVER' : 'PASSENGER',
      }),
    })
      .then((tokens) => {
        saveImpersonationTokens(tokens);
        saveAdminReturnUrl(tokens.adminUrl);
        window.location.replace('/rides');
      })
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, [sp]);

  return (
    <main style={{ padding: 48, maxWidth: 560, margin: '0 auto' }}>
      <h1>Opening CAN-RIDE as passenger…</h1>
      {err ? (
        <div
          style={{
            marginTop: 16,
            padding: 16,
            borderRadius: 12,
            border: '1px solid #fecaca',
            background: '#fef2f2',
            color: '#991b1b',
          }}
        >
          <p style={{ margin: '0 0 12px', fontWeight: 600 }}>{err}</p>
          <a
            href={getAdminReturnUrl()}
            style={{
              display: 'inline-block',
              padding: '8px 14px',
              borderRadius: 8,
              background: '#111',
              color: '#fff',
              textDecoration: 'none',
              fontWeight: 600,
              fontSize: 14,
            }}
          >
            Return to Admin
          </a>
        </div>
      ) : (
        <p>Validating secure takeover link…</p>
      )}
    </main>
  );
}

export default function Page() {
  return (
    <Suspense>
      <Inner />
    </Suspense>
  );
}
