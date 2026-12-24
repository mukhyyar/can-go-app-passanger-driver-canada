jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));

import { SupportChatService, supportChatRole } from './support-chat.service';

const driver = {
  id: 'u1',
  email: 'dee@test.ca',
  phoneE164: null,
  isSuspended: false,
  passengerProfile: null,
  driverProfile: { fullName: 'Dee', drivingEnabled: true },
};

function build(chat: { seenAt?: Date | null } = {}) {
  const row = { id: 'c1', seenAt: null, ...chat };
  const prisma: any = {
    user: { findUnique: jest.fn().mockResolvedValue(driver) },
    supportChat: {
      upsert: jest.fn().mockResolvedValue(row),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn(),
    },
    supportChatMessage: {
      create: jest.fn(({ data }) => Promise.resolve({ id: 'm1', ...data })),
    },
    caseEvent: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    },
    auditLog: { create: jest.fn() },
  };
  const notifications: any = {
    sendToUser: jest.fn().mockResolvedValue({ sent: 1 }),
  };
  return {
    prisma,
    notifications,
    service: new SupportChatService(prisma, notifications),
  };
}

describe('SupportChatService', () => {
  it('only treats its two ids as support chats', () => {
    expect(supportChatRole('support-driver')).toBe('DRIVER');
    expect(supportChatRole('support-passenger')).toBe('PASSENGER');
    expect(supportChatRole('cmabc123')).toBeNull();
  });

  it('gives the driver app an open, unlocked chat', async () => {
    const res = await build().service.thread('u1', 'DRIVER');
    expect(res).toMatchObject({
      messages: [],
      isLocked: false,
      driverUserId: 'u1',
    });
  });

  it('refuses a chat for a role the person does not have', async () => {
    const { service, prisma } = build();
    await expect(service.send('u1', 'PASSENGER', 'hi')).rejects.toThrow(
      'Not a chat participant',
    );
    expect(prisma.supportChatMessage.create).not.toHaveBeenCalled();
  });

  it('marks the chat as waiting until support replies', async () => {
    const { service, prisma } = build();
    await service.send('u1', 'DRIVER', 'Where is my payout?');
    expect(prisma.supportChat.upsert.mock.calls[0][0].update).toMatchObject({
      waitingSince: expect.any(Date),
    });
    await service.reply('admin', 'u1', 'DRIVER', 'Checking');
    expect(prisma.supportChat.upsert.mock.calls[1][0].update).toMatchObject({
      waitingSince: null,
    });
  });

  it('sends an alert the released driver app opens as a chat', async () => {
    const { service, notifications } = build();
    const res = await service.reply('admin', 'u1', 'DRIVER', 'Hello');
    expect(res.alert).toBe('sent');
    expect(notifications.sendToUser).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        targetRole: 'DRIVER',
        data: expect.objectContaining({
          type: 'chat',
          rideId: 'support-driver',
        }),
      }),
    );
  });

  it('sends no alert while the person has the chat open', async () => {
    const { service, notifications } = build({ seenAt: new Date() });
    const res = await service.reply('admin', 'u1', 'DRIVER', 'Hello');
    expect(res.alert).toBe('viewing');
    expect(notifications.sendToUser).not.toHaveBeenCalled();
  });
});
