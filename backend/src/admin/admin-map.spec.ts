import 'reflect-metadata';
jest.mock('@nestjs/config', () => ({ ConfigService: class {}, ConfigModule: class {} }), { virtual: true });
jest.mock('@nestjs/jwt', () => ({ JwtService: class {}, JwtModule: class {} }), { virtual: true });
import { AdminOpsService } from './admin.service';
import { TrackingService } from '../tracking/tracking.service';

describe('ops live map', () => {
  const now = new Date();
  const user = { isSuspended: false, isTestAccount: false, archivedAt: null };
  const ping = (id: string, x: object = {}, profile: object = {}) => ({
    driverId: id,
    lat: 49.2,
    lng: -123.1,
    recordedAt: now,
    driver: {
      id, userId: `u-${id}`, fullName: id, user, isActivated: true, approvalStatus: 'APPROVED',
      baseLatitude: 43.8341, baseLongitude: -79.5389, vehicles: [], ...profile,
    },
    ...x,
  });
  const trip = (id: string, status: string, driver: string) => ({
    id, status, assignedDriverId: driver, fromLat: 43.6, fromLng: -79.6,
    passenger: { fullName: 'Pat', userId: 'p' },
  });

  it('shows only real positions, and a passenger on board where the driver is', async () => {
    const prisma: any = {
      driverLocationCurrent: {
        findMany: jest.fn().mockResolvedValue([
          ping('moving'),
          ping('old', { recordedAt: new Date(Date.now() - 3600_000) }),
          ping('noGps', { lat: 43.8341, lng: -79.5389 }),
        ]),
      },
      ride: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            trip('r1', 'IN_PROGRESS', 'moving'),
            trip('r2', 'DRIVER_EN_ROUTE', 'old'),
            trip('r3', 'IN_PROGRESS', 'noGps'),
          ])
          .mockResolvedValueOnce([]),
      },
      driverProfile: { count: jest.fn().mockResolvedValue(20) },
    };
    const svc = new (AdminOpsService as any)(prisma, ...Array(9).fill({}));
    const res = await svc.opsMap();

    expect(res.drivers.map((d: any) => [d.driver.id, d.live, d.rideId])).toEqual([
      ['moving', true, 'r1'],
      ['old', false, 'r2'],
    ]);
    expect(res.withoutLocation).toBe(18);
    expect(res.trips.map((t: any) => [t.position, t.lat])).toEqual([
      ['DRIVER', 49.2],
      ['PICKUP', 43.6],
      ['PICKUP', 43.6],
    ]);
  });

  it('keeps the position sent with a trip step, and never fails the step', async () => {
    const upsert = jest.fn().mockResolvedValue({});
    const prisma: any = {
      driverProfile: { findUnique: jest.fn().mockResolvedValue({ id: 'd' }) },
      driverLocationCurrent: { upsert },
    };
    const svc = new TrackingService(prisma, {} as any, {} as any);
    await svc.rememberDriverPosition('u', undefined, undefined);
    await svc.rememberDriverPosition('u', 200, 0);
    expect(upsert).not.toHaveBeenCalled();
    await svc.rememberDriverPosition('u', 49.2, -123.1);
    expect(upsert.mock.calls[0][0].update).toMatchObject({ lat: 49.2, lng: -123.1 });
    upsert.mockRejectedValue(new Error('db'));
    await expect(svc.rememberDriverPosition('u', 1, 1)).resolves.toBeUndefined();
  });
});
