/**
 * Promo codes reduce what the passenger pays. CAN-RIDE funds them: the bid,
 * the driver's commission and earnings are unaffected.
 */
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Discount for a bid, from the terms stored on the ride at creation. */
export function promoDiscountFor(
  promo: unknown,
  ridePrice: number,
  otherDiscounts = 0,
): number {
  const p = promo as
    | { percentOff?: number | null; amountOff?: number | null; discount?: unknown }
    | null
    | undefined;
  // Older rides carry `discount`: it was already taken off their guidance.
  if (!p || p.discount !== undefined) return 0;
  const raw =
    p.percentOff != null
      ? ridePrice * (Number(p.percentOff) / 100)
      : Number(p.amountOff ?? 0);
  // Never more than the ride fare, so the fee and tax are always collected.
  const cap = Math.max(0, ridePrice - otherDiscounts);
  return Number.isFinite(raw) ? round2(Math.min(Math.max(0, raw), cap)) : 0;
}

/** Discount already frozen on a priced snapshot; never recomputed. */
export function frozenPromoDiscount(snap: unknown): number {
  const n = Number(
    (snap as { promoDiscount?: unknown } | null | undefined)?.promoDiscount ?? 0,
  );
  return Number.isFinite(n) && n > 0 ? round2(n) : 0;
}
