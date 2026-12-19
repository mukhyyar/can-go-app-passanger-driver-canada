import { frozenPromoDiscount } from '../marketplace/promo.util';
import { asNum } from './admin.util';

export type RideFinancialLike = {
  rideFare?: unknown;
  marketplaceFee?: unknown;
  passengerTotalCharged?: unknown;
  driverCommission?: unknown;
  driverCommissionRate?: unknown;
  driverNetEarning?: unknown;
  stripeProcessingFee?: unknown;
  taxes?: unknown;
  taxJurisdiction?: string | null;
  tipAmount?: unknown;
  refundAmount?: unknown;
  refundReason?: string | null;
  canRideGrossRevenue?: unknown;
  canRideNetRevenue?: unknown;
  driverPayoutStatus?: string | null;
};

export type RideEconomics = {
  grossFare: number;
  marketplaceFee: number;
  driverCommission: number;
  driverCommissionRate: number;
  discounts: number;
  taxes: number;
  tipAmount: number;
  driverNetFare: number;
  driverNetTotal: number;
  passengerTotal: number;
  canRideGrossRevenue: number;
  gatewayFee: number;
  gatewayFeeRecorded: boolean;
  canRideNetRevenue: number;
  source: 'ride_financial' | 'price_snapshot';
  model: 'dual_fee' | 'single_fee' | 'legacy_markup' | 'financial_record';
};

export function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

/**
 * Matches all payment states where funds were captured by Stripe, including
 * payments later transitioned to `refunded` or `partially_refunded`.
 */
export function isCapturedPaymentStatus(status?: string | null): boolean {
  if (!status) return false;
  return /^(succeeded|captured|partially_refunded|refunded)$/i.test(
    status.trim(),
  ) || /succeed|captur|refund/i.test(status);
}

function nullableNum(snap: Record<string, unknown>, key: string): number | null {
  const v = snap[key];
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const parsed = asNum(v);
  if (parsed === 0 && v !== 0 && v !== '0' && v !== '0.0' && v !== '0.00') {
    const check = parseFloat(String(v));
    return Number.isFinite(check) ? check : null;
  }
  return parsed;
}

/**
 * Resolves consistent CAN-RIDE ride economics across Overview, Commission,
 * Reconciliation, Payments, and Driver Earnings.
 */
export function resolveRideEconomics(input: {
  priceSnapshot?: unknown;
  financial?: Partial<RideFinancialLike> | null;
}): RideEconomics {
  const fin = input.financial;
  if (fin && asNum(fin.rideFare) > 0) {
    const grossFare = round2(asNum(fin.rideFare));
    const marketplaceFee = round2(asNum(fin.marketplaceFee));
    const driverCommission = round2(asNum(fin.driverCommission));
    const driverCommissionRate =
      fin.driverCommissionRate != null
        ? asNum(fin.driverCommissionRate)
        : grossFare > 0
          ? round2((driverCommission / grossFare) * 100) / 100
          : 0;
    const taxes = round2(asNum(fin.taxes));
    const tipAmount = round2(asNum(fin.tipAmount));
    const passengerTotal = round2(asNum(fin.passengerTotalCharged));
    const discounts = round2(
      Math.max(0, grossFare + marketplaceFee + taxes + tipAmount - passengerTotal),
    );
    const driverNetFare = round2(Math.max(0, grossFare - driverCommission));
    const recordedDriverNet = asNum(fin.driverNetEarning);
    const driverNetTotal = round2(
      recordedDriverNet > 0 ? recordedDriverNet : driverNetFare + tipAmount,
    );
    const canRideGrossRevenue = round2(
      fin.canRideGrossRevenue != null && asNum(fin.canRideGrossRevenue) >= 0
        ? asNum(fin.canRideGrossRevenue)
        : Math.max(0, marketplaceFee + driverCommission - discounts),
    );
    const gatewayFeeRecorded = fin.stripeProcessingFee != null;
    const gatewayFee = round2(asNum(fin.stripeProcessingFee));
    const canRideNetRevenue = round2(
      fin.canRideNetRevenue != null
        ? asNum(fin.canRideNetRevenue)
        : canRideGrossRevenue - gatewayFee,
    );

    return {
      grossFare,
      marketplaceFee,
      driverCommission,
      driverCommissionRate,
      discounts,
      taxes,
      tipAmount,
      driverNetFare,
      driverNetTotal,
      passengerTotal,
      canRideGrossRevenue,
      gatewayFee,
      gatewayFeeRecorded,
      canRideNetRevenue,
      source: 'ride_financial',
      model: 'financial_record',
    };
  }

  const snap =
    input.priceSnapshot &&
    typeof input.priceSnapshot === 'object' &&
    !Array.isArray(input.priceSnapshot)
      ? (input.priceSnapshot as Record<string, unknown>)
      : {};

  const tipAmount = round2(
    Math.max(0, nullableNum(snap, 'tipAmount') ?? nullableNum(snap, 'tip') ?? 0),
  );
  const taxes = round2(
    Math.max(0, nullableNum(snap, 'taxAmount') ?? nullableNum(snap, 'tax') ?? 0),
  );
  const returnPrice = nullableNum(snap, 'returnPrice') ?? 0;
  const returnDisc = round2(
    Math.max(
      0,
      nullableNum(snap, 'returnDiscountAmount') ??
        (returnPrice > 0 ? returnPrice * 0.15 : 0),
    ),
  );
  const enquiryDisc = round2(
    Math.max(0, nullableNum(snap, 'enquiryDiscountAmount') ?? 0),
  );
  const discounts = round2(
    returnDisc + enquiryDisc + frozenPromoDiscount(snap),
  );

  const rawBid = nullableNum(snap, 'bidAmount');
  const rawSub = nullableNum(snap, 'subtotal');
  const rawEarn = nullableNum(snap, 'driverEarning');
  const rawMkt = nullableNum(snap, 'marketplaceFee');
  const rawDrvComm = nullableNum(snap, 'driverCommission');
  const rawPlat = nullableNum(snap, 'platformFee');
  const rawCanGross = nullableNum(snap, 'canRideGrossRevenue');
  const rawTotal = nullableNum(snap, 'passengerTotal');

  let grossFare = 0;
  let marketplaceFee = 0;
  let driverCommission = 0;
  let driverNetFare = 0;
  let driverNetTotal = 0;
  let canRideGrossRevenue = 0;
  let passengerTotal = 0;
  let model: RideEconomics['model'] = 'dual_fee';

  if (rawDrvComm != null || rawMkt != null || rawCanGross != null) {
    // Gen 3 Dual-Fee (20% passenger marketplace fee + 20% driver commission)
    grossFare = round2(
      rawSub ??
        rawBid ??
        (rawEarn != null && rawDrvComm != null
          ? Math.max(0, rawEarn - tipAmount + rawDrvComm)
          : 0),
    );
    marketplaceFee = round2(Math.max(0, rawMkt ?? rawPlat ?? 0));
    driverCommission = round2(Math.max(0, rawDrvComm ?? 0));
    driverNetFare = round2(
      Math.max(
        0,
        rawEarn != null
          ? Math.max(0, rawEarn - tipAmount)
          : grossFare - driverCommission,
      ),
    );
    driverNetTotal = round2(driverNetFare + tipAmount);
    canRideGrossRevenue = round2(
      rawCanGross ?? Math.max(0, marketplaceFee + driverCommission - discounts),
    );
    passengerTotal = round2(
      rawTotal ??
        Math.max(0, grossFare + marketplaceFee + taxes + tipAmount - discounts),
    );
    model = 'dual_fee';
  } else if (
    rawBid != null &&
    rawBid > 0 &&
    rawEarn != null &&
    Math.abs(Math.max(0, rawEarn - tipAmount) - rawBid) <= 0.05
  ) {
    // Gen 1 Legacy Markup (driver earned 100% of bid; passenger paid platformFee markup)
    grossFare = round2(rawBid);
    driverCommission = 0;
    driverNetFare = round2(Math.max(0, rawEarn - tipAmount));
    driverNetTotal = round2(driverNetFare + tipAmount);
    passengerTotal = round2(
      rawTotal ??
        Math.max(0, grossFare + (rawPlat ?? 0) + taxes + tipAmount - discounts),
    );
    marketplaceFee = round2(
      Math.max(0, rawPlat ?? Math.max(0, passengerTotal - grossFare - taxes - tipAmount)),
    );
    canRideGrossRevenue = round2(Math.max(0, marketplaceFee - discounts));
    model = 'legacy_markup';
  } else {
    // Gen 2 Single-Fee (20% deducted from driver, no separate passenger marketplace fee)
    grossFare = round2(
      rawSub ??
        rawBid ??
        (rawEarn != null && rawPlat != null
          ? Math.max(0, rawEarn - tipAmount) + rawPlat
          : rawEarn != null
            ? Math.max(0, rawEarn - tipAmount)
            : 0),
    );
    driverNetFare = round2(
      Math.max(
        0,
        rawEarn != null
          ? Math.max(0, rawEarn - tipAmount)
          : Math.max(0, grossFare - (rawPlat ?? 0)),
      ),
    );
    driverCommission = round2(
      Math.max(0, rawPlat ?? Math.max(0, grossFare - driverNetFare)),
    );
    marketplaceFee = 0;
    driverNetTotal = round2(driverNetFare + tipAmount);
    canRideGrossRevenue = round2(Math.max(0, driverCommission - discounts));
    passengerTotal = round2(
      rawTotal ?? Math.max(0, grossFare + taxes + tipAmount - discounts),
    );
    model = 'single_fee';
  }

  const driverCommissionRate =
    grossFare > 0 ? round2((driverCommission / grossFare) * 10000) / 10000 : 0;

  return {
    grossFare,
    marketplaceFee,
    driverCommission,
    driverCommissionRate,
    discounts,
    taxes,
    tipAmount,
    driverNetFare,
    driverNetTotal,
    passengerTotal,
    canRideGrossRevenue,
    gatewayFee: 0,
    gatewayFeeRecorded: false,
    canRideNetRevenue: canRideGrossRevenue,
    source: 'price_snapshot',
    model,
  };
}
