jest.mock('@nestjs/config', () => ({
  ConfigService: jest.fn().mockImplementation(() => ({
    get: jest.fn(),
  })),
}));
jest.mock('ioredis', () =>
  jest.fn().mockImplementation(() => ({
    connect: jest.fn().mockResolvedValue(undefined),
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    quit: jest.fn().mockResolvedValue('OK'),
    disconnect: jest.fn(),
  })),
);

import { DriverApprovalStatus, RideStatus } from '@prisma/client';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service';
import {
  parseAnalyticsQuery,
  rideFilterSql,
  rideWhere,
} from './analytics.query';
import { AdminAnalyticsService } from './analytics.service';
import { iterateBuckets, resolveAnalyticsRange } from './analytics.time';

describe('Admin Analytics Filtering & Granularity', () => {
  const makeConfig = () =>
    ({
      get: jest.fn().mockReturnValue(undefined),
    }) as unknown as ConfigService;

  const makeMockPrisma = () =>
    ({
      ride: {
        groupBy: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
      },
      offer: {
        count: jest.fn().mockResolvedValue(0),
      },
      payment: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { amount: 0 },
          _count: { _all: 0 },
        }),
      },
      refund: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { amount: 0 },
        }),
      },
      user: {
        count: jest.fn().mockResolvedValue(0),
      },
      driverProfile: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      passengerProfile: {
        findFirst: jest.fn().mockResolvedValue({ currency: 'CAD' }),
      },
      driverLocationCurrent: {
        count: jest.fn().mockResolvedValue(0),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
    }) as unknown as PrismaService;

  describe('iterateBuckets', () => {
    it('returns 1 month bucket for a single-week range within a month', () => {
      const start = new Date('2026-11-23T05:00:00.000Z'); // Nov 23 00:00 Toronto
      const end = new Date('2026-11-25T04:59:59.000Z');
      expect(
        iterateBuckets(start, end, 'America/Toronto', 'month'),
      ).toEqual(['2026-11']);
    });

    it('returns every month across a multi-month span', () => {
      const start = new Date('2026-09-15T04:00:00.000Z');
      const end = new Date('2026-11-20T05:00:00.000Z');
      expect(
        iterateBuckets(start, end, 'America/Toronto', 'month'),
      ).toEqual(['2026-09', '2026-10', '2026-11']);
    });

    it('aligns week buckets to ISO Monday in the target timezone', () => {
      const start = new Date('2026-11-18T15:00:00.000Z'); // Wed Nov 18
      const end = new Date('2026-11-25T15:00:00.000Z'); // Wed Nov 25
      expect(
        iterateBuckets(start, end, 'America/Toronto', 'week'),
      ).toEqual(['2026-11-16', '2026-11-23']);
    });

    it('generates hour and day buckets cleanly', () => {
      const start = new Date('2026-11-23T05:00:00.000Z'); // 00:00 EST
      const end = new Date('2026-11-23T08:00:00.000Z'); // 03:00 EST
      expect(
        iterateBuckets(start, end, 'America/Toronto', 'hour'),
      ).toEqual(['2026-11-23T00', '2026-11-23T01', '2026-11-23T02']);

      const r = resolveAnalyticsRange({
        range: '7d',
        timezone: 'America/Toronto',
        now: new Date('2026-11-24T15:00:00.000Z'),
      });
      expect(
        iterateBuckets(
          r.current.start,
          r.current.end,
          'America/Toronto',
          'day',
        ),
      ).toHaveLength(7);
    });
  });

  describe('entity filters & cache keys', () => {
    it('wires resolved _driverIds and _passengerIds into rideWhere and rideFilterSql', () => {
      const q = parseAnalyticsQuery({
        driverStatus: DriverApprovalStatus.APPROVED,
        passengerSegment: 'returning',
        rideStatus: RideStatus.COMPLETED,
      });
      q._driverIds = ['drv_1', 'drv_2'];
      q._passengerIds = ['pax_1'];

      const where = rideWhere(
        new Date('2026-11-01T00:00:00.000Z'),
        new Date('2026-11-08T00:00:00.000Z'),
        q,
      );
      expect(where.assignedDriverId).toEqual({ in: ['drv_1', 'drv_2'] });
      expect(where.passengerId).toEqual({ in: ['pax_1'] });

      const sql = rideFilterSql(q);
      expect(sql.sql).toContain('assignedDriverId');
      expect(sql.sql).toContain('passengerId');
    });

    it('resolves driverStatus and passengerSegment in overview and creates distinct cache keys', async () => {
      const prisma = makeMockPrisma();
      (prisma.driverProfile.findMany as jest.Mock).mockResolvedValue([
        { id: 'drv_a' },
      ]);
      const service = new AdminAnalyticsService(prisma, makeConfig());

      const q1 = parseAnalyticsQuery({
        range: 'this_week',
        driverStatus: DriverApprovalStatus.APPROVED,
        groupBy: 'month',
      });
      const q2 = parseAnalyticsQuery({
        range: 'this_week',
        driverStatus: DriverApprovalStatus.PENDING_KYC,
        groupBy: 'month',
      });

      await service.overview(q1, ['*']);
      expect(prisma.driverProfile.findMany).toHaveBeenCalledWith({
        where: { approvalStatus: DriverApprovalStatus.APPROVED },
        select: { id: true },
      });

      const resolved = service.resolve(q1);
      const keyFn = (
        service as unknown as {
          cacheKey: (
            s: string,
            q: ReturnType<typeof parseAnalyticsQuery>,
            r: ReturnType<AdminAnalyticsService['resolve']>,
            perms: string[],
          ) => string;
        }
      ).cacheKey.bind(service);

      expect(keyFn('overview', q1, resolved, ['*'])).not.toBe(
        keyFn('overview', q2, resolved, ['*']),
      );
      await service.onModuleDestroy();
    });
  });

  describe('groupBy zero-filling & compare=none', () => {
    it('returns empty-bucket zero-filled monthly/weekly series and skips prev query for compare=none', async () => {
      const prisma = makeMockPrisma();
      const service = new AdminAnalyticsService(prisma, makeConfig());
      const q = parseAnalyticsQuery({
        range: 'custom',
        from: '2026-10-01',
        to: '2026-11-24',
        compare: 'none',
        groupBy: 'month',
      });

      const res = (await service.overview(q, ['*'])) as {
        trend: Array<{ date: string; rides: number }>;
        kpis: {
          business: Array<{ previous: number | null; changePct: number | null }>;
        };
        range: { groupBy: string; compare: string };
      };

      expect(res.range.groupBy).toBe('month');
      expect(res.range.compare).toBe('none');
      expect(res.trend.map((t) => t.date)).toEqual(['2026-10', '2026-11']);
      expect(res.kpis.business[0].previous).toBeNull();
      expect(res.kpis.business[0].changePct).toBeNull();
      // periodStats called only once (no prior period comparison query); +1 call is primaryCurrency
      const statusGroupCalls = (
        prisma.ride.groupBy as jest.Mock
      ).mock.calls.filter((call) => call[0]?.by?.[0] === 'status');
      expect(statusGroupCalls).toHaveLength(1);
      await service.onModuleDestroy();
    });
  });

  describe('demoOverview', () => {
    it('changes KPI totals and trend buckets dynamically with range, groupBy, compare, and filters', async () => {
      const prisma = makeMockPrisma();
      const service = new AdminAnalyticsService(prisma, makeConfig());

      const base = (await service.overview(
        parseAnalyticsQuery({
          demo: '1',
          range: '7d',
          groupBy: 'day',
          compare: 'period',
        }),
        ['*'],
      )) as {
        trend: Array<{ date: string }>;
        kpis: {
          business: Array<{ key: string; value: number; previous: number | null }>;
        };
      };

      const filteredMonth = (await service.overview(
        parseAnalyticsQuery({
          demo: '1',
          range: '90d',
          groupBy: 'month',
          compare: 'none',
          city: 'Toronto',
        }),
        ['*'],
      )) as {
        trend: Array<{ date: string }>;
        kpis: {
          business: Array<{ key: string; value: number; previous: number | null }>;
        };
      };

      expect(base.trend.length).toBe(7);
      expect(filteredMonth.trend.length).toBeGreaterThanOrEqual(3);
      expect(filteredMonth.trend.length).toBeLessThanOrEqual(4);
      const baseRequests = base.kpis.business.find((k) => k.key === 'requests');
      const monthRequests = filteredMonth.kpis.business.find(
        (k) => k.key === 'requests',
      );
      expect(baseRequests?.previous).not.toBeNull();
      expect(monthRequests?.previous).toBeNull();
      expect(baseRequests?.value).not.toBe(monthRequests?.value);
      await service.onModuleDestroy();
    });

    it('returns tab-matching KPI & chart schemas from demoSection for every section', async () => {
      const prisma = makeMockPrisma();
      const service = new AdminAnalyticsService(prisma, makeConfig());
      const q = parseAnalyticsQuery({ demo: '1', range: '7d' });

      const pax = (await service.section('passengers', q, ['*'])) as {
        kpis: Record<string, unknown>;
        growth: unknown[];
        segments: unknown[];
        frequency: unknown[];
        spendDistribution: unknown[];
      };
      expect(Array.isArray(pax.kpis)).toBe(false);
      for (const val of Object.values(pax.kpis)) {
        expect(typeof val).toBe('number');
      }
      expect(Array.isArray(pax.growth)).toBe(true);
      expect(Array.isArray(pax.segments)).toBe(true);
      expect(Array.isArray(pax.frequency)).toBe(true);
      expect(Array.isArray(pax.spendDistribution)).toBe(true);

      const rides = (await service.section('rides', q, ['*'])) as {
        kpis: unknown[];
        byDay: unknown[];
      };
      expect(Array.isArray(rides.kpis)).toBe(true);
      expect(rides.kpis.length).toBeGreaterThan(0);
      expect(Array.isArray(rides.byDay)).toBe(true);

      const rev = (await service.section('revenue', q, ['*'])) as {
        kpis: unknown[];
        series: unknown[];
        stacked: unknown[];
        breakdown: unknown[];
      };
      expect(Array.isArray(rev.kpis)).toBe(true);
      expect(Array.isArray(rev.series)).toBe(true);
      expect(Array.isArray(rev.stacked)).toBe(true);
      expect(Array.isArray(rev.breakdown)).toBe(true);

      for (const flatTab of [
        'drivers',
        'payments',
        'cancellations',
        'ratings',
        'safety',
      ]) {
        const res = (await service.section(flatTab, q, ['*'])) as {
          kpis: Record<string, unknown>;
        };
        expect(Array.isArray(res.kpis)).toBe(false);
        for (const val of Object.values(res.kpis)) {
          expect(['number', 'string']).toContain(typeof val);
        }
      }

      await service.onModuleDestroy();
    });
  });
});
