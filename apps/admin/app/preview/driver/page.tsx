'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { API_BASE } from '@/lib/api';
import { Chip, money, statusTone, when } from '@/components/ui';

const DRIVER_IMP_STORAGE_KEY = 'cango_driver_impersonation';

type StoredDriverSession = {
  accessToken: string;
  readOnly: boolean;
  expiresAt?: string;
  adminUrl?: string;
};

type ConsumeResponse = {
  accessToken: string;
  adminUrl?: string;
  impersonation?: {
    enabled?: boolean;
    readOnly?: boolean;
    expiresAt?: string;
  };
};

type DriverTab = 'overview' | 'requests' | 'schedule' | 'vehicles' | 'documents';

class DriverApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function driverFetch<T = unknown>(
  token: string,
  path: string,
  opts: RequestInit = {},
): Promise<T> {
  const headers = new Headers(opts.headers);
  headers.set('Accept', 'application/json');
  if (opts.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(`${API_BASE}${path}`, { ...opts, headers });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  if (!res.ok) {
    const msg =
      (data && (data.message?.toString?.() || data.message)) ||
      `HTTP ${res.status}`;
    throw new DriverApiError(
      Array.isArray(msg) ? msg.join(', ') : String(msg),
      res.status,
    );
  }
  return data as T;
}

function readStoredSession(): StoredDriverSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(DRIVER_IMP_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDriverSession;
    if (!parsed?.accessToken) return null;
    if (
      parsed.expiresAt &&
      !Number.isNaN(new Date(parsed.expiresAt).getTime()) &&
      new Date(parsed.expiresAt).getTime() <= Date.now()
    ) {
      sessionStorage.removeItem(DRIVER_IMP_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function saveStoredSession(session: StoredDriverSession) {
  if (typeof window === 'undefined') return;
  sessionStorage.setItem(DRIVER_IMP_STORAGE_KEY, JSON.stringify(session));
}

function clearStoredSession() {
  if (typeof window === 'undefined') return;
  sessionStorage.removeItem(DRIVER_IMP_STORAGE_KEY);
}

function formatCountdown(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function DriverTakeoverInner() {
  const sp = useSearchParams();
  const consumeStartedRef = useRef(false);

  const [session, setSession] = useState<StoredDriverSession | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<DriverTab>('overview');
  const [remainingMs, setRemainingMs] = useState<number | null>(null);

  const [me, setMe] = useState<Record<string, unknown> | null>(null);
  const [accountStatus, setAccountStatus] = useState<Record<string, unknown> | null>(null);
  const [availability, setAvailability] = useState<{
    enabled?: boolean;
    isActivated?: boolean;
    approvalStatus?: string;
  } | null>(null);
  const [stripeStatus, setStripeStatus] = useState<Record<string, unknown> | null>(null);
  const [paymentDetails, setPaymentDetails] = useState<Record<string, unknown> | null>(null);
  const [docs, setDocs] = useState<Array<Record<string, unknown>>>([]);
  const [vehicles, setVehicles] = useState<Array<Record<string, unknown>>>([]);
  const [zones, setZones] = useState<Array<Record<string, unknown>>>([]);
  const [requests, setRequests] = useState<Array<Record<string, unknown>>>([]);
  const [schedule, setSchedule] = useState<Array<Record<string, unknown>>>([]);

  const [bidAmounts, setBidAmounts] = useState<Record<string, string>>({});
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [ending, setEnding] = useState(false);

  const adminReturnUrl =
    session?.adminUrl ||
    (typeof window !== 'undefined' ? `${window.location.origin}/` : '/');

  const loadDriverWorkspace = useCallback(async (imp: StoredDriverSession) => {
    const t = imp.accessToken;
    try {
      const profile = await driverFetch<Record<string, unknown>>(t, '/auth/me');
      setMe(profile);
      const impInfo = profile.impersonation as
        | { readOnly?: boolean; expiresAt?: string }
        | undefined;
      if (impInfo?.expiresAt || typeof impInfo?.readOnly === 'boolean') {
        const synced: StoredDriverSession = {
          ...imp,
          readOnly: impInfo.readOnly ?? imp.readOnly,
          expiresAt: impInfo.expiresAt ?? imp.expiresAt,
        };
        saveStoredSession(synced);
        setSession(synced);
      }

      const [acct, avail, stripe, payout, d, v, z, reqs, sched] =
        await Promise.allSettled([
          driverFetch<Record<string, unknown>>(t, '/driver/me/account-status'),
          driverFetch<{ enabled?: boolean; isActivated?: boolean; approvalStatus?: string }>(
            t,
            '/driver/me/availability',
          ),
          driverFetch<Record<string, unknown>>(t, '/driver/me/stripe/status'),
          driverFetch<Record<string, unknown>>(t, '/driver/me/payment-details'),
          driverFetch<Array<Record<string, unknown>>>(t, '/driver/documents'),
          driverFetch<Array<Record<string, unknown>>>(t, '/driver/vehicles'),
          driverFetch<Array<Record<string, unknown>>>(t, '/driver/operating-zones'),
          driverFetch<Array<Record<string, unknown>>>(t, '/driver/requests'),
          driverFetch<Array<Record<string, unknown>>>(t, '/driver/schedule'),
        ]);

      if (acct.status === 'fulfilled') setAccountStatus(acct.value);
      if (avail.status === 'fulfilled') setAvailability(avail.value);
      if (stripe.status === 'fulfilled') setStripeStatus(stripe.value);
      if (payout.status === 'fulfilled') setPaymentDetails(payout.value);
      if (d.status === 'fulfilled' && Array.isArray(d.value)) setDocs(d.value);
      if (v.status === 'fulfilled' && Array.isArray(v.value)) setVehicles(v.value);
      if (z.status === 'fulfilled' && Array.isArray(z.value)) setZones(z.value);
      if (reqs.status === 'fulfilled' && Array.isArray(reqs.value)) setRequests(reqs.value);
      if (sched.status === 'fulfilled' && Array.isArray(sched.value)) setSchedule(sched.value);
    } catch (e) {
      if (e instanceof DriverApiError && e.status === 401) {
        clearStoredSession();
        setSession(null);
        setErr('Impersonation session expired or was revoked.');
      } else {
        setErr(e instanceof Error ? e.message : String(e));
      }
    }
  }, []);

  useEffect(() => {
    const tokenParam = sp.get('t');
    if (tokenParam) {
      if (consumeStartedRef.current) return;
      consumeStartedRef.current = true;

      fetch(`${API_BASE}/auth/impersonation/consume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ token: tokenParam, asRole: 'DRIVER' }),
      })
        .then(async (res) => {
          const body = (await res.json()) as ConsumeResponse & { message?: string };
          if (!res.ok) {
            throw new Error(body?.message || `HTTP ${res.status}`);
          }
          const nextSession: StoredDriverSession = {
            accessToken: body.accessToken,
            readOnly: body.impersonation?.readOnly !== false,
            expiresAt: body.impersonation?.expiresAt,
            adminUrl: body.adminUrl,
          };
          saveStoredSession(nextSession);
          setSession(nextSession);
          window.history.replaceState({}, '', '/preview/driver');
          await loadDriverWorkspace(nextSession);
        })
        .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
        .finally(() => setInitializing(false));
      return;
    }

    const stored = readStoredSession();
    if (!stored) {
      setErr('No active driver impersonation session. Launch from Admin Users or KYC.');
      setInitializing(false);
      return;
    }
    setSession(stored);
    void loadDriverWorkspace(stored).finally(() => setInitializing(false));
  }, [sp, loadDriverWorkspace]);

  useEffect(() => {
    if (!session?.expiresAt) {
      setRemainingMs(null);
      return;
    }
    const targetMs = new Date(session.expiresAt).getTime();
    if (Number.isNaN(targetMs)) return;

    const tick = () => {
      const left = targetMs - Date.now();
      setRemainingMs(left);
      if (left <= 0) {
        clearStoredSession();
        setSession(null);
        setErr('Impersonation session expired.');
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [session?.expiresAt]);

  async function endTakeover() {
    setEnding(true);
    let dest = adminReturnUrl;
    if (session?.accessToken) {
      try {
        const res = await driverFetch<{ ok?: boolean; adminUrl?: string }>(
          session.accessToken,
          '/auth/impersonation/end',
          { method: 'POST' },
        );
        if (res?.adminUrl) dest = res.adminUrl;
      } catch {
        /* still return to admin */
      }
    }
    clearStoredSession();
    window.location.href = dest;
  }

  async function toggleAvailability() {
    if (!session || session.readOnly || !availability) return;
    setActionBusy('avail');
    setActionErr(null);
    setActionMsg(null);
    try {
      const res = await driverFetch<{ enabled: boolean }>(
        session.accessToken,
        '/driver/me/availability',
        {
          method: 'PATCH',
          body: JSON.stringify({ enabled: !availability.enabled }),
        },
      );
      setAvailability({ ...availability, enabled: res.enabled });
      setActionMsg(`Driver is now ${res.enabled ? 'Online' : 'Offline'}.`);
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(null);
    }
  }

  async function submitBid(rideId: string) {
    if (!session || session.readOnly) return;
    const amt = Number(bidAmounts[rideId]);
    if (!Number.isFinite(amt) || amt < 1) {
      setActionErr('Enter a valid bid amount (>= $1).');
      return;
    }
    setActionBusy(`bid:${rideId}`);
    setActionErr(null);
    setActionMsg(null);
    try {
      await driverFetch(session.accessToken, `/rides/${rideId}/offers`, {
        method: 'POST',
        body: JSON.stringify({ bidAmount: amt }),
      });
      setActionMsg(`Offer ($${amt}) submitted for ride ${rideId}.`);
      await loadDriverWorkspace(session);
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(null);
    }
  }

  async function skipRequest(rideId: string) {
    if (!session || session.readOnly) return;
    setActionBusy(`skip:${rideId}`);
    setActionErr(null);
    setActionMsg(null);
    try {
      await driverFetch(session.accessToken, `/driver/requests/${rideId}/skip`, {
        method: 'POST',
      });
      setActionMsg(`Request skipped.`);
      setRequests((prev) => prev.filter((r) => String(r.id) !== rideId));
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : String(e));
    } finally {
      setActionBusy(null);
    }
  }

  const drv = (me?.driver ?? {}) as Record<string, unknown>;
  const name = String(drv.fullName || me?.email || 'Driver');
  const readOnly = session?.readOnly !== false;

  if (initializing) {
    return (
      <main style={{ padding: 48, maxWidth: 680, margin: '0 auto' }}>
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Starting Driver Takeover Console…</h2>
          <p className="muted" style={{ marginBottom: 0 }}>Validating single-use session link.</p>
        </div>
      </main>
    );
  }

  if (err && !session) {
    return (
      <main style={{ padding: 48, maxWidth: 680, margin: '0 auto' }}>
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Driver Takeover Unavailable</h2>
          <p className="err">{err}</p>
          <a className="btn sm" href={adminReturnUrl}>
            Return to Admin
          </a>
        </div>
      </main>
    );
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)' }}>
      <div
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 40,
          background: readOnly ? '#3d3414' : '#7f1d1d',
          color: readOnly ? '#f5d565' : '#fee2e2',
          padding: '10px 20px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <span>
            Driver Takeover: <strong>{name}</strong>
            {me?.email ? ` (${String(me.email)})` : ''}
          </span>
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '2px 8px',
              borderRadius: 999,
              background: readOnly ? 'rgba(245,213,101,0.2)' : 'rgba(255,255,255,0.2)',
              textTransform: 'uppercase',
            }}
          >
            {readOnly ? 'Read-Only' : 'Full Takeover'}
          </span>
          {remainingMs !== null && (
            <span className="mono" style={{ fontSize: 12 }}>
              Expires in {formatCountdown(remainingMs)}
            </span>
          )}
        </div>
        <div className="row" style={{ gap: 8 }}>
          {session && (
            <button
              type="button"
              className="btn ghost sm"
              style={{ color: '#fff', borderColor: 'rgba(255,255,255,0.35)' }}
              onClick={() => void loadDriverWorkspace(session)}
            >
              Refresh
            </button>
          )}
          <button
            type="button"
            className="btn sm"
            disabled={ending}
            style={{ background: '#111', color: '#fff' }}
            onClick={() => void endTakeover()}
          >
            {ending ? 'Ending…' : 'End & Return to Admin'}
          </button>
        </div>
      </div>

      <main style={{ padding: '20px 24px 48px', maxWidth: 1120, margin: '0 auto' }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h1 className="page-title" style={{ marginBottom: 4 }}>Driver Console · {name}</h1>
            <p className="page-sub" style={{ marginBottom: 0 }}>
              {readOnly
                ? 'Viewing live driver app state in read-only mode. Mutations are blocked.'
                : 'Super Admin Full Takeover active. Changes affect this driver’s live account.'}
            </p>
          </div>
          <div className="tabs" style={{ marginBottom: 0 }}>
            {(
              [
                ['overview', 'Overview'],
                ['requests', `Open Requests (${requests.length})`],
                ['schedule', `Schedule (${schedule.length})`],
                ['vehicles', `Vehicles & Zones (${vehicles.length})`],
                ['documents', `Docs & Payouts (${docs.length})`],
              ] as Array<[DriverTab, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={tab === id ? 'active' : ''}
                onClick={() => setTab(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {err && <p className="err">{err}</p>}
        {actionErr && <p className="err">{actionErr}</p>}
        {actionMsg && (
          <p
            style={{
              padding: '8px 12px',
              borderRadius: 8,
              background: 'var(--green-soft)',
              color: 'var(--green-dark)',
              fontWeight: 600,
            }}
          >
            {actionMsg}
          </p>
        )}

        {tab === 'overview' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="kpis">
              <div className="kpi">
                <div className="label">KYC / Approval</div>
                <div className="value">{String(drv.approvalStatus || availability?.approvalStatus || '—')}</div>
              </div>
              <div className="kpi">
                <div className="label">Activated</div>
                <div className="value">{drv.isActivated || availability?.isActivated ? 'Yes' : 'No'}</div>
              </div>
              <div className="kpi">
                <div className="label">Driving Mode</div>
                <div className="value">{availability?.enabled ? 'Online' : 'Offline'}</div>
              </div>
              <div className="kpi">
                <div className="label">Open Requests</div>
                <div className="value">{requests.length}</div>
              </div>
            </div>

            <div className="grid-2">
              <div className="panel">
                <h3 style={{ marginTop: 0 }}>Availability & Account Status</h3>
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
                  <span>Online Availability</span>
                  <button
                    type="button"
                    className={`btn sm ${availability?.enabled ? 'danger' : ''}`}
                    disabled={readOnly || actionBusy === 'avail' || !availability}
                    title={readOnly ? 'Disabled in read-only mode' : undefined}
                    onClick={() => void toggleAvailability()}
                  >
                    {actionBusy === 'avail'
                      ? 'Updating…'
                      : availability?.enabled
                        ? 'Go Offline'
                        : 'Go Online'}
                  </button>
                </div>
                <div className="user360-row">
                  <span>Email</span>
                  <span>{String(me?.email || '—')}</span>
                </div>
                <div className="user360-row">
                  <span>Phone</span>
                  <span>{String(me?.phoneE164 || '—')}</span>
                </div>
                <div className="user360-row">
                  <span>Can Go Online</span>
                  <span>
                    {accountStatus?.canGoOnline === true ? (
                      <Chip tone="ok">Eligible</Chip>
                    ) : (
                      <Chip tone="warn">Blocked</Chip>
                    )}
                  </span>
                </div>
                {Boolean(accountStatus?.blockReason || accountStatus?.holdReason) && (
                  <p className="err" style={{ marginTop: 10, marginBottom: 0 }}>
                    {String(accountStatus?.blockReason || accountStatus?.holdReason)}
                  </p>
                )}
              </div>

              <div className="panel">
                <h3 style={{ marginTop: 0 }}>Stripe Connect & Payout Readiness</h3>
                <div className="user360-row">
                  <span>Stripe Status</span>
                  <Chip tone={stripeStatus?.payoutsEnabled ? 'ok' : 'warn'}>
                    {String(stripeStatus?.accountStatus || stripeStatus?.status || 'UNKNOWN')}
                  </Chip>
                </div>
                <div className="user360-row">
                  <span>Charges Enabled</span>
                  <span>{stripeStatus?.chargesEnabled ? 'Yes' : 'No'}</span>
                </div>
                <div className="user360-row">
                  <span>Payouts Enabled</span>
                  <span>{stripeStatus?.payoutsEnabled ? 'Yes' : 'No'}</span>
                </div>
                <div className="user360-row">
                  <span>Payout Profile Status</span>
                  <span>{String(paymentDetails?.status || '—')}</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'requests' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {requests.length === 0 ? (
              <div className="panel">
                <p className="muted" style={{ margin: 0 }}>No matching open passenger requests right now.</p>
              </div>
            ) : (
              requests.map((r) => {
                const rid = String(r.id);
                const classes = Array.isArray(r.vehicleClassIds)
                  ? (r.vehicleClassIds as unknown[]).map(String).join(', ')
                  : '—';
                return (
                  <div className="panel" key={rid}>
                    <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                      <div>
                        <div className="row" style={{ gap: 8 }}>
                          <strong className="mono">{String(r.publicCode || r.shortId || rid)}</strong>
                          <Chip tone="info">{String(r.serviceType || 'RIDE')}</Chip>
                          <Chip>{classes}</Chip>
                        </div>
                        <div style={{ marginTop: 6 }}>
                          <strong>{String(r.fromLabel || '—')}</strong> →{' '}
                          <strong>{String(r.toLabel || '—')}</strong>
                        </div>
                        <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                          Pickup: {when(r.pickupAt as string)}
                          {r.comment ? ` · Note: ${String(r.comment)}` : ''}
                        </div>
                      </div>
                      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                        <input
                          type="number"
                          min={1}
                          step="1"
                          className="field"
                          style={{ width: 110, margin: 0 }}
                          placeholder="Bid ($)"
                          disabled={readOnly}
                          value={bidAmounts[rid] ?? ''}
                          onChange={(e) =>
                            setBidAmounts((prev) => ({ ...prev, [rid]: e.target.value }))
                          }
                        />
                        <button
                          type="button"
                          className="btn sm"
                          disabled={readOnly || actionBusy === `bid:${rid}`}
                          title={readOnly ? 'Disabled in read-only mode' : undefined}
                          onClick={() => void submitBid(rid)}
                        >
                          {actionBusy === `bid:${rid}` ? 'Submitting…' : 'Submit Offer'}
                        </button>
                        <button
                          type="button"
                          className="btn ghost sm"
                          disabled={readOnly || actionBusy === `skip:${rid}`}
                          title={readOnly ? 'Disabled in read-only mode' : undefined}
                          onClick={() => void skipRequest(rid)}
                        >
                          Skip
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {tab === 'schedule' && (
          <div className="panel">
            <h3 style={{ marginTop: 0 }}>Driver Schedule & Trips</h3>
            {schedule.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>No scheduled or active rides.</p>
            ) : (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th>Ride</th>
                      <th>Pickup</th>
                      <th>Route</th>
                      <th>Status</th>
                      <th>Fare</th>
                    </tr>
                  </thead>
                  <tbody>
                    {schedule.map((r) => (
                      <tr key={String(r.id)}>
                        <td className="mono">{String(r.publicCode || r.shortId || r.id)}</td>
                        <td>{when(r.pickupAt as string)}</td>
                        <td>
                          {String(r.fromLabel || '—')} → {String(r.toLabel || '—')}
                        </td>
                        <td>
                          <Chip tone={statusTone(String(r.status || ''))}>
                            {String(r.status || '—')}
                          </Chip>
                        </td>
                        <td>
                          {r.fare != null
                            ? money(Number(r.fare), String(r.currency || 'CAD'))
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {tab === 'vehicles' && (
          <div className="grid-2">
            <div className="panel">
              <h3 style={{ marginTop: 0 }}>Vehicles ({vehicles.length})</h3>
              {vehicles.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>No vehicles registered.</p>
              ) : (
                <div className="table-wrap">
                  <table className="data">
                    <thead>
                      <tr>
                        <th>Vehicle</th>
                        <th>Plate</th>
                        <th>Class</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {vehicles.map((v) => (
                        <tr key={String(v.id)}>
                          <td>
                            {String(
                              [v.year, v.make, v.model].filter(Boolean).join(' ') ||
                                v.name ||
                                'Vehicle',
                            )}
                          </td>
                          <td className="mono">{String(v.plate || '—')}</td>
                          <td>{String(v.vehicleClass || '—')}</td>
                          <td>
                            <Chip tone={v.isActive ? 'ok' : 'warn'}>
                              {v.isActive ? 'Active' : 'Inactive'}
                            </Chip>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="panel">
              <h3 style={{ marginTop: 0 }}>Operating Zones ({zones.length})</h3>
              {zones.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>No operating zones configured.</p>
              ) : (
                <div className="table-wrap">
                  <table className="data">
                    <thead>
                      <tr>
                        <th>Zone</th>
                        <th>Type</th>
                        <th>Radius</th>
                      </tr>
                    </thead>
                    <tbody>
                      {zones.map((z) => (
                        <tr key={String(z.id)}>
                          <td>{String(z.name || 'Zone')}</td>
                          <td>{String(z.zoneType || '—')}</td>
                          <td>{z.radiusKm != null ? `${String(z.radiusKm)} km` : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'documents' && (
          <div className="grid-2">
            <div className="panel">
              <h3 style={{ marginTop: 0 }}>KYC Documents ({docs.length})</h3>
              {docs.length === 0 ? (
                <p className="muted" style={{ margin: 0 }}>No uploaded documents.</p>
              ) : (
                <div className="table-wrap">
                  <table className="data">
                    <thead>
                      <tr>
                        <th>Type</th>
                        <th>Status</th>
                        <th>Expires</th>
                      </tr>
                    </thead>
                    <tbody>
                      {docs.map((d) => (
                        <tr key={String(d.id)}>
                          <td>{String(d.docType || '—')}</td>
                          <td>
                            <Chip tone={statusTone(String(d.status || ''))}>
                              {String(d.status || '—')}
                            </Chip>
                          </td>
                          <td>{d.expiresAt ? when(String(d.expiresAt)) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="panel">
              <h3 style={{ marginTop: 0 }}>Payout Details</h3>
              <div className="user360-row">
                <span>Status</span>
                <Chip>{String(paymentDetails?.status || '—')}</Chip>
              </div>
              <div className="user360-row">
                <span>Method</span>
                <span>{String(paymentDetails?.payoutMethod || '—')}</span>
              </div>
              <div className="user360-row">
                <span>Currency / Country</span>
                <span>
                  {String(paymentDetails?.outpaymentCurrency || 'CAD')} ·{' '}
                  {String(paymentDetails?.bankCountry || 'Canada')}
                </span>
              </div>
              <div className="user360-row">
                <span>Account Holder</span>
                <span>{String(paymentDetails?.accountHolderName || '—')}</span>
              </div>
              <div className="user360-row">
                <span>Account Mask</span>
                <span className="mono">{String(paymentDetails?.accountMask || '—')}</span>
              </div>
              <div className="user360-row">
                <span>Platform Commission</span>
                <span>
                  {paymentDetails?.commissionPct != null
                    ? `${String(paymentDetails.commissionPct)}%`
                    : '—'}
                </span>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

export default function Page() {
  return (
    <Suspense>
      <DriverTakeoverInner />
    </Suspense>
  );
}
