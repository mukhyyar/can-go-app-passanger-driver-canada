'use client';

import { QRCodeSVG } from 'qrcode.react';
import type { PlatformStoreLinks } from '../lib/cms';
import { useAppStoreLinks } from './app-store-badges';

type App = 'passenger' | 'driver';

const CODES: { app: App; store: keyof PlatformStoreLinks; platform: string; name: string }[] = [
  { app: 'passenger', store: 'playStore', platform: 'Android', name: 'Passenger App' },
  { app: 'driver', store: 'playStore', platform: 'Android', name: 'Driver App' },
  { app: 'driver', store: 'appStore', platform: 'iOS', name: 'Driver App' },
  { app: 'passenger', store: 'appStore', platform: 'iOS', name: 'Passenger App' },
];

/**
 * One QR code per app and store. The codes are drawn from the same links as the
 * store buttons, so an app without a link shows "Coming soon" and no code.
 */
export function AppQrCodes({ app }: { app?: App }) {
  const links = useAppStoreLinks();
  return (
    <ul className="app-qr-grid" aria-label="App download QR codes">
      {CODES.filter((c) => !app || c.app === app).map((c) => {
        const url = links[c.app][c.store];
        const label = (
          <>
            <strong>{c.name}</strong>
            <span>{c.platform}</span>
          </>
        );
        return (
          <li key={`${c.app}-${c.store}`}>
            {url ? (
              <a
                className="app-qr-card"
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Download the CAN-RIDE ${c.name} for ${c.platform}`}
              >
                <QRCodeSVG className="app-qr-code" value={url} size={132} level="M" marginSize={4} aria-hidden />
                {label}
                <em>Scan or tap to download</em>
              </a>
            ) : (
              <div className="app-qr-card is-soon">
                <div className="app-qr-code">Coming soon</div>
                {label}
                <em>Not available yet</em>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
