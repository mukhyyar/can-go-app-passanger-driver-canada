import { DriverWalletService } from '../wallet/driver-wallet.service';
jest.mock('@nestjs/config', () => ({
  ConfigService: jest.fn().mockImplementation(() => ({
    get: jest.fn(),
  })),
}));
jest.mock('@nestjs/jwt', () => ({
  JwtService: jest.fn().mockImplementation(() => ({
    signAsync: jest.fn(),
    verifyAsync: jest.fn(),
  })),
}));

import { Prisma } from '@prisma/client';
import type { ConfigService } from '@nestjs/config';
import { WalletDirection, WalletEntryStatus, WalletEntryType } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { AdminOpsService } from './admin.service';

describe('AdminOpsService Finance Suite', () => {
  const makeConfig = () =>
    ({
      get: jest.fn(),
    }) as unknown as ConfigService;

  const makeService = (
    prisma: Partial<PrismaService>,
    wallet?: Record<string, unknown>,
  ) =>
    new AdminOpsService(
      prisma as PrismaService,
      makeConfig(),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      wallet as never,
    );

  it('financeOverview includes refunded payments in GMV and avoids double-counting legacy platformFee', async () => {
    const prisma: any = {
      payment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'pay-1',
            amount: 120,
            status: 'succeeded',
            rideId: 'ride-1',
            refunds: [],
            ride: {
              id: 'ride-1',
              status: 'COMPLETED',
              priceSnapshot: {
                subtotal: 100,
                marketplaceFee: 20,
                driverCommission: 20,
                driverEarning: 80,
                passengerTotal: 120,
              },
              financial: null,
            },
          },
          {
            id: 'pay-2',
            amount: 100,
            status: 'refunded',
            rideId: 'ride-2',
            refunds: [{ status: 'succeeded', amount: 100 }],
            ride: {
              id: 'ride-2',
              status: 'PASSENGER_CANCELLED',
              priceSnapshot: { bidAmount: 100, passengerTotal: 100 },
              financial: null,
            },
          },
          {
            id: 'pay-3',
            amount: 100,
            status: 'succeeded',
            rideId: 'ride-3',
            refunds: [],
            ride: {
              id: 'ride-3',
              status: 'COMPLETED',
              priceSnapshot: {
                bidAmount: 100,
                platformFee: 20,
                driverEarning: 80,
                passengerTotal: 100,
              },
              financial: null,
            },
          },
        ]),
      },
      ride: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    };

    const svc = makeService(prisma);
    const res = await svc.financeOverview('all');

    expect(res.waterfall.grossBookingValue).toBe(320);
    expect(res.waterfall.refunds).toBe(100);
    expect(res.waterfall.netCollected).toBe(220);
    // ride-1: 20 mkt + 20 comm = 40; ride-3 (single-fee): 0 mkt + 20 comm = 20 -> total 60 (NOT 80!)
    expect(res.waterfall.passengerMarketplaceFee).toBe(20);
    expect(res.waterfall.driverCommission).toBe(40);
    expect(res.waterfall.canRideGrossRevenue).toBe(60);
    expect(res.waterfall.driverShare).toBe(160);
    expect(res.counts.refunded).toBe(1);
    expect(res.counts.completedRides).toBe(2);
  });

  it('financeCommission returns summary KPIs, FareRules, and per-ride rows', async () => {
    const prisma: any = {
      ride: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ride-abc123',
            createdAt: new Date('2026-12-01T10:00:00Z'),
            serviceType: 'RIDE',
            currency: 'CAD',
            assignedDriverId: 'drv-1',
            priceSnapshot: {
              subtotal: 100,
              marketplaceFee: 20,
              driverCommission: 20,
              driverEarning: 80,
            },
            financial: null,
          },
        ]),
      },
      fareRule: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'rule-1',
            serviceType: 'RIDE',
            vehicleClass: '*',
            currency: 'CAD',
            platformCommissionPct: 20,
            taxPct: 13,
          },
        ]),
      },
      driverProfile: {
        findMany: jest.fn().mockResolvedValue([{ id: 'drv-1', fullName: 'Alex Driver' }]),
      },
    };

    const svc = makeService(prisma);
    const res = await svc.financeCommission('all');

    expect(res.summary.completedTrips).toBe(1);
    expect(res.summary.totalGrossFares).toBe(100);
    expect(res.summary.passengerMarketplaceFees).toBe(20);
    expect(res.summary.driverCommissions).toBe(20);
    expect(res.summary.canRideGrossRevenue).toBe(40);
    expect(res.summary.effectiveTakeRatePct).toBe(40);
    expect(res.rules).toHaveLength(1);
    expect(res.items[0].driverName).toBe('Alex Driver');
  });

  it('financeReconciliation detects missing driver wallet EARNING entry', async () => {
    const prisma: any = {
      payment: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      ride: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ride-missing-wallet',
            assignedDriverId: 'drv-richmond',
            currency: 'CAD',
            createdAt: new Date('2026-12-01T10:00:00Z'),
            priceSnapshot: {
              subtotal: 100,
              marketplaceFee: 20,
              driverCommission: 20,
              driverEarning: 80,
            },
            financial: null,
          },
        ]),
      },
      driverWalletEntry: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      driverProfile: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'drv-richmond', fullName: 'Driver Richmond' }]),
      },
    };

    const svc = makeService(prisma);
    const res = await svc.financeReconciliation('all');

    expect(res.summary.discrepancyCount).toBe(1);
    expect(res.discrepancies[0]).toEqual(
      expect.objectContaining({
        category: 'WALLET_SYNC',
        entityId: 'ride-missing-wallet',
        driverName: 'Driver Richmond',
        expected: 80,
        actual: 0,
        variance: -80,
      }),
    );
  });

  it('earnings returns separated grossFare, commission, and pure netEarning (0 commission on legacy Gen 1)', async () => {
    const prisma: any = {
      ride: {
        findMany: jest.fn().mockResolvedValue([
          {
            assignedDriverId: 'drv-1',
            currency: 'CAD',
            priceSnapshot: {
              bidAmount: 1000,
              platformFee: 200,
              driverEarning: 1000,
              passengerTotal: 1200,
            },
            financial: null,
          },
        ]),
      },
      driverWalletEntry: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      driverProfile: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'drv-1', fullName: 'Zaid Driver', userId: 'u-1' }]),
      },
    };

    const svc = makeService(prisma);
    const res = await svc.earnings('all');

    expect(res.items).toHaveLength(1);
    expect(res.items[0].grossFare).toBe(1000);
    expect(res.items[0].commission).toBe(0);
    expect(res.items[0].netEarning).toBe(1000);
    expect(res.items[0].earning).toBe(1000);
    expect(res.summary.netEarning).toBe(1000);
  });

  it('earnings lists drivers without trips, and looks up wallets only where there is money', async () => {
    const prisma: any = {
      ride: { findMany: jest.fn().mockResolvedValue([]) },
      driverWalletEntry: {
        findMany: jest.fn().mockResolvedValue([{ driverId: 'paid' }]),
      },
      driverProfile: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'new', fullName: 'Ann New', userId: 'u-1' },
          { id: 'paid', fullName: 'Zed Paid', userId: 'u-2' },
        ]),
      },
    };
    const amount = (n: number) => new Prisma.Decimal(n);
    const wallet = {
      reconcileDriverCompletedRides: jest.fn(),
      computeBalances: jest.fn().mockResolvedValue({
        available: amount(50),
        pending: amount(0),
        lifetimeEarned: amount(50),
        lifetimePaidOut: amount(0),
      }),
    };
    const svc = makeService(prisma);
    (svc as any).wallet = wallet;
    const res = await svc.earnings('7d');

    expect(res.items.map((i) => [i.id, i.n, i.walletBalance])).toEqual([
      ['new', 0, '0.00'],
      ['paid', 0, '50.00'],
    ]);
    // Newest first: a new driver must not end up behind everyone with money.
    expect(prisma.driverProfile.findMany.mock.calls[0][0].orderBy).toEqual({
      createdAt: 'desc',
    });
    expect(wallet.computeBalances).toHaveBeenCalledTimes(1);
    expect(prisma.driverProfile.findMany.mock.calls[0][0].where).toBeUndefined();
  });

  it('every driver page lists the same drivers with the same names', async () => {
    const user = (x: object) => ({
      email: null,
      phoneE164: null,
      isSuspended: false,
      isTestAccount: false,
      archivedAt: null,
      passengerProfile: null,
      ...x,
    });
    const profiles = [
      { id: 'd1', userId: 'u1', fullName: 'Ann', user: user({}) },
      { id: 'd2', userId: 'u2', fullName: '', user: user({ phoneE164: '+15550001' }) },
      { id: 'd3', userId: 'u3', fullName: '', user: user({ passengerProfile: { fullName: 'Dual' } }) },
      { id: 'abcdef123456', userId: 'u4', fullName: ' ', user: user({}) },
      { id: 'd5', userId: 'u5', fullName: 'Tess', user: user({ isTestAccount: true }) },
      { id: 'd6', userId: 'u6', fullName: 'Gone', user: user({ archivedAt: new Date() }) },
    ];
    const prisma: any = {
      ride: {
        findMany: jest.fn().mockResolvedValue([
          { assignedDriverId: 'd5', currency: 'CAD', priceSnapshot: { bidAmount: 100, driverEarning: 100 }, financial: null },
        ]),
        groupBy: jest.fn().mockResolvedValue([]),
      },
      driverWalletEntry: {
        findMany: jest.fn().mockResolvedValue([]),
        groupBy: jest.fn().mockResolvedValue([]),
      },
      driverProfile: { findMany: jest.fn().mockResolvedValue(profiles) },
    };
    const svc = makeService(prisma);
    const wallet = new DriverWalletService(prisma, { get: () => undefined } as any, {} as any, {} as any);
    const zero = new Prisma.Decimal(0);
    jest.spyOn(wallet as any, 'dbNow').mockResolvedValue(new Date());
    jest.spyOn(wallet, 'computeBalances').mockResolvedValue({
      available: zero, pending: zero, processingPayouts: zero,
      lifetimeEarned: zero, lifetimePaidOut: zero, nextAvailableAt: null,
    } as any);

    const row = (r: any) => `${r.fullName}|${r.account}`;
    const expected = [
      '+15550001|PROFILE_INCOMPLETE',
      'Ann|ACTIVE',
      'Dual|PROFILE_INCOMPLETE',
      'Gone|DELETED',
      'No name (123456)|PROFILE_INCOMPLETE',
      'Tess|TEST',
    ];
    const earnings = await svc.earnings('all');
    const wallets = await wallet.adminListDriverWallets();
    expect(earnings.items.map(row).sort()).toEqual(expected);
    expect((await svc.listDrivers()).map(row).sort()).toEqual(expected);
    expect(wallets.items.map(row).sort()).toEqual(expected);
    expect(wallets.summary.totalDrivers).toBe(6);
    for (const [q] of prisma.driverProfile.findMany.mock.calls) {
      expect(q.where).toBeUndefined();
      expect(q.take).toBeUndefined();
    }
    // The test driver's trip shows on the row, not in the totals.
    expect(earnings.items.find((i) => i.id === 'd5')?.n).toBe(1);
    expect(earnings.summary.trips).toBe(0);
  });

  it('getPayment synthesizes resolvedFinancial from priceSnapshot when RideFinancial is absent', async () => {
    const prisma: any = {
      payment: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'pay-99',
          rideId: 'ride-99',
          amount: 120,
          currency: 'CAD',
          status: 'succeeded',
          refunds: [],
          supportCases: [],
          ride: {
            id: 'ride-99',
            status: 'COMPLETED',
            assignedDriverId: null,
            priceSnapshot: {
              subtotal: 100,
              marketplaceFee: 20,
              driverCommission: 20,
              driverEarning: 80,
              passengerTotal: 120,
            },
            passenger: null,
          },
        }),
      },
      rideFinancial: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      auditLog: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    };

    const svc = makeService(prisma);
    const res: any = await svc.getPayment('pay-99');

    expect(res.captured).toBe(true);
    expect(res.recognizedDriverNet).toBe(80);
    expect(res.recognizedCanRideNet).toBe(40);
    expect(res.resolvedFinancial).toEqual(
      expect.objectContaining({
        rideFare: 100,
        marketplaceFee: 20,
        driverCommission: 20,
        driverNetEarning: 80,
        canRideGrossRevenue: 40,
        canRideNetRevenue: 40,
        source: 'price_snapshot',
      }),
    );
  });
});
