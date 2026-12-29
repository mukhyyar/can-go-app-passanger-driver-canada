import { PrismaService } from '../prisma/prisma.service';
import { OfferPresentationService } from './offer-presentation.service';
import { PriceSnapshot, PricingService } from './pricing.service';
import { promoDiscountFor } from './promo.util';

jest.mock('../storage/storage.service', () => ({ StorageService: class {} }));

describe('promo codes', () => {
  const pricing = new PricingService({} as PrismaService);
  const presentation = Object.create(
    OfferPresentationService.prototype,
  ) as OfferPresentationService;
  const guidance = (extra: Record<string, unknown>) =>
    ({
      currency: 'CAD',
      serviceType: 'RIDE',
      vehicleClass: '*',
      guidanceAmount: 100,
      minBid: 80,
      maxBid: 250,
      taxPct: 0,
      platformCommissionPct: 20,
      ...extra,
    }) as PriceSnapshot;
  const promo = { code: 'SAVE10', percentOff: 10, amountOff: null };

  it('comes off the passenger total and not the driver earning', () => {
    const snap = pricing.freezeBid(guidance({ promo }), 100);
    expect(snap.promoDiscount).toBe(10);
    expect(snap.passengerTotal).toBe(110);
    expect(snap.driverEarning).toBe(80);
    expect(snap.canRideGrossRevenue).toBe(30);

    const shown = presentation.priceBreakdown(snap)!;
    expect(shown.total).toBe(110);
    expect(shown.originalTotal).toBe(120);
    expect(shown.discount).toBe(10);
    expect(shown.includesNote).toBe('Promo code: -$10.00');
  });

  it('stays correct in the app when a return discount also applies', () => {
    const snap = pricing.freezeBid(guidance({ promo, isRoundTrip: true }), 200);
    expect(snap.passengerTotal).toBe(205); // 240 - 15 return - 20 promo
    const shown = presentation.priceBreakdown(snap)!;
    expect(shown.total).toBe(205);
    // The passenger app computes originalTotal - (return + enquiry).
    expect(shown.originalTotal - shown.returnDiscountAmount).toBe(205);
  });

  it('takes a fixed amount off as dollars, not as a percentage', () => {
    const total = (terms: Record<string, unknown>) =>
      pricing.freezeBid(
        guidance({ minBid: 10, promo: terms, enquiryDiscountPct: 5 }),
        50,
      ).passengerTotal;
    // 50 + 10 fee - 2.50 enquiry, then 10% (5.00) or $10.00.
    expect(total({ percentOff: 10, amountOff: null })).toBe(52.5);
    expect(total({ percentOff: null, amountOff: 10 })).toBe(47.5);
  });

  it('is capped at the ride fare', () => {
    expect(promoDiscountFor({ amountOff: 500 }, 100)).toBe(100);
    expect(promoDiscountFor({ percentOff: 100 }, 100, 15)).toBe(85);
  });

  it('does not discount older rides a second time', () => {
    const old = { code: 'OLD', percentOff: 10, discount: 10 };
    expect(pricing.freezeBid(guidance({ promo: old }), 100).passengerTotal).toBe(
      120,
    );
  });
});
