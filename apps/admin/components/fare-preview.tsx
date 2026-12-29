'use client';

import { useState } from 'react';
import { money } from './ui';
import { FarePayload, previewFare, validateFare } from '../lib/fare';

export function FarePreview({ rule }: { rule: FarePayload }) {
  const [trip, setTrip] = useState({ km: '10', minutes: '20', hours: '2' });
  const error = validateFare(rule);
  const byDistance = rule.serviceType === 'RIDE' || rule.serviceType === 'DELIVERY';
  const byHour = rule.serviceType === 'PER_HOUR';
  const result = previewFare(rule, {
    km: Number(trip.km) || 0,
    minutes: Number(trip.minutes) || 0,
    hours: Number(trip.hours) || 0,
  });

  const input = (key: keyof typeof trip, label: string) => (
    <label className="row" style={{ gap: 6 }}>
      {label}
      <input
        className="field"
        style={{ width: 80, margin: 0 }}
        type="number"
        min={0}
        value={trip[key]}
        onChange={(e) => setTrip({ ...trip, [key]: e.target.value })}
      />
    </label>
  );

  return (
    <div className="panel" style={{ marginTop: 14 }}>
      <strong>Fare preview</strong>
      {error ? (
        <p className="error">{error}</p>
      ) : (
        <>
          <div className="row" style={{ flexWrap: 'wrap', gap: 14, margin: '10px 0' }}>
            {byDistance && input('km', 'Distance (km)')}
            {byDistance && input('minutes', 'Duration (min)')}
            {byHour && input('hours', 'Hours')}
          </div>
          <p style={{ margin: '4px 0' }}>
            Guidance <strong>{money(result.guidance, rule.currency)}</strong>, bids allowed{' '}
            {money(result.minBid, rule.currency)} to {money(result.maxBid, rule.currency)}
          </p>
          {result.minimumApplies && (
            <p style={{ margin: '4px 0', color: 'var(--brand)' }}>
              The rates above give {money(result.fromRates, rule.currency)}, but the minimum fare of{' '}
              {money(rule.minFare, rule.currency)} is used. Changing the rates has no effect on a trip
              this short.
            </p>
          )}
          <p style={{ margin: '4px 0' }}>
            At a bid equal to guidance: passenger pays{' '}
            <strong>{money(result.passengerTotal, rule.currency)}</strong> (fee{' '}
            {money(result.fee, rule.currency)}, tax {money(result.tax, rule.currency)}), driver earns{' '}
            <strong>{money(result.driverEarning, rule.currency)}</strong> (commission{' '}
            {money(result.commission, rule.currency)})
          </p>
          <p className="muted" style={{ margin: '4px 0', fontSize: 12 }}>
            Excludes VIP uplift, return-trip and enquiry discounts.
          </p>
        </>
      )}
    </div>
  );
}
