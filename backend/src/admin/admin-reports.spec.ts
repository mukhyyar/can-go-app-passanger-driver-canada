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

import { BadRequestException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service';
import { AdminOpsService } from './admin.service';

describe('AdminOpsService Reports & Custom Export', () => {
  const makeConfig = () =>
    ({
      get: jest.fn(),
    }) as unknown as ConfigService;

  const makeService = (prisma: Partial<PrismaService>) =>
    new AdminOpsService(
      prisma as PrismaService,
      makeConfig(),
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

  it('returns report schema for all 4 datasets with fields', () => {
    const service = makeService({});
    const schema = service.getReportSchema();
    expect(schema.datasets.map((d) => d.kind)).toEqual([
      'rides',
      'finance',
      'drivers',
      'users',
    ]);
    for (const ds of schema.datasets) {
      expect(ds.fields.length).toBeGreaterThan(0);
    }
  });

  it('exports all columns by default and only selected columns when fields is provided', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'cm1234abcd',
        status: 'COMPLETED',
        serviceType: 'PRIVATE_TRANSFER',
        fromLabel: 'Toronto Pearson',
        toLabel: 'CN Tower',
        pickupAt: new Date('2026-01-10T14:00:00.000Z'),
        currency: 'CAD',
        adults: 2,
        isRoundTrip: false,
        promoCode: null,
        createdAt: new Date('2026-01-10T12:00:00.000Z'),
      },
    ]);
    const service = makeService({
      ride: { findMany } as never,
    });

    const fullCsv = await service.csvReport('rides');
    const fullHeader = fullCsv.split('\n')[0];
    expect(fullHeader).toContain('"publicCode"');
    expect(fullHeader).toContain('"pickupAt"');
    expect(fullHeader).toContain('"promoCode"');

    const customCsv = await service.csvReport('rides', {
      fields: 'publicCode,status,from',
    });
    const lines = customCsv.split('\n');
    expect(lines[0]).toBe('"publicCode","status","from"');
    expect(lines[1]).toBe('"CG-RIDE-4ABCD","COMPLETED","Toronto Pearson"');
  });

  it('queries driverProfile for drivers report and includes only selected fields', async () => {
    const driverFindMany = jest.fn().mockResolvedValue([
      {
        id: 'drv_1',
        userId: 'usr_1',
        fullName: 'Alex Driver',
        approvalStatus: 'APPROVED',
        isActivated: true,
        drivingEnabled: false,
        city: 'Toronto',
        province: 'ON',
        stripeAccountStatus: 'ENABLED',
        createdAt: new Date('2026-02-01T08:30:00.000Z'),
        user: {
          email: 'alex@can-rides.ca',
          phoneE164: '+14165550100',
          isSuspended: false,
        },
      },
    ]);
    const paymentFindMany = jest.fn();
    const service = makeService({
      driverProfile: { findMany: driverFindMany } as never,
      payment: { findMany: paymentFindMany } as never,
    });

    const csv = await service.csvReport('drivers', {
      fields: 'fullName,email,approvalStatus',
    });
    expect(driverFindMany).toHaveBeenCalledTimes(1);
    expect(paymentFindMany).not.toHaveBeenCalled();
    expect(csv).toBe(
      '"fullName","email","approvalStatus"\n"Alex Driver","alex@can-rides.ca","APPROVED"',
    );
  });

  it('applies inclusive UTC date bounds to finance query', async () => {
    const paymentFindMany = jest.fn().mockResolvedValue([]);
    const service = makeService({
      payment: { findMany: paymentFindMany } as never,
    });

    await service.csvReport('finance', {
      from: '2026-01-01',
      to: '2026-01-31',
    });

    expect(paymentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          createdAt: {
            gte: new Date('2026-01-01T00:00:00.000Z'),
            lte: new Date('2026-01-31T23:59:59.999Z'),
          },
        },
      }),
    );
  });

  it('rejects empty fields, unknown fields, unknown kind, and inverted date range', async () => {
    const service = makeService({});

    await expect(service.csvReport('unknown')).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.csvReport('rides', { fields: '' })).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      service.csvReport('rides', { fields: 'id,notARealCol' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.csvReport('finance', {
        from: '2026-02-10',
        to: '2026-02-01',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
