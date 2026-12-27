'use client';

import Link from 'next/link';
import { useState } from 'react';
import { AppPhoneMock, type AppMockMode } from './app-phone-mock';
import { AppQrCodes } from './app-qr-codes';
import { AppStoreBadges } from './app-store-badges';

const APP_COPY: Record<
  AppMockMode,
  {
    titleStart: string;
    titleEm: string;
    lead: string;
    features: string[];
    ctaHref: string;
    ctaLabel: string;
  }
> = {
  passenger: {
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

  if (variant === 'driver') {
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
          <div className="app-actions" style={{ marginBottom: 0 }}>
            <AppStoreBadges app="driver" />
          </div>
          <AppQrCodes app="driver" />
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

          <div className="app-actions" style={{ marginBottom: 0 }}>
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

      <div className="app-qr-panel">
        <h3>Scan to download</h3>
        <AppQrCodes />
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
