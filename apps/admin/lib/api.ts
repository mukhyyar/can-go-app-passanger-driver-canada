export const API_BASE =
  process.env.NEXT_PUBLIC_CANGO_API_BASE ?? 'http://127.0.0.1:4000/api';

export const TOKEN_KEY = 'cango_admin_tokens';
export const ADMIN_URL = 'http://127.0.0.1:3001';
export const AUTH_EXPIRED_EVENT = 'cango:auth-expired';

export type Tokens = {
  accessToken: string;
  refreshToken: string | null;
};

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

export function notifyAuthExpired() {
  clearTokens();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
  }
}

export function hasPermission(perms: string[] | undefined, need: string) {
  if (!perms) return false;
  if (perms.includes('*')) return true;
  return perms.includes(need);
}

function isAuthBypassPath(path: string): boolean {
  return path.startsWith('/auth/login') || path.startsWith('/auth/refresh');
}

function isProtectedAdminPath(path: string): boolean {
  return path.startsWith('/admin') || path.startsWith('/auth/me');
}

export function isTokenExpiringSoon(token: string, skewSec = 60): boolean {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const json = atob(b64 + pad);
    const payload = JSON.parse(json) as { exp?: unknown };
    if (typeof payload.exp !== 'number') return false;
    return payload.exp * 1000 <= Date.now() + skewSec * 1000;
  } catch {
    return false;
  }
}

async function runWithCrossTabLock<T>(fn: () => Promise<T>): Promise<T> {
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.locks?.request === 'function'
  ) {
    return navigator.locks.request('cango_admin_refresh', fn);
  }
  return fn();
}

let refreshInFlight: Promise<Tokens | null> | null = null;

async function refreshSession(failedAccessToken?: string): Promise<Tokens | null> {
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = runWithCrossTabLock(async () => {
    const latest = readTokens();
    if (!latest?.refreshToken) return null;

    // Another tab or concurrent call may have already rotated tokens while we waited.
    if (
      latest.accessToken &&
      latest.accessToken !== failedAccessToken &&
      !isTokenExpiringSoon(latest.accessToken, 30)
    ) {
      return latest;
    }

    try {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ refreshToken: latest.refreshToken }),
      });
      if (!res.ok) return null;
      const next = (await res.json()) as Tokens;
      if (!next?.accessToken) return null;
      const merged: Tokens = { ...latest, ...next };
      saveTokens(merged);
      return merged;
    } catch {
      return null;
    }
  }).finally(() => {
    refreshInFlight = null;
  });

  return refreshInFlight;
}

async function resolveAccessToken(
  path: string,
  explicitToken?: string | null,
): Promise<string | null> {
  if (explicitToken !== undefined) return explicitToken;

  const tokens = readTokens();
  if (!tokens?.accessToken) {
    if (isProtectedAdminPath(path)) {
      throw new Error('Session expired');
    }
    return null;
  }

  if (!isAuthBypassPath(path) && isTokenExpiringSoon(tokens.accessToken, 60)) {
    if (tokens.refreshToken) {
      const refreshed = await refreshSession(tokens.accessToken);
      if (refreshed?.accessToken) return refreshed.accessToken;
    }
    notifyAuthExpired();
    throw new Error('Session expired');
  }

  return tokens.accessToken;
}

async function authorizedFetch(
  path: string,
  makeInit: (token: string | null) => RequestInit,
  explicitToken?: string | null,
): Promise<Response> {
  const token = await resolveAccessToken(path, explicitToken);
  let res = await fetch(`${API_BASE}${path}`, makeInit(token));

  if (res.status === 401 && !isAuthBypassPath(path)) {
    const next = await refreshSession(token ?? undefined);
    if (next?.accessToken) {
      res = await fetch(`${API_BASE}${path}`, makeInit(next.accessToken));
    }
    if (res.status === 401) {
      notifyAuthExpired();
    }
  }

  return res;
}

export async function api<T = unknown>(
  path: string,
  opts: RequestInit & { token?: string | null; rawText?: boolean } = {},
): Promise<T> {
  const res = await authorizedFetch(
    path,
    (token) => {
      const headers = new Headers(opts.headers);
      headers.set('Accept', opts.rawText ? 'text/csv' : 'application/json');
      if (opts.body && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      if (token) headers.set('Authorization', `Bearer ${token}`);
      return { ...opts, headers };
    },
    opts.token,
  );

  if (opts.rawText) {
    const text = await res.text();
    if (!res.ok) throw new Error(text || `HTTP ${res.status}`);
    return text as T;
  }

  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg =
      (data && (data.message?.toString?.() || data.message)) ||
      `HTTP ${res.status}`;
    throw new Error(Array.isArray(msg) ? msg.join(', ') : String(msg));
  }
  return data as T;
}

/** Authenticated binary GET (avatars, document previews). Returns a blob URL. */
export async function apiBlobUrl(
  path: string,
  opts: { token?: string | null } = {},
): Promise<string> {
  const res = await authorizedFetch(
    path,
    (token) => {
      const headers = new Headers();
      headers.set('Accept', '*/*');
      if (token) headers.set('Authorization', `Bearer ${token}`);
      return { headers };
    },
    opts.token,
  );

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

/** Authenticated GET saved as a file, byte for byte. */
export async function apiDownload(path: string, filename: string): Promise<void> {
  const res = await authorizedFetch(path, (token) => {
    const headers = new Headers({ Accept: '*/*' });
    if (token) headers.set('Authorization', `Bearer ${token}`);
    return { headers };
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { message?: string | string[] } | null;
    throw new Error([data?.message ?? `HTTP ${res.status}`].flat().join(', '));
  }
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/** Multipart upload — sets Bearer auth but does not force JSON Content-Type. */
export async function apiForm<T = unknown>(
  path: string,
  formData: FormData,
  opts: { method?: string; token?: string | null } = {},
): Promise<T> {
  const method = opts.method ?? 'POST';
  const res = await authorizedFetch(
    path,
    (token) => {
      const headers = new Headers();
      headers.set('Accept', 'application/json');
      if (token) headers.set('Authorization', `Bearer ${token}`);
      return { method, headers, body: formData };
    },
    opts.token,
  );

  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const msg =
      (data && (data.message?.toString?.() || data.message)) ||
      `HTTP ${res.status}`;
    throw new Error(Array.isArray(msg) ? msg.join(', ') : String(msg));
  }
  return data as T;
}
