import { UserRole } from '@prisma/client';
import { AdminNoticesService } from './notices.service';

const day = (n: number) => new Date(Date.UTC(2026, 11, n));

function build(
  reads: Array<{ kind: string; itemId: string; readAt: Date }> = [],
) {
  const empty = () => ({
    count: jest.fn().mockResolvedValue(0),
    findMany: jest.fn().mockResolvedValue([]),
  });
  const prisma: any = {
    adminNoticeRead: {
      findMany: jest.fn().mockResolvedValue(reads),
      upsert: jest.fn(),
    },
    notificationDelivery: {
      ...empty(),
      findFirst: jest.fn(),
      updateMany: jest.fn(),
    },
    driverProfile: empty(),
    supportCase: empty(),
    supportChat: empty(),
    payment: empty(),
    passengerProfile: empty(),
    rating: empty(),
  };
  return { prisma, service: new AdminNoticesService(prisma) };
}

const boss = { id: 'boss', role: UserRole.SUPER_ADMIN };
const rating = (id: string, createdAt: Date) => ({
  id,
  stars: 1,
  comment: 'Late',
  rideId: 'ride-12345',
  createdAt,
});

describe('AdminNoticesService', () => {
  it('counts everything unread, not only the listed items', async () => {
    const { service, prisma } = build();
    prisma.rating.count.mockResolvedValue(214);
    prisma.rating.findMany.mockResolvedValue([rating('r1', day(2))]);
    prisma.notificationDelivery.count.mockResolvedValue(3);
    const res = await service.list(boss);
    expect(res.unread).toBe(217);
    expect(res.items[0]).toMatchObject({ kind: 'rating', id: 'r1' });
  });

  it('drops opened items from the count, unless they changed since', async () => {
    const { service, prisma } = build([
      { kind: 'rating', itemId: 'r1', readAt: day(5) },
      { kind: 'rating', itemId: 'r2', readAt: day(5) },
    ]);
    prisma.rating.count.mockResolvedValue(10);
    prisma.rating.findMany
      .mockResolvedValueOnce([rating('r1', day(2)), rating('r2', day(6))])
      .mockResolvedValueOnce([]);
    expect((await service.list(boss)).unread).toBe(9);
    expect(prisma.rating.findMany.mock.calls[1][0].where.AND).toContainEqual({
      id: { notIn: ['r1'] },
    });
  });

  it('only queries what the role allows, and only own cases', async () => {
    const { service, prisma } = build();
    await service.list({
      id: 'insp',
      role: UserRole.ADMIN,
      permissions: ['cases.view', 'chat.view'],
    });
    expect(prisma.supportCase.count.mock.calls[0][0].where.AND).toContainEqual({
      assigneeId: 'insp',
    });
    expect(
      prisma.notificationDelivery.count.mock.calls[0][0].where,
    ).toMatchObject({
      userId: 'insp',
      templateKey: { in: ['admin.chat_message', 'admin.case_assigned'] },
    });
    for (const m of ['driverProfile', 'payment', 'passengerProfile', 'rating'])
      expect(prisma[m].count).not.toHaveBeenCalled();
  });

  it('announces a new passenger or driver complaint before it is late', async () => {
    const { service, prisma } = build();
    prisma.supportCase.count.mockResolvedValueOnce(1).mockResolvedValue(0);
    prisma.supportCase.findMany.mockResolvedValueOnce([
      {
        id: 'case-abc123',
        title: 'Ride report (DRIVER): Threat',
        type: 'SAFETY',
        createdById: 'u-driver',
        createdAt: day(3),
        passenger: { userId: 'u-pass', fullName: 'Pat' },
        driver: { userId: 'u-driver', fullName: 'Dee' },
      },
    ]);
    const res = await service.list(boss);
    expect(res.unread).toBe(1);
    expect(res.items[0]).toMatchObject({
      kind: 'case',
      title: 'New safety case: Ride report (DRIVER): Threat',
      detail: 'Driver Dee · #CASE-ABC123',
      href: '/cases?case=case-abc123',
    });
  });

  it("never marks another admin's message", async () => {
    const { service, prisma } = build();
    prisma.notificationDelivery.findFirst.mockResolvedValue(null);
    await service.markRead(boss, 'message', 'm1');
    expect(prisma.notificationDelivery.findFirst).toHaveBeenCalledWith({
      where: { id: 'm1', userId: 'boss' },
    });
    expect(prisma.notificationDelivery.updateMany).not.toHaveBeenCalled();
  });
});
