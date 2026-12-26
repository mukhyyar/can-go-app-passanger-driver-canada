import 'reflect-metadata';
jest.mock('@nestjs/config', () => ({ ConfigService: class {}, ConfigModule: class {} }));
jest.mock('@nestjs/jwt', () => ({ JwtService: class {}, JwtModule: class {} }));
import { AdminOpsService } from './admin.service';

describe('ride chats in the portal', () => {
  const make = (prisma: any) => {
    const svc: any = Object.create(AdminOpsService.prototype);
    svc.prisma = prisma;
    svc.notifications = { sendToUser: jest.fn().mockResolvedValue({}) };
    return svc;
  };
  const ride = {
    id: 'old1', status: 'PASSENGER_CANCELLED', assignedDriverId: null,
    passenger: { fullName: 'Pat', userId: 'p' },
    selectedOffer: { driver: { fullName: 'Dan', userId: 'd' } },
  };

  it('lists the chat with the newest message first', async () => {
    const thread = (id: string) => ({ id, rideId: id, ride, messages: [], _count: { messages: 1 }, createdAt: new Date() });
    const svc = make({
      chatMessage: { groupBy: jest.fn().mockResolvedValue([{ threadId: 'b' }, { threadId: 'a' }]) },
      chatThread: { findMany: jest.fn().mockResolvedValue([thread('a'), thread('b')]) },
    });
    expect((await svc.listChatThreads()).map((t: any) => t.id)).toEqual(['b', 'a']);
  });

  it('points from a finished ride to the one the passenger is on', async () => {
    const svc = make({
      ride: { findUnique: jest.fn().mockResolvedValue(ride), findFirst: jest.fn().mockResolvedValue({ id: 'new2' }) },
      chatThread: { findUnique: jest.fn().mockResolvedValue(null) },
    });
    const res = await svc.getChatThreadByRide('old1');
    expect(res.ended).toBe(true);
    expect(res.currentRide.id).toBe('new2');
  });

  it('marks a support message as support and tells both people', async () => {
    const create = jest.fn(({ data }: any) => Promise.resolve({ id: 'm', ...data }));
    const svc = make({
      ride: { findUnique: jest.fn().mockResolvedValue(ride) },
      chatThread: { upsert: jest.fn().mockResolvedValue({ id: 't' }) },
      chatMessage: { create },
      auditLog: { create: jest.fn() },
    });
    const res = await svc.sendChatMessage('admin', 'old1', ' hello ');
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].data.body).toBe('<!--role:SUPPORT-->hello');
    expect(res.body).toBe('hello');
    expect(svc.notifications.sendToUser.mock.calls.map(([a]: any) => a.userId)).toEqual(['p', 'd']);
  });
});
