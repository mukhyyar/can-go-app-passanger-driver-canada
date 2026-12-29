jest.mock('@nestjs/config', () => ({
  ConfigService: class MockConfigService {
    get = jest.fn();
  },
}));
jest.mock('@nestjs/jwt', () => ({
  JwtService: class MockJwtService {
    sign = jest.fn();
    verify = jest.fn();
  },
}));

import { RideStatus, UserRole } from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import { TripService } from './trip.service';

const rideId = 'ride-cancel-100';

/** A booked, paid ride that the passenger cancels, with real notifications. */
function setup(opts: {
  credit: number;
  refund?: number;
  walletFails?: boolean;
}) {
  const deliveries: any[] = [];
  const walletCreate = opts.walletFails
    ? jest.fn().mockRejectedValue(new Error('db down'))
    : jest.fn();
  const user = {
    id: 'pax-user',
    role: UserRole.PASSENGER,
    driverProfile: null,
    passengerProfile: { id: 'pax' },
  };
  const ride = {
    id: rideId,
    status: RideStatus.BOOKED as RideStatus,
    fromLabel: 'Toronto',
    passengerId: 'pax',
    passenger: { id: 'pax', userId: 'pax-user' },
    assignedDriverId: 'drv',
    pickupAt: new Date(Date.now() + 3600_000),
    selectedOffer: { driver: { id: 'drv', userId: 'drv-user' } },
  };
  const tx = {
    ride: {
      update: jest.fn(({ data }: any) => {
        ride.status = data.status;
      }),
    },
    rideEvent: { create: jest.fn() },
    auditLog: { create: jest.fn() },
    refund: { create: jest.fn() },
    payment: { update: jest.fn() },
    rideFinancial: { updateMany: jest.fn() },
    driverWalletEntry: { create: walletCreate },
  };
  const prisma: any = {
    isReady: jest.fn().mockResolvedValue(true),
    user: { findUnique: jest.fn().mockResolvedValue(user) },
    ride: { findUnique: jest.fn(() => Promise.resolve({ ...ride })) },
    rideEvent: { findMany: jest.fn().mockResolvedValue([]) },
    payment: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'pay',
        amount: 120,
        currency: 'CAD',
        refunds: [],
      }),
    },
    deviceToken: { findMany: jest.fn().mockResolvedValue([]) },
    notificationDelivery: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(({ data }: any) => {
        deliveries.push(data);
        return Promise.resolve(data);
      }),
    },
    $transaction: jest.fn((cb: any) => cb(tx)),
  };
  const policy = {
    evaluateCancellation: jest.fn().mockResolvedValue({
      passengerRefundAmount: opts.refund ?? 60,
      passengerDisplayLabel: 'Late',
      providerCompAmount: opts.credit,
    }),
  };
  const service = new TripService(
    prisma,
    new NotificationsService(prisma, { messaging: () => null } as any),
    { emitRideEvent: jest.fn() } as any,
    {} as any,
  );
  (service as any).cancellationPolicy = policy;
  const toDriver = () => deliveries.filter((d) => d.userId === 'drv-user');
  const toPassenger = () => deliveries.filter((d) => d.userId === 'pax-user');
  return { service, walletCreate, toDriver, toPassenger };
}

describe('driver notice for cancellation pay', () => {
  it('tells the driver the amount credited when a booked ride is cancelled', async () => {
    const { service, walletCreate, toDriver } = setup({ credit: 40 });
    await service.transition(
      'pax-user',
      rideId,
      RideStatus.PASSENGER_CANCELLED,
    );

    expect(walletCreate).toHaveBeenCalledTimes(1);
    expect(toDriver().map((d) => d.templateKey)).toEqual([
      'ride.passenger_cancelled',
      'wallet.cancellation_pay',
    ]);
    const pay = toDriver()[1];
    expect(pay.title).toBe('Cancellation payment received');
    expect(pay.body).toContain('CAD $40.00 has been credited');
    // With a rideId the app would hide it from offline drivers.
    expect(pay.dataJson.rideId).toBeUndefined();
    expect(pay.dataJson.targetRoles).toBe('DRIVER');
  });

  it('sends no payment notice when nothing was credited', async () => {
    const { service, toDriver } = setup({ credit: 0 });
    await service.transition(
      'pax-user',
      rideId,
      RideStatus.PASSENGER_CANCELLED,
    );
    expect(toDriver()).toHaveLength(1);
  });

  it('sends no payment notice when the credit failed', async () => {
    const { service, toDriver } = setup({ credit: 40, walletFails: true });
    await service.transition(
      'pax-user',
      rideId,
      RideStatus.PASSENGER_CANCELLED,
    );
    expect(toDriver()).toHaveLength(1);
  });

  it.each([
    [60, 'A partial refund of CAD $60.00'],
    [120, 'A full refund of CAD $120.00'],
  ])('tells the passenger what a CAD %d refund is', async (refund, text) => {
    const { service, toPassenger } = setup({ credit: 0, refund });
    await service.transition(
      'pax-user',
      rideId,
      RideStatus.PASSENGER_CANCELLED,
    );
    expect(toPassenger()[0].body).toContain(text);
  });

  it('names a no-show as the reason', async () => {
    const { service, toDriver } = setup({ credit: 40 });
    await (service as any).notifications.notifyCancellationPay({
      userId: 'drv-user',
      rideId,
      amount: 40,
      noShow: true,
    });
    expect(toDriver()[0].title).toBe('No-show payment received');
  });
});
