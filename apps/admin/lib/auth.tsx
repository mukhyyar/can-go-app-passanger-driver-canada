'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  api,
  AUTH_EXPIRED_EVENT,
  clearTokens,
  readTokens,
  saveTokens,
  TOKEN_KEY,
  type Tokens,
} from './api';

export type Me = {
  id: string;
  email?: string | null;
  role: string;
  permissions?: string[];
  adminRole?: { slug: string; name: string } | null;
  adminName?: string | null;
  mustChangePassword?: boolean;
  twoFactorRequired?: boolean;
  impersonation?: Tokens['impersonation'];
};

type AuthState = {
  ready: boolean;
  token: string | null;
  me: Me | null;
  login: (email: string, password: string, totpCode?: string) => Promise<void>;
  logout: () => void;
  refreshMe: () => Promise<void>;
};

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<Me | null>(null);

  const refreshMe = useCallback(async () => {
    const t = readTokens();
    if (!t?.accessToken) {
      setToken(null);
      setMe(null);
      return;
    }
    const profile = await api<Me>('/auth/me');
    setToken(readTokens()?.accessToken ?? t.accessToken);
    setMe(profile);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        await refreshMe();
      } catch {
        clearTokens();
        setToken(null);
        setMe(null);
      } finally {
        setReady(true);
      }
    })();
  }, [refreshMe]);

  useEffect(() => {
    function onExpired() {
      setToken(null);
      setMe(null);
    }

    function onStorage(e: StorageEvent) {
      if (e.key !== TOKEN_KEY) return;
      if (!e.newValue) {
        setToken(null);
        setMe(null);
        return;
      }
      try {
        const next = JSON.parse(e.newValue) as Tokens;
        setToken(next?.accessToken ?? null);
        if (!next?.accessToken) setMe(null);
      } catch {
        setToken(null);
        setMe(null);
      }
    }

    window.addEventListener(AUTH_EXPIRED_EVENT, onExpired);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(AUTH_EXPIRED_EVENT, onExpired);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const login = useCallback(
    async (email: string, password: string, totpCode?: string) => {
      const res = await api<Tokens>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password, totpCode }),
      });
      saveTokens(res);
      setToken(res.accessToken);
      const profile = await api<Me>('/auth/me', { token: res.accessToken });
      if (profile.role !== 'ADMIN' && profile.role !== 'SUPER_ADMIN') {
        clearTokens();
        setToken(null);
        setMe(null);
        throw new Error('Admin account required');
      }
      setMe(profile);
    },
    [],
  );

  const logout = useCallback(() => {
    clearTokens();
    setToken(null);
    setMe(null);
  }, []);

  const value = useMemo(
    () => ({ ready, token, me, login, logout, refreshMe }),
    [ready, token, me, login, logout, refreshMe],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('AuthProvider required');
  return v;
}
