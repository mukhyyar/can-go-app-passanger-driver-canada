import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { ReportsService } from './reports.service';

const ride = (id: string, over: object = {}) => ({
  id,
  status: 'PASSENGER_CANCELLED',
  serviceType: 'PER_HOUR',
  fromLabel: 'Montréal, "Old Port"',
  toLabel: null,
  pickupAt: new Date('2026-01-10T03:30:00.000Z'),
  currency: 'CAD',
  adults: 2,
  isRoundTrip: false,
  promoCode: null,
  createdAt: new Date('2026-01-09T14:00:00.000Z'),
  assignedDriverId: 'd1',
  priceSnapshot: null,
  passenger: { fullName: 'Pat', user: null },
  financial: null,
  ...over,
});

function setup(rides: Array<{ id: string }> = []) {
  const table = {
    count: jest.fn().mockResolvedValue(rides.length),
    findMany: jest.fn(
      (args: {
        skip?: number;
        take?: number;
        where?: { id?: { in: string[] } };
      }) => {
        const ids = args.where?.id?.in;
        // Batches come back in no particular order.
        if (ids) {
          return Promise.resolve(
            rides.filter((r) => ids.includes(r.id)).reverse(),
          );
        }
        const skip = args.skip ?? 0;
        return Promise.resolve(
          rides.slice(skip, args.take ? skip + args.take : undefined),
        );
      },
    ),
    groupBy: jest.fn().mockResolvedValue([{ serviceType: 'PER_HOUR' }]),
  };
  const driverProfile = {
    count: jest.fn().mockResolvedValue(0),
    findMany: jest
      .fn()
      .mockResolvedValue([{ id: 'd1', fullName: 'Dana', user: null }]),
  };
  const service = new ReportsService({
    ride: table,
    payment: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest
        .fn()
        .mockResolvedValue([
          { status: 'requires_payment', provider: 'stripe' },
        ]),
    },
    driverProfile,
  } as unknown as PrismaService);
  return { service, table, driverProfile };
}

async function text(pieces: AsyncGenerator<string>) {
  let out = '';
  for await (const p of pieces) out += p;
  return out;
}

describe('ReportsService', () => {
  it('describes all four reports with readable filter choices', async () => {
    const { datasets } = await setup().service.schema();
    expect(datasets.map((d) => d.kind)).toEqual([
      'rides',
      'finance',
      'drivers',
      'users',
    ]);
    const options = (kind: string, key: string) =>
      datasets.find((d) => d.kind === kind)!.filters.find((f) => f.key === key)!
        .options;
    expect(options('finance', 'status')).toEqual([
      { value: 'requires_payment', label: 'Requires Payment' },
    ]);
    expect(options('drivers', 'approvalStatus')[0].label).toBe('Pending KYC');
  });

  it('returns one page, newest first, with the total', async () => {
    const { service, table } = setup(
      Array.from({ length: 60 }, (_, i) => ride(`r${i}`)),
    );
    const r = await service.page('rides', { page: '3', pageSize: '25' });
    expect([r.rows.length, r.total, r.page, r.totalPages]).toEqual([
      10, 60, 3, 3,
    ]);
    expect(r.rows[0]).toMatchObject({
      status: 'Passenger Cancelled',
      serviceType: 'Per Hour',
      passenger: 'Pat',
      driver: 'Dana',
      fare: null,
    });
    expect(table.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    );
    // A page past the end shows the last one.
    expect((await service.page('rides', { page: '99' })).page).toBe(3);
  });

  it('downloads every match, past the old 500 limit, in order', async () => {
    const { service } = setup(
      Array.from({ length: 1234 }, (_, i) => ride(`r${i}`)),
    );
    const csv = await text(await service.csv('rides', { fields: 'id' }));
    const lines = csv.trimEnd().split('\r\n');
    expect(lines).toHaveLength(1235);
    expect(lines.slice(1)).toEqual(
      Array.from({ length: 1234 }, (_, i) => `"r${i}"`),
    );
  });

  it('writes readable headings, Toronto time and safe cells', async () => {
    const { service } = setup([
      ride('r1', { passenger: { fullName: '=HYPERLINK("x")', user: null } }),
    ]);
    const csv = await text(
      await service.csv('rides', {
        fields: 'passenger,from,to,pickupAt,isRoundTrip',
      }),
    );
    expect(csv).toBe(
      '\uFEFF"Passenger","Pickup Location","Drop-off Location","Pickup Time (Toronto)","Round Trip"\r\n' +
        '"\'=HYPERLINK(""x"")","Montréal, ""Old Port""","","2026-01-09 22:30","No"\r\n',
    );
  });

  it('uses whole Toronto days, also when the clocks change', async () => {
    const { service, table } = setup();
    await service.page('rides', { from: '2026-03-08', to: '2026-03-08' });
    expect(table.count).toHaveBeenCalledWith({
      where: {
        AND: [
          { createdAt: { gte: new Date('2026-03-08T05:00:00.000Z') } },
          { createdAt: { lt: new Date('2026-03-09T04:00:00.000Z') } },
        ],
      },
    });
  });

  it('finds rides by code and by the driver’s name', async () => {
    const { service, table } = setup();
    await service.page('rides', { q: 'CG-RIDE-AB12C', status: 'COMPLETED' });
    const { where } = table.count.mock.calls[0][0] as {
      where: { AND: [object, { OR: object[] }] };
    };
    expect(where.AND[0]).toEqual({ status: 'COMPLETED' });
    expect(where.AND[1].OR).toEqual(
      expect.arrayContaining([
        { id: { contains: 'AB12C', mode: 'insensitive' } },
        { assignedDriverId: { in: ['d1'] } },
      ]),
    );
  });

  it.each([
    ['unknown', {}],
    ['rides', { fields: '' }],
    ['rides', { fields: 'id,notARealCol' }],
    ['rides', { sort: 'driver' }],
    ['rides', { status: 'NOPE' }],
    ['finance', { from: '2026-02-10', to: '2026-02-01' }],
    ['finance', { from: '2026-02-31' }],
  ])('refuses %s %j', async (kind, query) => {
    await expect(setup().service.csv(kind, query)).rejects.toThrow(
      BadRequestException,
    );
  });
});
