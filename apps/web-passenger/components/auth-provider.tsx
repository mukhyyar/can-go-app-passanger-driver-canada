'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ApiError,
  AUTH_EXPIRED_EVENT,
  TOKEN_KEY,
  api,
  clearTokens,
  readTokens,
  saveTokens,
} from '../lib/api';
import type { AuthUser, Tokens } from '../lib/types';

export type OAuthConfig = {
  google: { enabled: boolean; clientId: string | null; localMock: boolean };
  apple: {
    enabled: boolean;
    clientId: string | null;
    /** Apple's id for websites; `clientId` is the iPhone app's. */
    serviceId?: string | null;
    localMock: boolean;
  };
};

export type OAuthResult =
  | {
      requiresPhoneLink: true;
      linkToken: string;
      user: AuthUser;
      message?: string;
    }
  | {
      requiresPhoneLink: false;
      accessToken: string;
      refreshToken: string | null;
      user: AuthUser;
    };

type AuthContextValue = {
  ready: boolean;
  token: string | null;
  me: AuthUser | null;
  loadOAuthConfig: () => Promise<OAuthConfig>;
  login: (email: string, password: string) => Promise<void>;
  register: (input: {
    email: string;
    password: string;
    phoneE164: string;
    fullName?: string;
  }) => Promise<{ challengeId: string; debugCode?: string }>;
  sendPhoneOtp: (
    phoneE164: string,
    purpose?: 'login' | 'verify_phone' | 'register',
  ) => Promise<{
    challengeId?: string;
    debugCode?: string;
    message?: string;
  }>;
  verifyOtp: (challengeId: string, code: string) => Promise<void>;
  oauthGoogle: (input: {
    idToken?: string;
    email?: string;
    fullName?: string;
  }) => Promise<OAuthResult>;
  oauthApple: (input: {
    idToken?: string;
    email?: string;
    fullName?: string;
  }) => Promise<OAuthResult>;
  requestPasswordReset: (
    email: string,
  ) => Promise<{ challengeId?: string; debugCode?: string }>;
  confirmPasswordReset: (
    challengeId: string,
    code: string,
    newPassword: string,
  ) => Promise<void>;
  linkOAuthPhone: (
    linkToken: string,
    phoneE164: string,
  ) => Promise<{ challengeId: string; debugCode?: string }>;
  applyOAuthResult: (result: OAuthResult) => Promise<OAuthResult>;
  logout: () => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

/** This website is for passengers; the server refuses driver accounts here. */
const ROLE = 'PASSENGER';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<AuthUser | null>(null);
  const oauthConfig = useRef<OAuthConfig | null>(null);

  const loadOAuthConfig = useCallback(async () => {
    oauthConfig.current ??= await api<OAuthConfig>('/auth/oauth/config');
    return oauthConfig.current;
  }, []);

  const applyTokens = useCallback(async (tokens: Tokens) => {
    saveTokens({
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    });
    setToken(tokens.accessToken);
    // Signed in already: a slow profile must not look like a failed sign-in.
    setMe(
      await api<AuthUser>('/auth/me', { token: tokens.accessToken }).catch(
        () => null,
      ),
    );
  }, []);

  const applyOAuthResult = useCallback(
    async (result: OAuthResult) => {
      if (!result.requiresPhoneLink) {
        await applyTokens({
          accessToken: result.accessToken,
          refreshToken: result.refreshToken,
        });
      }
      return result;
    },
    [applyTokens],
  );

  useEffect(() => {
    const signedOut = () => {
      setToken(null);
      setMe(null);
    };
    // Another tab signed out or in.
    const onStorage = (e: StorageEvent) => {
      if (e.key !== TOKEN_KEY && e.key !== null) return;
      const saved = readTokens();
      if (!saved) signedOut();
      else if (!e.oldValue) window.location.reload();
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, signedOut);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(AUTH_EXPIRED_EVENT, signedOut);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    const existing = readTokens();
    if (!existing) {
      setReady(true);
      return;
    }
    setToken(existing.accessToken);
    api<AuthUser>('/auth/me', { token: existing.accessToken })
      .then(setMe)
      .catch((e) => {
        // Sign out only when the server says so, not when the network drops.
        if (!(e instanceof ApiError) || (e.status !== 401 && e.status !== 404)) return;
        clearTokens();
        setToken(null);
        setMe(null);
      })
      .finally(() => setReady(true));
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      ready,
      token,
      me,
      loadOAuthConfig,
      login: async (email, password) => {
        const res = await api<Tokens>('/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email: email.trim(), password, role: ROLE }),
        });
        await applyTokens(res);
      },
      register: async (input) => {
        return api('/auth/register', {
          method: 'POST',
          body: JSON.stringify({ ...input, role: ROLE }),
        });
      },
      sendPhoneOtp: (phoneE164, purpose = 'login') =>
        api('/auth/otp/send', {
          method: 'POST',
          body: JSON.stringify({ phoneE164, purpose }),
        }),
      verifyOtp: async (challengeId, code) => {
        const res = await api<Tokens>('/auth/otp/verify', {
          method: 'POST',
          body: JSON.stringify({ challengeId, code, role: ROLE }),
        });
        await applyTokens(res);
      },
      oauthGoogle: async (input) => {
        const res = await api<OAuthResult>('/auth/oauth/google', {
          method: 'POST',
          body: JSON.stringify({ ...input, role: ROLE }),
        });
        return applyOAuthResult(res);
      },
      oauthApple: async (input) => {
        const res = await api<OAuthResult>('/auth/oauth/apple', {
          method: 'POST',
          body: JSON.stringify({ ...input, role: ROLE }),
        });
        return applyOAuthResult(res);
      },
      requestPasswordReset: (email) =>
        api('/auth/password-reset/request', {
          method: 'POST',
          body: JSON.stringify({ email: email.trim() }),
        }),
      confirmPasswordReset: async (challengeId, code, newPassword) => {
        await api('/auth/password-reset/confirm', {
          method: 'POST',
          body: JSON.stringify({ challengeId, code, newPassword }),
        });
      },
      linkOAuthPhone: (linkToken, phoneE164) =>
        api('/auth/oauth/link-phone', {
          method: 'POST',
          body: JSON.stringify({ linkToken, phoneE164 }),
        }),
      applyOAuthResult,
      logout: () => {
        const saved = readTokens();
        clearTokens();
        if (saved) {
          void api('/auth/logout', {
            method: 'POST',
            token: saved.accessToken,
            body: JSON.stringify({ refreshToken: saved.refreshToken ?? undefined }),
          }).catch(() => undefined);
        }
        setToken(null);
        setMe(null);
      },
    }),
    [applyOAuthResult, applyTokens, loadOAuthConfig, me, ready, token],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
