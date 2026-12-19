/**
 * Driver commission (the share deducted from the driver's bid).
 * Separate from the passenger marketplace fee, which stays at 20%.
 */
export const DEFAULT_COMMISSION_PCT = 20;
export const MAX_COMMISSION_PCT = 50;

/** Rate for pricing a new bid, from the fare-rule percentage. */
export function commissionRate(pct: unknown): number {
  const n = pct == null || pct === '' ? NaN : Number(pct);
  const valid = Number.isFinite(n) && n >= 0 && n <= MAX_COMMISSION_PCT;
  return (valid ? n : DEFAULT_COMMISSION_PCT) / 100;
}

/**
 * Commission already frozen on a priced snapshot. Snapshots without one were
 * charged the default, so later fare-rule edits never rewrite them.
 */
export function frozenCommission(snap: unknown, ridePrice: number): number {
  const stored = (snap as { driverCommission?: unknown } | null | undefined)
    ?.driverCommission;
  const n = stored == null || stored === '' ? NaN : Number(stored);
  const value = Number.isFinite(n)
    ? n
    : ridePrice * (DEFAULT_COMMISSION_PCT / 100);
  return Math.round(value * 100) / 100;
}
