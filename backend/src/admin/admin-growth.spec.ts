jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('@nestjs/jwt', () => ({ JwtService: class {} }));

import { AdminOpsService } from './admin.service';

const make = (prisma: any): AdminOpsService =>
  new (AdminOpsService as any)(
    ...[prisma, ...Array(12).fill({})],
  ) as AdminOpsService;

describe('growthStats', () => {
  it('rates loyalty among people who rode, on completed rides', async () => {
    const pax = (rides: number, isVip = false) => ({
      isVip,
      _count: { rides },
    });
    const db: any = {
      promoCode: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'p1', code: 'SAVE', percentOff: 10, active: true },
          { id: 'p2', code: 'IDLE', percentOff: 5, active: false },
        ]),
      },
      ride: {
        findMany: jest.fn().mockResolvedValue([
          { promoCode: 'SAVE', priceSnapshot: { promoDiscount: 4.5 } },
          { promoCode: 'SAVE', priceSnapshot: { promoDiscount: 5.5 } },
        ]),
      },
      referralRedemption: {
        aggregate: jest
          .fn()
          .mockResolvedValue({ _count: 2, _sum: { creditAmount: 20 } }),
      },
      passengerProfile: {
        findMany: jest
          .fn()
          .mockResolvedValue([pax(0), pax(1), pax(3, true), pax(0)]),
      },
    };
    db.reporting = db;
    const out = await make(db).growthStats();
    expect(out.passengers).toEqual({
      total: 4,
      rode: 2,
      returned: 1,
      repeatRate: 50,
    });
    expect(out.vip).toEqual({ active: 1, share: 25 });
    expect(out.referrals).toEqual({ count: 2, credit: 20 });
    expect(out.promos).toMatchObject([
      { code: 'SAVE', rides: 2, discount: 10 },
      { code: 'IDLE', rides: 0, discount: 0 },
    ]);
    expect(db.ride.findMany.mock.calls[0][0].where).toMatchObject({
      status: 'COMPLETED',
      isTest: false,
    });
  });
});

describe('listCampaigns', () => {
  it('adds the recorded result, and leaves unfinished sends without one', async () => {
    const db: any = {
      notificationCampaign: {
        findMany: jest.fn().mockResolvedValue([{ id: 'a' }, { id: 'b' }]),
      },
      auditLog: {
        findMany: jest.fn().mockResolvedValue([
          {
            resourceId: 'a',
            meta: { sent: 3, failed: 1 },
            actor: { email: 'ops@example.com' },
          },
        ]),
      },
    };
    const [a, b] = await make(db).listCampaigns();
    expect(a).toMatchObject({ sent: 3, failed: 1, sentBy: 'ops@example.com' });
    expect(b.sent).toBeUndefined();
    expect(db.notificationCampaign.findMany.mock.calls[0][0].where).toEqual({
      segment: { not: 'SINGLE' },
    });
  });
});
