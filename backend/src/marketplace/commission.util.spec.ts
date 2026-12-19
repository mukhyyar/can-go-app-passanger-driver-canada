import { PrismaService } from '../prisma/prisma.service';
import { commissionRate, frozenCommission } from './commission.util';
import { PriceSnapshot, PricingService } from './pricing.service';

describe('driver commission', () => {
  const guidance = (platformCommissionPct: number) =>
    ({
      currency: 'CAD',
      serviceType: 'RIDE',
      vehicleClass: '*',
      guidanceAmount: 100,
      minBid: 80,
      maxBid: 150,
      taxPct: 0,
      platformCommissionPct,
    }) as PriceSnapshot;
  const pricing = new PricingService({} as PrismaService);

  it.each([
    [20, 20, 80],
    [15, 15, 85],
    [0, 0, 100],
  ])('freezes a %s%% rule onto the bid', (pct, commission, earning) => {
    const snap = pricing.freezeBid(guidance(pct), 100);
    expect(snap.driverCommission).toBe(commission);
    expect(snap.driverEarning).toBe(earning);
    // The passenger marketplace fee does not move with commission.
    expect(snap.platformFee).toBe(20);
    expect(snap.canRideGrossRevenue).toBe(20 + commission);
  });

  it('falls back to 20% for a missing or out-of-range rate', () => {
    for (const pct of [undefined, null, '', -1, 90, 'x']) {
      expect(commissionRate(pct)).toBe(0.2);
    }
  });

  it('keeps the commission already frozen on a snapshot', () => {
    expect(frozenCommission({ driverCommission: 0 }, 100)).toBe(0);
    expect(frozenCommission({ driverCommission: '12.5' }, 100)).toBe(12.5);
    expect(frozenCommission({}, 100)).toBe(20);
    expect(frozenCommission(null, 100)).toBe(20);
  });
});
