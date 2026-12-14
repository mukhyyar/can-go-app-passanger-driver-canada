import {
  isCapturedPaymentStatus,
  resolveRideEconomics,
} from './finance-math.util';

describe('finance-math.util', () => {
  describe('isCapturedPaymentStatus', () => {
    it('returns true for succeeded, captured, refunded, and partially_refunded', () => {
      expect(isCapturedPaymentStatus('succeeded')).toBe(true);
      expect(isCapturedPaymentStatus('captured')).toBe(true);
      expect(isCapturedPaymentStatus('refunded')).toBe(true);
      expect(isCapturedPaymentStatus('partially_refunded')).toBe(true);
    });

    it('returns false for uncaptured or failed statuses', () => {
      expect(isCapturedPaymentStatus('pending')).toBe(false);
      expect(isCapturedPaymentStatus('failed')).toBe(false);
      expect(isCapturedPaymentStatus('canceled')).toBe(false);
      expect(isCapturedPaymentStatus('requires_payment_method')).toBe(false);
      expect(isCapturedPaymentStatus(null)).toBe(false);
      expect(isCapturedPaymentStatus(undefined)).toBe(false);
    });
  });

  describe('resolveRideEconomics', () => {
    it('prefers persisted RideFinancial over priceSnapshot', () => {
      const eco = resolveRideEconomics({
        priceSnapshot: {
          subtotal: 100,
          platformFee: 20,
          driverEarning: 80,
        },
        financial: {
          rideFare: 220,
          marketplaceFee: 44,
          passengerTotalCharged: 249,
          driverCommission: 44,
          driverCommissionRate: 0.2,
          driverNetEarning: 176,
          taxes: 0,
          tipAmount: 0,
          canRideGrossRevenue: 73,
          stripeProcessingFee: 7.52,
          canRideNetRevenue: 65.48,
        },
      });

      expect(eco.source).toBe('ride_financial');
      expect(eco.model).toBe('financial_record');
      expect(eco.grossFare).toBe(220);
      expect(eco.marketplaceFee).toBe(44);
      expect(eco.driverCommission).toBe(44);
      expect(eco.discounts).toBe(15);
      expect(eco.driverNetFare).toBe(176);
      expect(eco.driverNetTotal).toBe(176);
      expect(eco.canRideGrossRevenue).toBe(73);
      expect(eco.gatewayFee).toBe(7.52);
      expect(eco.gatewayFeeRecorded).toBe(true);
      expect(eco.canRideNetRevenue).toBe(65.48);
    });

    it('resolves Gen 3 dual-20% priceSnapshot fallback with discounts and tips', () => {
      const eco = resolveRideEconomics({
        priceSnapshot: {
          bidAmount: 100,
          subtotal: 100,
          platformFee: 20,
          marketplaceFee: 20,
          driverCommission: 20,
          driverEarning: 90, // 80 net + 10 tip
          tipAmount: 10,
          taxAmount: 13,
          enquiryDiscountAmount: 5,
          passengerTotal: 138,
          canRideGrossRevenue: 35,
        },
      });

      expect(eco.source).toBe('price_snapshot');
      expect(eco.model).toBe('dual_fee');
      expect(eco.grossFare).toBe(100);
      expect(eco.marketplaceFee).toBe(20);
      expect(eco.driverCommission).toBe(20);
      expect(eco.discounts).toBe(5);
      expect(eco.tipAmount).toBe(10);
      expect(eco.driverNetFare).toBe(80);
      expect(eco.driverNetTotal).toBe(90);
      expect(eco.canRideGrossRevenue).toBe(35);
      expect(eco.gatewayFeeRecorded).toBe(false);
    });

    it('resolves Gen 2 single-fee snapshot WITHOUT double-counting platformFee', () => {
      const eco = resolveRideEconomics({
        priceSnapshot: {
          bidAmount: 100,
          platformFee: 20,
          driverEarning: 80,
          passengerTotal: 100,
        },
      });

      expect(eco.model).toBe('single_fee');
      expect(eco.grossFare).toBe(100);
      expect(eco.driverCommission).toBe(20);
      expect(eco.marketplaceFee).toBe(0);
      expect(eco.driverNetFare).toBe(80);
      expect(eco.canRideGrossRevenue).toBe(20);
    });

    it('resolves Gen 1 legacy markup snapshot with 0 driver commission when driverEarning equals bidAmount', () => {
      const eco = resolveRideEconomics({
        priceSnapshot: {
          bidAmount: 1000,
          platformFee: 200,
          driverEarning: 1000,
          passengerTotal: 1200,
        },
      });

      expect(eco.model).toBe('legacy_markup');
      expect(eco.grossFare).toBe(1000);
      expect(eco.driverCommission).toBe(0);
      expect(eco.marketplaceFee).toBe(200);
      expect(eco.driverNetFare).toBe(1000);
      expect(eco.canRideGrossRevenue).toBe(200);
    });
  });
});
