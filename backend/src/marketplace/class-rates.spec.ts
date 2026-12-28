import {
  doubleForRoundTrip,
  guidanceForVehicle,
  limitsByVehicleClass,
  PricingService,
} from './pricing.service';

const rule = (vehicleClass: string, over = {}) => ({
  id: `rule-${vehicleClass}`,
  serviceType: 'RIDE',
  vehicleClass,
  currency: 'CAD',
  isActive: true,
  baseFare: 8,
  perKm: 1.4,
  perMinute: 0.25,
  perHour: 45,
  minFare: 12,
  minBidMultiplier: 0.8,
  maxBidMultiplier: 1.5,
  platformCommissionPct: 20,
  taxPct: 0,
  ...over,
});

const RULES = [
  rule('*'),
  rule('van', {
    baseFare: 14,
    perKm: 1.9,
    perMinute: 0.35,
    minFare: 20,
    platformCommissionPct: 15,
    taxPct: 5,
  }),
];
const CATEGORIES = [
  { slug: 'vc-economy', basePrice: 22 },
  { slug: 'vc-van', basePrice: 85 },
  { slug: 'vc-luxury', basePrice: 95 },
];

function setup() {
  const prisma = {
    fareRule: {
      findMany: jest.fn().mockResolvedValue(RULES),
      findFirst: jest.fn(({ where }) =>
        Promise.resolve(
          RULES.find((r) => r.vehicleClass === where.vehicleClass) ?? null,
        ),
      ),
    },
    catalogItem: {
      findMany: jest.fn().mockResolvedValue(CATEGORIES),
      findFirst: jest.fn(({ where }) =>
        Promise.resolve(CATEGORIES.find((c) => c.slug === where.slug) ?? null),
      ),
    },
  };
  return new PricingService(prisma as never);
}

const trip = (over = {}) => ({
  serviceType: 'RIDE',
  fromLat: 43.6,
  fromLng: -79.6,
  toLat: 43.7,
  toLng: -79.4,
  distanceKm: 100,
  durationMin: 60,
  vehicleClass: 'economy',
  ...over,
});

describe('rates per vehicle category', () => {
  const pricing = setup();

  it('applies the rule of the vehicle, not of the first category', async () => {
    const quote = await pricing.quoteRide(trip());
    // Economy uses the general rule: 8 + 140 + 15.
    expect(quote.guidanceAmount).toBe(163);
    const van = guidanceForVehicle(quote, 'van');
    // 14 + 190 + 21
    expect(van.guidanceAmount).toBe(225);
    expect(van.maxBid).toBe(337.5);

    const offer = pricing.freezeBid(van, 300);
    expect(offer.driverCommission).toBe(45);
    expect(offer.taxAmount).toBe(15);
    expect(offer).not.toHaveProperty('classRates');
    expect(() =>
      pricing.freezeBid(guidanceForVehicle(quote, 'economy'), 300),
    ).toThrow('Bid above maximum');
  });

  it('lists the limits and commission of every vehicle, old names included', async () => {
    const quote = await pricing.quoteRide(trip());
    const limits = limitsByVehicleClass(quote)!;
    const van = guidanceForVehicle(quote, 'van');
    expect(limits.van).toEqual({
      guidanceAmount: van.guidanceAmount,
      minBid: van.minBid,
      maxBid: van.maxBid,
      platformCommissionPct: van.platformCommissionPct,
    });
    expect(limits.minivan).toEqual(limits.van);
    expect(limits.sedan).toEqual(limits.economy);
  });

  it('uses the "from" price in the apps as the minimum fare', async () => {
    const quote = await pricing.quoteRide(
      trip({ distanceKm: 2, durationMin: 5 }),
    );
    expect(quote.guidanceAmount).toBe(22);
    expect(guidanceForVehicle(quote, 'van').guidanceAmount).toBe(85);
    expect(guidanceForVehicle(quote, 'luxury').minBid).toBe(76);
  });

  it('keeps the rule minimum for deliveries, which show no "from" price', async () => {
    const quote = await pricing.quoteRide(
      trip({ serviceType: 'DELIVERY', distanceKm: 2, durationMin: 5 }),
    );
    expect(quote.guidanceAmount).toBe(12.05);
    expect(guidanceForVehicle(quote, 'van').guidanceAmount).toBe(20);
  });

  it('prices hourly bookings per category', async () => {
    const quote = await pricing.quoteRide(
      trip({ serviceType: 'PER_HOUR', hours: 2 }),
    );
    expect(quote.guidanceAmount).toBe(90);
    expect(guidanceForVehicle(quote, 'luxury').guidanceAmount).toBe(95);
  });

  it.each([
    ['economy', {}],
    ['van', {}],
    ['luxury', { vip: true }],
    ['van', { distanceKm: 1, durationMin: 5 }],
    ['economy', { serviceType: 'PER_HOUR', hours: 3 }],
  ])('category rate equals a direct quote for %s %p', async (cls, over) => {
    const quote = await pricing.quoteRide(trip({ ...over }));
    const direct = await pricing.quote(trip({ ...over, vehicleClass: cls }));
    expect(guidanceForVehicle(quote, cls)).toEqual(direct);
  });

  it('maps older class names and falls back to the general rule', async () => {
    const quote = await pricing.quoteRide(trip());
    expect(guidanceForVehicle(quote, 'Sedan').vehicleClass).toBe('economy');
    expect(guidanceForVehicle(quote, 'Minivan').vehicleClass).toBe('van');
    expect(guidanceForVehicle(quote, 'spaceship').vehicleClass).toBe('*');
  });

  it('doubles every category for a round trip', async () => {
    const quote = doubleForRoundTrip(await pricing.quoteRide(trip()));
    expect(quote.guidanceAmount).toBe(326);
    expect(quote.distanceKm).toBe(200);
    expect(guidanceForVehicle(quote, 'van')).toMatchObject({
      guidanceAmount: 450,
      minBid: 360,
      maxBid: 675,
    });
  });

  it('leaves requests made before this change as they were', async () => {
    const old = await pricing.quote(trip());
    expect(guidanceForVehicle(old, 'van')).toEqual(old);
  });
});
