'use client';

import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { serviceLabel } from '../lib/fare';
import { label } from '../lib/format';
import { when } from './ui';

const CHILD_SEATS = [
  ['infant', 'infant'],
  ['convertible', 'convertible'],
  ['booster', 'booster'],
] as const;

/** What the passenger asked for when booking. Lines without a value are left out. */
export function RideBookingDetails({ ride }: { ride: Record<string, unknown> }) {
  const [names, setNames] = useState<Record<string, string>>({});

  useEffect(() => {
    api<Array<{ id: string; name: string }>>('/marketplace/vehicle-categories')
      .then((rows) => setNames(Object.fromEntries(rows.map((r) => [r.id, r.name]))))
      .catch(() => undefined); // The category keys are shown instead.
  }, []);

  const isDelivery = ride.serviceType === 'DELIVERY';
  const price = (ride.priceSnapshot ?? {}) as { hours?: number; distanceKm?: number };
  const vehicles = ((ride.vehicleClassIds as string[]) ?? []).map((id) => names[id] ?? label(id));
  const childSeats = (ride.childSeatsJson ?? {}) as Record<string, number>;
  const seats = CHILD_SEATS.filter(([k]) => Number(childSeats[k]) > 0).map(([k, name]) => `${childSeats[k]} ${name}`);
  const minutes = (v: unknown) => (v == null ? null : `${v} min`);

  const lines: Array<[string, unknown]> = [
    ['Service', serviceLabel(String(ride.serviceType))],
    ['Pickup time', when(ride.pickupAt as string)],
    ['Hours booked', ride.serviceType === 'PER_HOUR' ? price.hours : null],
    ['Distance', ride.serviceType !== 'PER_HOUR' && price.distanceKm ? `${price.distanceKm} km` : null],
    ['Return trip', ride.isRoundTrip ? when(ride.returnAt as string) : null],
    ['Preferred vehicle', vehicles.length ? vehicles.join(', ') : 'Any'],
    ['Adults', isDelivery ? null : ride.adults],
    ['Child seats', seats.join(', ')],
    ['Flight', ride.flight],
    ['Name sign', ride.signage],
    ['Free waiting', minutes(ride.pickupWaitMin)],
    ['Promo code', ride.promoCode],
    [isDelivery ? 'Parcel details / note' : 'Note to the driver', ride.comment],
  ];

  return (
    <div className="panel" style={{ marginBottom: 12 }}>
      <h3>Booking details</h3>
      <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '6px 16px', margin: 0 }}>
        {lines
          .filter(([, value]) => value != null && value !== '')
          .map(([name, value]) => (
            <div key={name} style={{ display: 'contents' }}>
              <dt className="muted">{name}</dt>
              <dd style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{String(value)}</dd>
            </div>
          ))}
      </dl>
    </div>
  );
}
