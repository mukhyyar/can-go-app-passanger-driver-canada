'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api';
import { humanize } from '../lib/format';
import { Chip, when } from './ui';
import {
  googleMapsApiKey,
  loadGoogleMaps,
  type GInfoWindow,
  type GMap,
  type GMapsNS,
  type GMarker,
} from '../lib/google-maps-loader';

type Person = { fullName: string; userId: string };
type RidePoint = {
  id: string;
  status: string;
  pickupAt: string;
  fromLat: number;
  fromLng: number;
  fromLabel: string;
  toLabel?: string | null;
  isTest: boolean;
  passenger: Person;
};

type MapData = {
  drivers: Array<{
    lat: number;
    lng: number;
    recordedAt: string;
    live: boolean;
    rideId: string | null;
    unregistered: boolean;
    driver: Person & { id: string; account: string; plate: string | null };
  }>;
  trips: Array<
    RidePoint & {
      lat: number;
      lng: number;
      live: boolean;
      recordedAt: string | null;
      position: 'DRIVER' | 'PICKUP';
      driverName: string | null;
    }
  >;
  waiting: RidePoint[];
  withoutLocation: number;
};

const KINDS = {
  live: { label: 'Driver, live', color: '#2ea44f' },
  seen: { label: 'Driver, last known place', color: '#8a8a8a' },
  passenger: { label: 'Passenger on a trip', color: '#e50000' },
  booked: { label: 'Booked, at pickup', color: '#7c3aed' },
  waiting: { label: 'Waiting for offers, at pickup', color: '#1d4ed8' },
} as const;

type Pin = {
  key: string;
  kind: keyof typeof KINDS;
  lat: number;
  lng: number;
  name: string;
  note: string;
  detail: string;
  test: boolean;
  href: string;
};

/** Southern Canada, where the service runs, coast to coast. */
const CANADA = { south: 42, west: -139, north: 61, east: -53 };

function inCanadaView(p: Pin) {
  return p.lat >= 41.6 && p.lat <= 84 && p.lng >= -142 && p.lng <= -52;
}

function ago(iso: string) {
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

function toPins(data: MapData): Pin[] {
  const pins: Pin[] = [];
  for (const t of data.trips) {
    const route = [t.fromLabel, t.toLabel].filter(Boolean).join(' → ');
    pins.push({
      key: `trip:${t.id}`,
      kind: t.status === 'BOOKED' ? 'booked' : 'passenger',
      lat: t.lat,
      lng: t.lng,
      name: t.passenger.fullName || 'Passenger',
      note:
        t.position === 'DRIVER' && t.recordedAt
          ? `In the car${t.driverName ? ` with ${t.driverName}` : ''} · ${ago(t.recordedAt)}`
          : `${t.status === 'BOOKED' ? 'Booked' : humanize(t.status)} · pickup ${when(t.pickupAt)}`,
      detail: route,
      test: t.isTest,
      href: `/rides/${t.id}`,
    });
  }
  for (const d of data.drivers) {
    pins.push({
      key: `driver:${d.driver.id}`,
      kind: d.live ? 'live' : 'seen',
      lat: d.lat,
      lng: d.lng,
      name: d.driver.fullName,
      note: `${d.rideId ? 'On a trip · ' : ''}${ago(d.recordedAt)}`,
      detail: [d.driver.plate, d.unregistered ? 'Registration / KYC not finished' : '']
        .filter(Boolean)
        .join(' · '),
      test: d.driver.account === 'TEST',
      href: `/users/${d.driver.userId}`,
    });
  }
  for (const w of data.waiting) {
    pins.push({
      key: `waiting:${w.id}`,
      kind: 'waiting',
      lat: w.fromLat,
      lng: w.fromLng,
      name: w.passenger.fullName || 'Passenger',
      note: `${humanize(w.status)} · pickup ${when(w.pickupAt)}`,
      detail: [w.fromLabel, w.toLabel].filter(Boolean).join(' → '),
      test: w.isTest,
      href: `/rides/${w.id}`,
    });
  }
  return pins.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
}

function infoContent(p: Pin) {
  const box = document.createElement('div');
  box.style.maxWidth = '240px';
  const add = (tag: string, text: string) => {
    if (!text) return;
    const el = document.createElement(tag);
    el.textContent = text;
    el.style.display = 'block';
    el.style.color = '#1c1c1c';
    box.appendChild(el);
  };
  add('strong', p.name);
  add('span', KINDS[p.kind].label);
  add('span', p.note);
  add('span', p.detail);
  return box;
}

export function FleetMap({
  title = 'Live fleet',
  compact = false,
}: {
  title?: string;
  compact?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const mapRef = useRef<GMap | null>(null);
  const infoRef = useRef<GInfoWindow | null>(null);
  const markers = useRef(new Map<string, GMarker>());
  const pinsRef = useRef(new Map<string, Pin>());
  const openKey = useRef<string | null>(null);
  const [data, setData] = useState<MapData | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);

  const showCanada = useCallback(() => {
    const g = window.google?.maps;
    if (!g || !mapRef.current) return;
    const b = new g.LatLngBounds();
    b.extend({ lat: CANADA.south, lng: CANADA.west });
    b.extend({ lat: CANADA.north, lng: CANADA.east });
    mapRef.current.fitBounds(b, 0);
  }, []);

  const openInfo = useCallback((key: string) => {
    const marker = markers.current.get(key);
    const pin = pinsRef.current.get(key);
    if (!marker || !pin || !mapRef.current || !infoRef.current) return;
    openKey.current = key;
    infoRef.current.setContent(infoContent(pin));
    infoRef.current.open({ map: mapRef.current, anchor: marker });
  }, []);

  const focus = useCallback(
    (pin: Pin) => {
      if (!mapRef.current) return;
      mapRef.current.setZoom(15);
      mapRef.current.panTo({ lat: pin.lat, lng: pin.lng });
      openInfo(pin.key);
      host.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    },
    [openInfo],
  );

  useEffect(() => {
    let cancelled = false;
    const placed = markers.current;

    function paint(g: GMapsNS, pins: Pin[]) {
      if (cancelled || !host.current) return;
      if (!mapRef.current) {
        mapRef.current = new g.Map(host.current, {
          center: { lat: 53, lng: -96 },
          zoom: 4,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: true,
        });
        infoRef.current = new g.InfoWindow();
        infoRef.current.addListener('closeclick', () => {
          openKey.current = null;
        });
        showCanada();
      }
      // Markers are moved, not redrawn, and the view stays where the user left it.
      pinsRef.current = new Map(pins.map((p) => [p.key, p]));
      for (const [key, marker] of placed) {
        if (pinsRef.current.has(key)) continue;
        marker.setMap(null);
        placed.delete(key);
        if (openKey.current === key) {
          infoRef.current?.close();
          openKey.current = null;
        }
      }
      for (const p of pins) {
        const position = { lat: p.lat, lng: p.lng };
        const driver = p.kind === 'live' || p.kind === 'seen';
        const options = {
          position,
          title: `${p.name} · ${p.note}`,
          zIndex: p.kind === 'passenger' ? 3 : driver ? 2 : 1,
          icon: {
            path: g.SymbolPath.CIRCLE,
            // Smaller than the driver, so both show when they share a spot.
            scale: driver ? 9 : 5,
            fillColor: KINDS[p.kind].color,
            fillOpacity: 1,
            strokeColor: '#ffffff',
            strokeWeight: 2,
          },
        };
        const existing = placed.get(p.key);
        if (existing) {
          existing.setOptions(options);
        } else {
          const marker = new g.Marker({ ...options, map: mapRef.current });
          marker.addListener('click', () => openInfo(p.key));
          placed.set(p.key, marker);
        }
      }
      const open = openKey.current && pinsRef.current.get(openKey.current);
      if (open) infoRef.current?.setContent(infoContent(open));
    }

    async function tick() {
      try {
        const payload = await api<MapData>('/admin/ops/map');
        if (cancelled) return;
        setData(payload);
        setStale(false);
        if (!googleMapsApiKey()) {
          setMapError('Set NEXT_PUBLIC_GOOGLE_MAPS_API_KEY for Google Maps');
          return;
        }
        const g = await loadGoogleMaps();
        if (cancelled) return;
        if (!g) {
          setMapError('Failed to load Google Maps');
          return;
        }
        setMapError(null);
        paint(g, toPins(payload));
      } catch {
        if (!cancelled) setStale(true);
      }
    }

    void tick();
    const timer = setInterval(() => void tick(), 10000);
    return () => {
      cancelled = true;
      clearInterval(timer);
      for (const m of placed.values()) m.setMap(null);
      placed.clear();
      mapRef.current = null;
      infoRef.current = null;
      openKey.current = null;
    };
  }, [openInfo, showCanada]);

  const pins = useMemo(() => (data ? toPins(data) : []), [data]);
  const count = (k: Pin['kind']) => pins.filter((p) => p.kind === k).length;
  const outside = pins.filter((p) => !inCanadaView(p)).length;

  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <div>
          {title && (
            <h2 className="page-title" style={{ fontSize: compact ? 18 : 28 }}>
              {title}
            </h2>
          )}
          <p className="muted">
            {data
              ? `${count('live')} live · ${count('seen')} last known · ${count('passenger')} on a trip · ${count('booked')} booked · ${count('waiting')} waiting`
              : 'Loading…'}
          </p>
        </div>
        <button type="button" className="btn ghost sm" onClick={showCanada}>
          Zoom to Canada
        </button>
      </div>
      {stale && <p className="err">Could not refresh the map. Positions may be out of date.</p>}
      <div className={`map ${compact ? 'compact' : ''}`}>
        <div ref={host} className="gmaps-host" />
        {mapError ? (
          <div className="gmaps-empty">
            <p>{mapError}</p>
          </div>
        ) : null}
      </div>
      <div className="row" style={{ marginTop: 10, gap: 14, flexWrap: 'wrap', fontSize: 13 }}>
        {Object.values(KINDS).map((k) => (
          <span key={k.label} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span
              aria-hidden
              style={{ width: 10, height: 10, borderRadius: '50%', background: k.color }}
            />
            {k.label}
          </span>
        ))}
      </div>
      {!compact && data && (
        <>
          <p className="muted" style={{ fontSize: 13, margin: '10px 0' }}>
            {data.withoutLocation > 0 &&
              `${data.withoutLocation} drivers have not sent a location, so they are not on the map. `}
            {outside > 0 && `${outside} outside Canada: choose them in the list to see them. `}
            The driver app sends its location while a trip is open on screen.
          </p>
          <div className="panel" style={{ padding: 0, overflowX: 'auto' }}>
            <table className="data">
              <thead>
                <tr>
                  <th>Who</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>Details</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {pins.map((p) => (
                  <tr key={p.key}>
                    <td>
                      <strong>{p.name}</strong> {p.test && <Chip tone="info">Test</Chip>}
                    </td>
                    <td>{KINDS[p.kind].label}</td>
                    <td>{p.note}</td>
                    <td className="muted">{p.detail || '—'}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button type="button" className="btn ghost sm" onClick={() => focus(p)}>
                        Show on map
                      </button>{' '}
                      <Link className="btn ghost sm" href={p.href}>
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
                {pins.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted">
                      Nobody has sent a location yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
