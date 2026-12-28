import type { Tokens } from './types';

export const API_BASE =
  process.env.NEXT_PUBLIC_CANGO_API_BASE ?? 'http://127.0.0.1:4000/api';

/** Photo addresses from the API are paths on it, unless they are already complete. */
export function mediaUrl(url?: string | null): string | null {
  if (!url) return null;
  return url.startsWith('/') ? `${API_BASE}${url}` : url;
}

export const TOKEN_KEY = 'cango_web_tokens';

export class ApiError extends Error {
  status: number;
  body: Record<string, unknown>;

  constructor(message: string, status: number, body: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }

  get code(): string | undefined {
    const c = this.body.code;
    return typeof c === 'string' ? c : undefined;
  }
}

export function readTokens(): Tokens | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(TOKEN_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Tokens;
  } catch {
    return null;
  }
}

export function saveTokens(tokens: Tokens) {
  if (typeof window === 'undefined') return;
  localStorage.setItem(TOKEN_KEY, JSON.stringify(tokens));
}

export function clearTokens() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(TOKEN_KEY);
}

/** Fired when the server no longer accepts the saved session. */
export const AUTH_EXPIRED_EVENT = 'cango:web-auth-expired';

function expiresSoon(accessToken: string): boolean {
  try {
    const part = accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(atob(part)) as { exp?: number };
    return typeof exp === 'number' && exp * 1000 < Date.now() + 30_000;
  } catch {
    return false;
  }
}

let refreshing: Promise<string | null> | null = null;

/**
 * Swaps the 30-day refresh token for a new access token (which lasts minutes).
 * Only one swap may run at a time, in any tab: the server treats a second use
 * of the same refresh token as theft and signs the person out everywhere.
 * Returns null, after signing out here, when the session is really over.
 */
function refreshAccess(failedToken: string): Promise<string | null> {
  refreshing ??= withTabLock(async () => {
    const saved = readTokens();
    if (!saved) return null;
    // Another tab renewed it while this one waited.
    if (saved.accessToken !== failedToken) return saved.accessToken;
    if (saved.refreshToken) {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ refreshToken: saved.refreshToken }),
      });
      if (res.ok) {
        const next = (await res.json()) as Tokens;
        // Signed out while this was running: stay signed out.
        if (!readTokens()) return null;
        saveTokens({ accessToken: next.accessToken, refreshToken: next.refreshToken });
        return next.accessToken;
      }
      if (res.status !== 401) {
        throw new ApiError('Could not reach CAN-RIDE. Please try again.', res.status);
      }
    }
    clearTokens();
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
    return null;
  }).finally(() => {
    refreshing = null;
  });
  return refreshing;
}

function withTabLock<T>(fn: () => Promise<T>): Promise<T> {
  return typeof navigator.locks?.request === 'function'
    ? (navigator.locks.request('cango_web_refresh', fn) as Promise<T>)
    : fn();
}

export async function api<T = unknown>(
  path: string,
  opts: RequestInit & { token?: string | null } = {},
): Promise<T> {
  // Pages keep the token they first got, so use the saved, renewed one.
  let token = opts.token ? (readTokens()?.accessToken ?? opts.token) : null;
  if (token && expiresSoon(token)) token = (await refreshAccess(token)) ?? token;

  let res = await send(path, opts, token);
  if (res.status === 401 && token && readTokens()) {
    const renewed = await refreshAccess(token);
    if (renewed) res = await send(path, opts, renewed);
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }
  if (!res.ok) {
    const body =
      data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
    // Nest sometimes nests the payload under message when using object exceptions
    const nested =
      body.message && typeof body.message === 'object' && !Array.isArray(body.message)
        ? (body.message as Record<string, unknown>)
        : body;
    throw new ApiError(extractError(data, res.status), res.status, {
      ...body,
      ...nested,
    });
  }
  return data as T;
}

function send(
  path: string,
  opts: RequestInit & { token?: string | null },
  token: string | null,
): Promise<Response> {
  const { token: _unused, ...init } = opts;
  const headers = new Headers(opts.headers);
  headers.set('Accept', 'application/json');
  if (opts.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return fetch(`${API_BASE}${path}`, { ...init, headers });
}

function extractError(data: unknown, status: number): string {
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>;
    const msg = rec.message;
    if (Array.isArray(msg)) return msg.map(String).join(', ');
    if (typeof msg === 'string' && msg.trim()) return msg;
    if (msg && typeof msg === 'object') {
      const inner = (msg as Record<string, unknown>).message;
      if (typeof inner === 'string' && inner.trim()) return inner;
    }
    if (typeof rec.error === 'string') return rec.error;
  }
  return `HTTP ${status}`;
}
