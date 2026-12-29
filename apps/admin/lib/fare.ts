/** Fare-rule helpers mirroring the backend quote and bid math. */
import { humanize } from './format';

export type FareRow = Record<string, unknown>;

export const DEFAULT_COMMISSION_PCT = 20;
export const MAX_COMMISSION_PCT = 50;
/** Fixed passenger marketplace fee; the mobile apps show this value. */
export const MARKETPLACE_FEE_PCT = 20;

export type FareField = 'baseFare' | 'perKm' | 'perMinute' | 'perHour' | 'minFare';

/** Services the mobile apps can book, and the rates each one actually uses. */
export const BOOKABLE_SERVICES = [
  { value: 'RIDE', label: 'Ride' },
  { value: 'PER_HOUR', label: 'Hourly' },
  { value: 'DELIVERY', label: 'Delivery' },
];

const SERVICE_FIELDS: Record<string, FareField[]> = {
  RIDE: ['baseFare', 'perKm', 'perMinute', 'minFare'],
  DELIVERY: ['baseFare', 'perKm', 'perMinute', 'minFare'],
  PER_HOUR: ['perHour', 'minFare'],
};

export function serviceLabel(value: string) {
  return BOOKABLE_SERVICES.find((s) => s.value === value)?.label ?? humanize(value);
}

export function usesField(serviceType: string, field: FareField) {
  return (SERVICE_FIELDS[serviceType] ?? []).includes(field);
}

/** The apps show each category's "from" price here, and it is the minimum fare. */
export function usesFromPrice(serviceType: string) {
  return serviceType === 'RIDE' || serviceType === 'PER_HOUR';
}

export function payloadFromRow(row: FareRow) {
  const num = (v: unknown, fallback = 0) =>
    v == null ? fallback : String(v).trim() === '' ? NaN : Number(v);
  return {
    serviceType: String(row.serviceType ?? 'RIDE'),
    vehicleClass: String(row.vehicleClass ?? '*'),
    currency: String(row.currency ?? 'CAD'),
    baseFare: num(row.baseFare),
    perKm: num(row.perKm),
    perMinute: num(row.perMinute),
    perHour: num(row.perHour),
    minFare: num(row.minFare),
    minBidMultiplier: num(row.minBidMultiplier, 0.8),
    maxBidMultiplier: num(row.maxBidMultiplier, 1.5),
    platformCommissionPct: num(row.platformCommissionPct, DEFAULT_COMMISSION_PCT),
    taxPct: num(row.taxPct),
    isActive: row.isActive !== false && row.isActive !== 'false',
  };
}

export type FarePayload = ReturnType<typeof payloadFromRow>;

export function validateFare(p: FarePayload): string | null {
  const within = (n: number, min: number, max: number) =>
    Number.isFinite(n) && n >= min && n <= max;
  const rates: [string, number][] = [
    ['Base fare', p.baseFare],
    ['Per km', p.perKm],
    ['Per minute', p.perMinute],
    ['Per hour', p.perHour],
    ['Minimum fare', p.minFare],
  ];
  for (const [label, n] of rates) {
    if (!within(n, 0, Infinity)) return `${label} must be a number, zero or more`;
  }
  if (!within(p.minBidMultiplier, 0.1, 10) || !within(p.maxBidMultiplier, 0.1, 10)) {
    return 'Bid multipliers must be between 0.1 and 10';
  }
  if (p.minBidMultiplier > p.maxBidMultiplier) {
    return 'Minimum bid multiplier cannot exceed the maximum';
  }
  if (!within(p.platformCommissionPct, 0, MAX_COMMISSION_PCT)) {
    return `Commission must be between 0 and ${MAX_COMMISSION_PCT}%`;
  }
  if (!within(p.taxPct, 0, 30)) return 'Tax must be between 0 and 30%';
  return null;
}

/** Confirmation text shown before a rule goes live. */
export function confirmMessage(p: FarePayload) {
  const lines = [
    `Apply this ${serviceLabel(p.serviceType)} fare rule (class ${p.vehicleClass}) to new requests?`,
  ];
  if (p.platformCommissionPct !== DEFAULT_COMMISSION_PCT) {
    lines.push(
      `Driver commission is ${p.platformCommissionPct}%. Driver app versions before 1.0.2 still show ` +
        `${DEFAULT_COMMISSION_PCT}% before a bid, so those drivers see a different amount from what ` +
        'they are paid until they update.',
    );
  }
  if (!p.isActive) lines.push('The rule will be INACTIVE.');
  return lines.join('\n\n');
}

export function previewFare(
  p: FarePayload,
  trip: { km: number; minutes: number; hours: number },
) {
  const round2 = (n: number) => Math.round(n * 100) / 100;
  let raw = p.baseFare;
  if (p.serviceType === 'RIDE' || p.serviceType === 'DELIVERY') {
    raw = p.baseFare + trip.km * p.perKm + trip.minutes * p.perMinute;
  } else if (p.serviceType === 'PER_HOUR') {
    raw = Math.max(1, trip.hours) * p.perHour;
  }
  const guidance = Math.max(p.minFare, round2(raw));
  const minimumApplies = p.minFare > round2(raw);
  const fee = round2(guidance * (MARKETPLACE_FEE_PCT / 100));
  const tax = round2(guidance * (p.taxPct / 100));
  const commission = round2(guidance * (p.platformCommissionPct / 100));
  return {
    guidance,
    fromRates: round2(raw),
    minimumApplies,
    minBid: round2(guidance * p.minBidMultiplier),
    maxBid: round2(guidance * p.maxBidMultiplier),
    fee,
    tax,
    passengerTotal: round2(guidance + fee + tax),
    commission,
    driverEarning: round2(guidance - commission),
  };
}
