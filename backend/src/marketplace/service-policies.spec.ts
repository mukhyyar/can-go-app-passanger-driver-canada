import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PatchPromoDto, WaitingTimeDto } from '../admin/admin.dto';
import { PromoService } from '../cms/cms.service';
import {
  CancellationPolicyService,
  DEFAULT_CANCELLATION_TIERS,
  resolveIncludedWaitingMinutes,
} from './cancellation-policy.service';
import {
  DEFAULT_WAITING_MINUTES,
  WaitingTimeService,
} from './waiting-time.service';

describe('cancellation policy per service', () => {
  function setup() {
    let rows: any[] = DEFAULT_CANCELLATION_TIERS.map((t) => ({
      ...t,
      id: t.tierKey,
      serviceType: '*',
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    const audit = jest.fn();
    const prisma: any = {
      cancellationPolicyTier: {
        count: jest.fn(async () => rows.length),
        findMany: jest.fn(async ({ where }: any = {}) => {
          const s = where?.serviceType;
          return rows.filter(
            (r) =>
              !s || (s.in ? s.in.includes(r.serviceType) : r.serviceType === s),
          );
        }),
        createMany: jest.fn(async ({ data }: any) => {
          rows.push(...data.map((d: any) => ({ ...d, id: d.tierKey })));
        }),
        deleteMany: jest.fn(async ({ where }: any) => {
          rows = rows.filter((r) => r.serviceType !== where.serviceType);
        }),
      },
      auditLog: { create: audit },
      $transaction: (ops: Promise<unknown>[]) => Promise.all(ops),
      ride: {
        findUnique: jest.fn(async ({ where }: any) => ({
          id: where.id,
          serviceType: where.id,
          status: 'BOOKED',
          pickupAt: new Date(Date.now() + 18 * 3600_000),
          events: [],
          currency: 'CAD',
          financial: {
            rideFare: 100,
            marketplaceFee: 20,
            taxes: 0,
            passengerTotalCharged: 120,
          },
          payments: [],
        })),
      },
    };
    const service = new CancellationPolicyService(prisma);
    return { service, audit, rows: () => rows };
  }

  it('changes only the service that has its own policy', async () => {
    const { service, rows } = setup();
    const before = await service.evaluateCancellation('PER_HOUR');
    await service.createOwnPolicy('PER_HOUR', 'admin');

    // A fresh copy changes nothing.
    const copied = await service.evaluateCancellation('PER_HOUR');
    expect(copied.passengerRefundAmount).toBe(before.passengerRefundAmount);
    expect(copied.providerCompAmount).toBe(before.providerCompAmount);

    rows().find(
      (r) => r.tierKey === 'PER_HOUR:BETWEEN_12_24H',
    ).providerCompValue = 45;
    expect(
      (await service.evaluateCancellation('PER_HOUR')).providerCompAmount,
    ).toBe(45);
    expect(
      (await service.evaluateCancellation('RIDE')).providerCompAmount,
    ).toBe(30);
    expect(
      (await service.evaluateCancellation('DELIVERY')).providerCompAmount,
    ).toBe(30);
  });

  it('shows passengers one set of four terms, with plain keys', async () => {
    const { service } = setup();
    await service.createOwnPolicy('DELIVERY', 'admin');
    for (const s of ['DELIVERY', 'RIDE', undefined]) {
      const { tiers } = await service.getPublicPolicy(s);
      expect(tiers.map((t) => t.tierKey)).toEqual(
        DEFAULT_CANCELLATION_TIERS.map((t) => t.tierKey),
      );
    }
  });

  it('goes back to the shared policy, which is never deleted', async () => {
    const { service, audit } = setup();
    await service.createOwnPolicy('PER_HOUR', 'admin');
    await expect(service.createOwnPolicy('PER_HOUR', 'admin')).rejects.toThrow(
      'already',
    );
    expect(await service.removeOwnPolicy('PER_HOUR', 'admin')).toHaveLength(4);
    await expect(service.removeOwnPolicy('PER_HOUR', 'admin')).rejects.toThrow(
      'no policy',
    );
    expect(audit).toHaveBeenCalledTimes(2);
  });
});

describe('free waiting time per service', () => {
  const place = (fromLabel: string, minutes?: typeof DEFAULT_WAITING_MINUTES) =>
    resolveIncludedWaitingMinutes({ fromLabel, minutes });

  it('uses the built-in minutes until an admin saves others', async () => {
    const rows: any[] = [];
    const service = new WaitingTimeService({
      waitingTimeRule: {
        findUnique: async ({ where }: any) =>
          rows.find((r) => r.serviceType === where.serviceType) ?? null,
        upsert: async ({ create }: any) => rows.push(create),
      },
      auditLog: { create: jest.fn() },
    } as any);
    expect(place('12 King St', await service.forService('DELIVERY'))).toBe(15);

    await service.save('admin', 'DELIVERY', {
      ...DEFAULT_WAITING_MINUTES,
      otherMin: 8,
    });
    expect(place('12 King St', await service.forService('DELIVERY'))).toBe(8);
    expect(place('12 King St', await service.forService('RIDE'))).toBe(15);
    expect(
      place('Toronto Pearson Airport', await service.forService('DELIVERY')),
    ).toBe(60);
  });

  it('refuses minutes that make no sense', async () => {
    const errors = (otherMin: unknown) =>
      validate(
        plainToInstance(WaitingTimeDto, {
          ...DEFAULT_WAITING_MINUTES,
          otherMin,
        }),
      );
    expect(await errors(20)).toHaveLength(0);
    for (const bad of [0, 241, 1.5, '', null])
      expect(await errors(bad)).toHaveLength(1);
  });
});

describe('promo codes limited to services', () => {
  const service = (serviceTypes: string[]) =>
    new PromoService({
      promoCode: {
        findUnique: async () => ({
          active: true,
          currency: 'CAD',
          serviceTypes,
        }),
      },
    } as any);

  it('works for the chosen services only', async () => {
    const promo = service(['PER_HOUR', 'DELIVERY']);
    await expect(promo.validate('X', 'CAD', 'DELIVERY')).resolves.toBeTruthy();
    await expect(promo.validate('X', 'CAD', 'RIDE')).rejects.toThrow(
      'This promo code is only for hourly bookings and deliveries',
    );
  });

  it('works everywhere when no service is chosen', async () => {
    await expect(
      service([]).validate('X', 'CAD', 'RIDE'),
    ).resolves.toBeTruthy();
  });

  it('accepts only services that are offered', async () => {
    const errors = (serviceTypes: unknown) =>
      validate(plainToInstance(PatchPromoDto, { serviceTypes }));
    expect(await errors(['RIDE'])).toHaveLength(0);
    expect(await errors(['CAR_RENTAL'])).toHaveLength(1);
  });
});
