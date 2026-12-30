import type { PrismaService } from '../prisma/prisma.service';
import { PlaceAnalyticsService } from './place-analytics.service';

const TORONTO = { fromLat: 43.6453, fromLng: -79.3806 };
const MISSISSAUGA = { fromLat: 43.5931, fromLng: -79.6424 };
const MARKHAM = { fromLat: 43.8561, fromLng: -79.337 };
const KARACHI = { fromLat: 24.8607, fromLng: 67.0011 };

const today = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto',
}).format(new Date());

const ride = (over: object) => ({
  passengerId: 'p1',
  ...TORONTO,
  toLat: 43.6777,
  toLng: -79.6248,
  status: 'COMPLETED',
  serviceType: 'RIDE',
  vehicles: ['economy'],
  promoCode: null,
  current: true,
  bucket: today,
  dow: 1,
  hour: 9,
  paid: '50.00',
  offered: true,
  first: false,
  ...over,
});

describe('PlaceAnalyticsService', () => {
  const rows = [
    ride({ first: true, promoCode: 'HI' }),
    ride({ paid: null, status: 'PASSENGER_CANCELLED' }),
    ride({ passengerId: 'p2', ...MISSISSAUGA, first: true, vehicles: [] }),
    ride({
      passengerId: 'p3',
      ...MARKHAM,
      status: 'EXPIRED',
      offered: false,
      paid: null,
    }),
    ride({
      passengerId: 'p3',
      ...MARKHAM,
      status: 'WAITING_FOR_OFFERS',
      offered: false,
      paid: null,
    }),
    ride({
      passengerId: 'p4',
      ...KARACHI,
      toLat: null,
      toLng: null,
      paid: null,
    }),
    ride({ current: false }),
    ride({ ...MISSISSAUGA, current: false }),
    ride({ ...MISSISSAUGA, current: false }),
  ];
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue(rows),
    user: { count: jest.fn().mockResolvedValue(7) },
    catalogItem: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ slug: 'vc-economy', title: 'Economy' }]),
    },
  };
  const service = new PlaceAnalyticsService(prisma as unknown as PrismaService);
  const kpi = (r: Awaited<ReturnType<typeof service.report>>, key: string) =>
    r.kpis.find((k) => k.key === key);

  it('adds up the whole period', async () => {
    const r = await service.report({ range: '30d' });
    expect(kpi(r, 'bookings')).toMatchObject({ value: 6, previous: 3 });
    expect(kpi(r, 'customers')?.value).toBe(4);
    expect(kpi(r, 'newCustomers')?.value).toBe(2);
    expect(kpi(r, 'signups')?.value).toBe(7);
    expect(kpi(r, 'revenue')?.value).toBe(100);
    // A request still waiting for its first offer is not a failure yet.
    expect(kpi(r, 'noOffers')?.value).toBe(1);
    expect(r.trend.at(-1)).toMatchObject({ date: today, bookings: 6 });
    expect(r.vehicles).toEqual([{ label: 'Economy', value: 5 }]);
    expect(r.promos).toEqual([{ code: 'HI', bookings: 1, newCustomers: 1 }]);
    expect(r.routes[0]).toEqual({ label: 'Markham → Mississauga', value: 2 });
  });

  it('groups by zone, city and area', async () => {
    const names = async (by: string) =>
      (await service.report({ by })).places.map((p) => [
        p.name,
        p.within,
        p.bookings,
        p.previous,
      ]);
    expect(await names('zone')).toEqual([
      ['Toronto', 'ON', 2, 1],
      ['York', 'ON', 2, 0],
      ['Peel', 'ON', 1, 2],
      ['Outside Canada', '', 1, 0],
    ]);
    expect(await names('city')).toContainEqual([
      'Mississauga',
      'Peel, ON',
      1,
      2,
    ]);
    expect(await names('area')).toContainEqual(['L5B', 'Mississauga', 1, 2]);
  });

  it('looks inside one place', async () => {
    const zones = (await service.report({})).places;
    const peel = zones.find((p) => p.name === 'Peel')!;
    const r = await service.report({ place: peel.id, by: 'city' });
    expect(r.path).toEqual([{ id: peel.id, name: 'Peel' }]);
    expect(r.places.map((p) => p.name)).toEqual(['Mississauga']);
    expect(kpi(r, 'bookings')).toMatchObject({ value: 1, previous: 2 });
    // Accounts have no place, so sign-ups are only shown for everything.
    expect(kpi(r, 'signups')).toBeUndefined();

    const area = await service.report({ place: 'L5B', by: 'area' });
    expect(area.path.map((p) => p.name)).toEqual([
      'Peel',
      'Mississauga',
      'L5B',
    ]);
  });
});
