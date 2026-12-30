'use client';

import { useEffect, useRef, useState } from 'react';
import { googleMapsApiKey, loadGoogleMaps, type GMap, type GOverlay } from '../../lib/google-maps-loader';
import type { PlaceRow } from './places';

const TORONTO = { lat: 43.75, lng: -79.45 };
/** The map opens on the places that hold this share of the bookings, so one far trip does not zoom it out. */
const IN_VIEW = 0.8;

/** Places shaded by bookings: the darker, the more. */
export function PlaceMap({ rows, onSelect }: { rows: PlaceRow[]; onSelect: (id: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const mapRef = useRef<GMap | null>(null);
  const select = useRef(onSelect);
  select.current = onSelect;
  const [error, setError] = useState<string | null>(null);
  const [hover, setHover] = useState<PlaceRow | null>(null);

  useEffect(() => {
    let cancelled = false;
    const drawn: GOverlay[] = [];
    setHover(null);

    (async () => {
      if (!googleMapsApiKey()) return setError('The map needs a Google Maps key. The list below has the same numbers.');
      const g = await loadGoogleMaps();
      if (cancelled || !host.current) return;
      if (!g) return setError('The map could not load. The list below has the same numbers.');
      mapRef.current ??= new g.Map(host.current, {
        center: TORONTO,
        zoom: 9,
        mapTypeControl: false,
        streetViewControl: false,
      });
      const map = mapRef.current;
      const shown = rows.filter((r) => r.border.length);
      const max = Math.max(1, ...shown.map((r) => r.bookings));
      const total = shown.reduce((sum, r) => sum + r.bookings, 0);
      const bounds = new g.LatLngBounds();
      let covered = 0;
      for (const row of shown) {
        const fillOpacity = 0.12 + 0.63 * (row.bookings / max);
        const shape = new g.Polygon({
          map,
          paths: row.border.map((ring) => ring.map(([lng, lat]) => ({ lat, lng }))),
          fillColor: '#e50000',
          fillOpacity,
          strokeColor: '#b40000',
          strokeWeight: 1,
        });
        shape.addListener('mouseover', () => {
          shape.setOptions({ strokeWeight: 3 });
          setHover(row);
        });
        shape.addListener('mouseout', () => {
          shape.setOptions({ strokeWeight: 1 });
          setHover(null);
        });
        shape.addListener('click', () => select.current(row.id));
        drawn.push(shape);
        if (covered < total * IN_VIEW) {
          for (const [lng, lat] of row.border.flat()) bounds.extend({ lat, lng });
        }
        covered += row.bookings;
      }
      if (shown.length) map.fitBounds(bounds, 20);
      setError(null);
    })();

    return () => {
      cancelled = true;
      for (const o of drawn) o.setMap(null);
    };
  }, [rows]);

  return (
    <div className="map place-map">
      <div ref={host} className="gmaps-host" style={{ height: '100%' }} />
      {error && <p className="radar-empty">{error}</p>}
      {hover && (
        <div className="place-map-tip">
          <strong>{hover.bookings.toLocaleString()}</strong> bookings · {hover.name}
          <div className="muted">
            {hover.newCustomers.toLocaleString()} new {hover.newCustomers === 1 ? 'customer' : 'customers'}
          </div>
        </div>
      )}
    </div>
  );
}
