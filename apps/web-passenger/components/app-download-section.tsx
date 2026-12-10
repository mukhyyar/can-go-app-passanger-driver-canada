'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  DEFAULT_APP_STORE_LINKS,
  fetchAppStoreLinks,
  type AppStoreLinks,
} from '../lib/cms';
import { AppPhoneMock, type AppMockMode } from './app-phone-mock';
import { AppStoreBadges } from './app-store-badges';
import { QrCodeSvg } from './qr-code';

type QrCardItem = {
  id: string;
  app: AppMockMode;
  appLabel: string;
  platform: 'android' | 'ios';
  platformLabel: string;
  storeName: string;
  url: string | null;
};

const APP_COPY: Record<
  AppMockMode,
  {
    badge: string;
    titleStart: string;
    titleEm: string;
    lead: string;
    features: string[];
    ctaHref: string;
    ctaLabel: string;
  }
> = {
  passenger: {
    badge: 'Passenger App',
    titleStart: 'Book smarter rides with ',
    titleEm: 'CAN-RIDE',
    lead: 'Request city rides, airport transfers, hourly chauffeurs, or parcel delivery. Compare real driver bids in CAD and track every trip live.',
    features: [
      'Fair driver bidding',
      'Live GPS & PIN safety',
      'Rides, hourly & parcels',
    ],
    ctaHref: '/book',
    ctaLabel: 'Get offers on the web',
  },
  driver: {
    badge: 'Driver App',
    titleStart: 'Drive & set your fare on ',
    titleEm: 'CAN-RIDE Driver',
    lead: 'Browse live ride, airport, and hourly requests in your Canadian zone, send your own fare offer, manage your schedule, and receive fast CAD payouts.',
    features: [
      'Offer your own price',
      'Schedule & zone control',
      'Direct CAD payouts',
    ],
    ctaHref: '/drivers',
    ctaLabel: 'Driver requirements & info',
  },
};

export function AppDownloadSection({
  variant = 'full',
}: {
  variant?: 'full' | 'driver';
}) {
  const [activeApp, setActiveApp] = useState<AppMockMode>(
    variant === 'driver' ? 'driver' : 'passenger',
  );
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

  const qrCards: QrCardItem[] = [
    {
      id: 'passenger-android',
      app: 'passenger',
      appLabel: 'Passenger',
      platform: 'android',
      platformLabel: 'Android',
      storeName: 'Google Play',
      url: links.passenger.playStore,
    },
    {
      id: 'passenger-ios',
      app: 'passenger',
      appLabel: 'Passenger',
      platform: 'ios',
      platformLabel: 'iOS',
      storeName: 'App Store',
      url: links.passenger.appStore,
    },
    {
      id: 'driver-android',
      app: 'driver',
      appLabel: 'Driver',
      platform: 'android',
      platformLabel: 'Android',
      storeName: 'Google Play',
      url: links.driver.playStore,
    },
    {
      id: 'driver-ios',
      app: 'driver',
      appLabel: 'Driver',
      platform: 'ios',
      platformLabel: 'iOS',
      storeName: 'App Store',
      url: links.driver.appStore,
    },
  ];

  if (variant === 'driver') {
    const driverCards = qrCards.filter((c) => c.app === 'driver');
    return (
      <section className="driver-showcase" aria-label="Download CAN-RIDE Driver">
        <div className="driver-showcase-visual">
          <AppPhoneMock mode="driver" />
        </div>
        <div className="driver-showcase-copy">
          <p className="lp-kicker light">CAN-RIDE Driver · Mobile Apps</p>
          <h2>Download the CAN-RIDE Driver app</h2>
          <p className="driver-showcase-lead">
            Go online in your Canadian operating zone, bid on airport, hourly,
            and parcel trips, and track every CAD payout.
          </p>
          <div className="app-actions" style={{ marginBottom: 20 }}>
            <AppStoreBadges app="driver" />
          </div>
          <div className="app-qr-grid app-qr-grid-two">
            {driverCards.map((card) => (
              <QrDownloadCard
                key={card.id}
                card={card}
                highlighted={false}
              />
            ))}
          </div>
        </div>
      </section>
    );
  }

  const copy = APP_COPY[activeApp];

  return (
    <div className="app-banner app-banner-redesigned" id="drivers">
      <div className="app-banner-bg" aria-hidden>
        <span className="app-banner-wash" />
        <span className="app-banner-grid" />
      </div>

      <div className="app-hero-split">
        <div className="app-visual">
          <div className="app-phone-stage">
            <div className="app-phone-wrap">
              <AppPhoneMock mode={activeApp} />
            </div>
          </div>
        </div>

        <div className="app-copy">
          <div className="app-copy-top">
            <p className="lp-kicker light">Mobile Apps · iOS &amp; Android</p>
            <div
              className="app-role-switch"
              role="tablist"
              aria-label="Choose app preview"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeApp === 'passenger'}
                className={activeApp === 'passenger' ? 'is-active' : ''}
                onClick={() => setActiveApp('passenger')}
              >
                Passenger App
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeApp === 'driver'}
                className={activeApp === 'driver' ? 'is-active' : ''}
                onClick={() => setActiveApp('driver')}
              >
                Driver App
              </button>
            </div>
          </div>

          <h2>
            {copy.titleStart}
            <em>{copy.titleEm}</em>
          </h2>
          <p className="app-lead">{copy.lead}</p>

          <ul className="app-feature-list">
            {copy.features.map((feat) => (
              <li key={feat}>
                <CheckBadge /> {feat}
              </li>
            ))}
          </ul>

          <div className="app-actions">
            <AppStoreBadges app={activeApp} />
            <Link className="download-btn" href={copy.ctaHref}>
              {copy.ctaLabel}
              <span className="download-btn-arrow" aria-hidden>
                →
              </span>
            </Link>
          </div>
        </div>
      </div>

      <div className="app-qr-section">
        <div className="app-qr-header">
          <div>
            <h3>Scan to open on your phone</h3>
            <p>
              Separate direct download QR codes for Passenger and Driver on
              Android &amp; iOS.
            </p>
          </div>
          <span className="app-qr-pill">4 official app links</span>
        </div>

        <div className="app-qr-grid">
          {qrCards.map((card) => (
            <QrDownloadCard
              key={card.id}
              card={card}
              highlighted={card.app === activeApp}
              onPreview={() => setActiveApp(card.app)}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function QrDownloadCard({
  card,
  highlighted,
  onPreview,
}: {
  card: QrCardItem;
  highlighted: boolean;
  onPreview?: () => void;
}) {
  const fullLabel = `${card.appLabel} ${card.platformLabel}`;

  return (
    <div
      className={`app-qr-card${highlighted ? ' is-highlighted' : ''}`}
      onMouseEnter={onPreview}
    >
      <div className="app-qr-card-head">
        <span className={`app-qr-role role-${card.app}`}>{card.appLabel}</span>
        <span className="app-qr-platform">
          {card.platform === 'ios' ? <SmallAppleMark /> : <SmallPlayMark />}
          {card.platformLabel}
        </span>
      </div>

      {card.url ? (
        <a
          href={card.url}
          target="_blank"
          rel="noopener noreferrer"
          className="app-qr-frame"
          aria-label={`Scan QR code or click to download CAN-RIDE ${fullLabel} on ${card.storeName}`}
        >
          <QrCodeSvg
            value={card.url}
            size={112}
            label={`QR code for CAN-RIDE ${fullLabel}`}
          />
        </a>
      ) : (
        <div
          className="app-qr-frame is-soon"
          role="img"
          aria-label={`CAN-RIDE ${fullLabel} on ${card.storeName} coming soon`}
        >
          {card.platform === 'ios' ? (
            <SmallAppleMark size={28} />
          ) : (
            <SmallPlayMark size={26} />
          )}
          <span className="qr-soon-badge">Coming soon</span>
          <small>{card.storeName} launching soon</small>
        </div>
      )}

      <div className="app-qr-card-foot">
        <strong>{fullLabel}</strong>
        {card.url ? (
          <a
            href={card.url}
            target="_blank"
            rel="noopener noreferrer"
            className="app-qr-link"
          >
            {card.storeName} ↗
          </a>
        ) : (
          <span className="app-qr-soon-text">{card.storeName} soon</span>
        )}
      </div>
    </div>
  );
}

function CheckBadge() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
      <circle cx="8" cy="8" r="8" fill="#e50000" />
      <path
        d="M4.6 8.2 7 10.6l4.6-5"
        fill="none"
        stroke="#fff"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SmallAppleMark({ size = 14 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden>
      <path
        fill="currentColor"
        d="M16.7 12.6c0-2.2 1.8-3.3 1.9-3.4-1-1.5-2.6-1.7-3.2-1.7-1.4-.1-2.6.8-3.3.8-.7 0-1.7-.8-2.9-.8-1.5 0-2.8.9-3.6 2.2-1.5 2.7-.4 6.6 1.1 8.8.7 1 1.6 2.2 2.7 2.2 1.1 0 1.5-.7 2.8-.7s1.7.7 2.8.7c1.2 0 1.9-1 2.6-2 .8-1.2 1.1-2.3 1.1-2.4-.1 0-2.1-.8-2.1-3.7zm-2-6.5c.6-.7 1-1.7.9-2.7-.9.1-1.9.6-2.5 1.3-.6.6-1.1 1.6-1 2.6 1 .1 1.9-.5 2.6-1.2z"
      />
    </svg>
  );
}

function SmallPlayMark({ size = 14 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden>
      <path fill="#34A853" d="M3.2 21.1 12.6 12 3.2 2.9v18.2z" />
      <path fill="#4285F4" d="m12.6 12 2.4-2.4 5.6 3.2c.6.4.6 1.2 0 1.5l-5.6 3.2L12.6 12z" />
      <path fill="#FBBC04" d="M3.2 21.1c.3.5.9.6 1.5.3L15 15.1 12.6 12 3.2 21.1z" />
      <path fill="#EA4335" d="M15 8.9 4.7 2.6C4.1 2.3 3.5 2.4 3.2 2.9L12.6 12 15 8.9z" />
    </svg>
  );
}
