'use client';

import { useEffect, useState } from 'react';
import {
  DEFAULT_APP_STORE_LINKS,
  fetchAppStoreLinks,
  type AppStoreLinks,
} from '../lib/cms';

/** Store links from the API, starting with the built-in ones. */
export function useAppStoreLinks(): AppStoreLinks {
  const [links, setLinks] = useState<AppStoreLinks>(DEFAULT_APP_STORE_LINKS);

  useEffect(() => {
    let alive = true;
    fetchAppStoreLinks()
      .then((next) => {
        if (alive) setLinks(next);
      })
      .catch(() => {
        // Keep defaults on error.
      });
    return () => {
      alive = false;
    };
  }, []);

  return links;
}

export function AppStoreBadges({ app }: { app: 'passenger' | 'driver' }) {
  const store = useAppStoreLinks()[app];
  const appName = app === 'driver' ? 'CAN-RIDE Driver' : 'CAN-RIDE';

  return (
    <div className="app-store-row">
      {store.appStore ? (
        <a
          className="store-btn"
          href={store.appStore}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Download ${appName} on the App Store`}
        >
          <AppleMark />
          <span>
            <small>Download on the</small>
            App Store
          </span>
        </a>
      ) : (
        <span
          className="store-btn store-btn-soon"
          aria-disabled="true"
          title={`${appName} for iOS coming soon`}
        >
          <AppleMark />
          <span>
            <small>Coming soon on</small>
            App Store
          </span>
        </span>
      )}

      {store.playStore ? (
        <a
          className="store-btn"
          href={store.playStore}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Get ${appName} on Google Play`}
        >
          <PlayMark />
          <span>
            <small>Get it on</small>
            Google Play
          </span>
        </a>
      ) : (
        <span
          className="store-btn store-btn-soon"
          aria-disabled="true"
          title={`${appName} for Android coming soon`}
        >
          <PlayMark />
          <span>
            <small>Coming soon on</small>
            Google Play
          </span>
        </span>
      )}
    </div>
  );
}

function AppleMark() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
      <path
        fill="currentColor"
        d="M16.7 12.6c0-2.2 1.8-3.3 1.9-3.4-1-1.5-2.6-1.7-3.2-1.7-1.4-.1-2.6.8-3.3.8-.7 0-1.7-.8-2.9-.8-1.5 0-2.8.9-3.6 2.2-1.5 2.7-.4 6.6 1.1 8.8.7 1 1.6 2.2 2.7 2.2 1.1 0 1.5-.7 2.8-.7s1.7.7 2.8.7c1.2 0 1.9-1 2.6-2 .8-1.2 1.1-2.3 1.1-2.4-.1 0-2.1-.8-2.1-3.7zm-2-6.5c.6-.7 1-1.7.9-2.7-0.9.1-1.9.6-2.5 1.3-.6.6-1.1 1.6-1 2.6 1 .1 1.9-.5 2.6-1.2z"
      />
    </svg>
  );
}

function PlayMark() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
      <path fill="#34A853" d="M3.2 21.1 12.6 12 3.2 2.9v18.2z" />
      <path fill="#4285F4" d="m12.6 12 2.4-2.4 5.6 3.2c.6.4.6 1.2 0 1.5l-5.6 3.2L12.6 12z" />
      <path fill="#FBBC04" d="M3.2 21.1c.3.5.9.6 1.5.3L15 15.1 12.6 12 3.2 21.1z" />
      <path fill="#EA4335" d="M15 8.9 4.7 2.6C4.1 2.3 3.5 2.4 3.2 2.9L12.6 12 15 8.9z" />
    </svg>
  );
}
