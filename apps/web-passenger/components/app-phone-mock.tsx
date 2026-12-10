'use client';

import { useEffect, useState } from 'react';

export type AppMockMode = 'passenger' | 'driver';

type MockSlide = {
  id: string;
  label: string;
  src: string;
  alt: string;
};

const SLIDES_BY_MODE: Record<AppMockMode, readonly MockSlide[]> = {
  passenger: [
    {
      id: 'book',
      label: 'Book',
      src: '/mockups/passenger-book.webp',
      alt: 'CAN-RIDE Passenger app showing Toronto Pearson pickup, live map route, and Get offers button',
    },
    {
      id: 'vehicles',
      label: 'Vehicles',
      src: '/mockups/passenger-vehicles.webp',
      alt: 'CAN-RIDE Passenger app showing Economy, Comfort, and SUV XL vehicle selection and trip options',
    },
    {
      id: 'hourly',
      label: 'Hourly',
      src: '/mockups/passenger-hourly.webp',
      alt: 'CAN-RIDE Passenger app showing Per Hour chauffeur booking screen',
    },
    {
      id: 'track',
      label: 'Live Track',
      src: '/mockups/passenger-track.webp',
      alt: 'CAN-RIDE Passenger app showing real-time ride request and offer tracking',
    },
  ],
  driver: [
    {
      id: 'requests',
      label: 'Requests',
      src: '/mockups/driver-requests.webp',
      alt: 'CAN-RIDE Driver app showing live ride requests across Toronto and Calgary with Offer price',
    },
    {
      id: 'airport',
      label: 'Vehicles',
      src: '/mockups/driver-airport.webp',
      alt: 'CAN-RIDE Driver app showing airport transfer request and vehicle class matching',
    },
    {
      id: 'calendar',
      label: 'Calendar',
      src: '/mockups/driver-calendar.webp',
      alt: 'CAN-RIDE Driver app showing monthly trip calendar and day-off scheduling',
    },
    {
      id: 'earnings',
      label: 'Earnings',
      src: '/mockups/driver-earnings.webp',
      alt: 'CAN-RIDE Driver app showing completed trips and CAD fare history',
    },
  ],
};

export function AppPhoneMock({ mode = 'passenger' }: { mode?: AppMockMode }) {
  const slides = SLIDES_BY_MODE[mode];
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    setIndex(0);
  }, [mode]);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduceMotion(mq.matches);
    const onChange = () => setReduceMotion(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (reduceMotion || paused) return;
    const id = window.setInterval(() => {
      setIndex((cur) => (cur + 1) % slides.length);
    }, 3800);
    return () => window.clearInterval(id);
  }, [reduceMotion, paused, slides.length]);

  return (
    <div
      className="phone-mock"
      aria-label={mode === 'driver' ? 'CAN-RIDE Driver app preview' : 'CAN-RIDE Passenger app preview'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      <div className="phone-mock-glow" aria-hidden />
      <div className="phone-mock-device">
        <span className="phone-btn-side phone-btn-vol1" aria-hidden />
        <span className="phone-btn-side phone-btn-vol2" aria-hidden />
        <span className="phone-btn-side phone-btn-power" aria-hidden />

        <div className="phone-mock-bezel">
          <div className="phone-mock-screen">
            <div className="phone-status">
              <span className="phone-status-time">9:41</span>
              <div className="phone-mock-island" aria-hidden>
                <span className="phone-island-lens" />
              </div>
              <span className="phone-status-icons" aria-hidden>
                <svg viewBox="0 0 16 10" width="13" height="8" fill="currentColor">
                  <rect x="0" y="7" width="2.6" height="3" rx="0.6" />
                  <rect x="4" y="5" width="2.6" height="5" rx="0.6" />
                  <rect x="8" y="2.5" width="2.6" height="7.5" rx="0.6" />
                  <rect x="12" y="0" width="2.6" height="10" rx="0.6" />
                </svg>
                <svg viewBox="0 0 22 11" width="18" height="9" fill="none">
                  <rect x="0.75" y="0.75" width="18" height="9.5" rx="2.5" stroke="currentColor" strokeWidth="1.4" opacity="0.45" />
                  <rect x="2.2" y="2.2" width="15" height="6.6" rx="1.2" fill="currentColor" />
                  <path d="M20.2 3.8v3.4c.7-.2 1.2-.9 1.2-1.7s-.5-1.5-1.2-1.7z" fill="currentColor" opacity="0.5" />
                </svg>
              </span>
            </div>

            <div className="phone-slides">
              {slides.map((slide, i) => (
                <figure
                  key={`${mode}-${slide.id}`}
                  className={`phone-slide${i === index ? ' is-active' : ''}`}
                >
                  <img
                    src={slide.src}
                    alt={slide.alt}
                    width={540}
                    height={1100}
                    loading={i === 0 ? 'eager' : 'lazy'}
                    draggable={false}
                  />
                </figure>
              ))}
            </div>

            <div className="phone-home-bar" aria-hidden />
          </div>
        </div>
      </div>

      <div className="phone-mock-tabs" role="tablist" aria-label="App preview screens">
        {slides.map((s, i) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={index === i}
            className={index === i ? 'is-active' : ''}
            onClick={() => setIndex(i)}
          >
            {s.label}
          </button>
        ))}
      </div>
    </div>
  );
}
