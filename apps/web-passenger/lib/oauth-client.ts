'use client';

let onGoogleToken: (idToken: string) => void = () => undefined;
let googleReadyFor: string | null = null;

/**
 * Draws Google's own sign-in button in `host`. Google only opens its window
 * from a real click on that button, so ours cannot stand in for it.
 */
export async function renderGoogleButton(
  host: HTMLElement,
  clientId: string,
  onToken: (idToken: string) => void,
): Promise<void> {
  await loadScript('https://accounts.google.com/gsi/client', 'google-gsi');
  const google = (window as unknown as { google?: GoogleAccounts }).google;
  if (!google?.accounts?.id) throw new Error('Google sign-in could not load.');
  onGoogleToken = onToken;
  if (googleReadyFor !== clientId) {
    google.accounts.id.initialize({
      client_id: clientId,
      callback: (r) => {
        if (r.credential) onGoogleToken(r.credential);
      },
    });
    googleReadyFor = clientId;
  }
  host.replaceChildren();
  google.accounts.id.renderButton(host, {
    type: 'standard',
    theme: 'outline',
    size: 'large',
    text: 'continue_with',
    logo_alignment: 'left',
    width: Math.min(400, Math.floor(host.clientWidth)),
  });
}

const APPLE_SDK =
  'https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js';

/** Load Apple's script early: browsers block a window opened long after a click. */
export function preloadApple(): Promise<void> {
  return loadScript(APPLE_SDK, 'apple-auth');
}

/**
 * Sign in with Apple in a popup. Returns null when the person closes it.
 * `redirectURI` must be registered with Apple for `serviceId` even though the
 * popup never goes there; its domain has to be this website's.
 */
export async function promptAppleIdToken(
  serviceId: string,
  redirectURI: string,
): Promise<{ idToken: string; fullName?: string; email?: string } | null> {
  await preloadApple();
  const AppleID = (window as unknown as { AppleID?: AppleIDGlobal }).AppleID;
  if (!AppleID?.auth) throw new Error('Apple sign-in could not load.');

  AppleID.auth.init({
    clientId: serviceId,
    scope: 'name email',
    redirectURI,
    usePopup: true,
  });

  let res: Awaited<ReturnType<typeof AppleID.auth.signIn>>;
  try {
    res = await AppleID.auth.signIn();
  } catch (e) {
    const code = (e as { error?: string } | null)?.error ?? '';
    if (/closed|cancel/.test(code)) return null;
    throw new Error(
      code === 'popup_blocked_by_browser'
        ? 'Your browser blocked the Apple window. Allow pop-ups for this site and try again.'
        : 'Apple sign-in did not work. Please try again or use your phone number.',
    );
  }
  const idToken = res.authorization?.id_token;
  if (!idToken) throw new Error('Apple sign-in did not work. Please try again.');

  const name = [res.user?.name?.firstName, res.user?.name?.lastName]
    .filter(Boolean)
    .join(' ');
  return { idToken, fullName: name || undefined, email: res.user?.email };
}

function loadScript(src: string, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.getElementById(id) as HTMLScriptElement | null;
    if (existing) {
      if (existing.dataset.loaded === '1') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () =>
        reject(new Error('Could not load the sign-in window. Please try again.')),
      );
      return;
    }
    const script = document.createElement('script');
    script.id = id;
    script.src = src;
    script.async = true;
    script.onload = () => {
      script.dataset.loaded = '1';
      resolve();
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('Could not load the sign-in window. Check your internet and try again.'));
    };
    document.head.appendChild(script);
  });
}

type GoogleAccounts = {
  accounts: {
    id: {
      initialize: (cfg: {
        client_id: string;
        callback: (response: { credential?: string }) => void;
      }) => void;
      renderButton: (
        parent: HTMLElement,
        options: Record<string, string | number>,
      ) => void;
    };
  };
};

type AppleIDGlobal = {
  auth: {
    init: (cfg: {
      clientId: string;
      scope: string;
      redirectURI: string;
      usePopup: boolean;
    }) => void;
    signIn: () => Promise<{
      authorization?: { id_token?: string };
      user?: {
        email?: string;
        name?: { firstName?: string; lastName?: string };
      };
    }>;
  };
};
