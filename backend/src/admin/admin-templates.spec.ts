import 'reflect-metadata';
jest.mock('@nestjs/config', () => ({ ConfigService: class {}, ConfigModule: class {} }));
jest.mock('@nestjs/jwt', () => ({ JwtService: class {}, JwtModule: class {} }));
import { AdminOpsService } from './admin.service';

describe('sending a saved template', () => {
  const make = (results: object[]) => {
    const svc: any = Object.create(AdminOpsService.prototype);
    const people = [
      { id: 'a', role: 'DRIVER', driverProfile: { fullName: 'Ali $& Khan' }, passengerProfile: { fullName: 'Other' } },
      { id: 'b', role: 'PASSENGER', driverProfile: null, passengerProfile: { fullName: '' } },
    ];
    svc.prisma = {
      notificationCampaign: { create: jest.fn().mockResolvedValue({ id: 'c' }), update: jest.fn() },
      notificationTemplate: { findUnique: jest.fn().mockResolvedValue({ id: 't' }), create: jest.fn() },
      user: { findMany: jest.fn().mockResolvedValue(people) },
      auditLog: { create: jest.fn() },
    };
    const send = jest.fn();
    results.forEach((r) => send.mockResolvedValueOnce(r));
    svc.notifications = { sendToUser: send };
    return svc;
  };
  const push = { channel: 'push', segment: 'DRIVERS', title: 'Hi {{userName}}', body: 'Hello {{ userName }}' };

  it('fills in each name and reports who could not get it', async () => {
    const svc = make([{ sent: 1, total: 1 }, { sent: 0, skipped: true }]);
    const res = await svc.sendBroadcast('admin', push);
    const sent = svc.notifications.sendToUser.mock.calls.map(([m]: any) => [m.title, m.body]);
    expect(sent).toEqual([
      ['Hi Ali $& Khan', 'Hello Ali $& Khan'],
      ['Hi there', 'Hello there'],
    ]);
    expect(res).toMatchObject({ sent: 1, noContact: 1, failed: 0 });
  });

  it('does not count a push the phone refused as sent', async () => {
    const res = await make([{ sent: 0, total: 1 }, { sent: 0, skipped: true, reason: 'fcm_unconfigured' }])
      .sendBroadcast('admin', push);
    expect(res).toMatchObject({ sent: 0, failed: 2 });
  });

  it('refuses placeholders it cannot fill in, before anything is sent', async () => {
    const svc = make([]);
    await expect(svc.sendBroadcast('admin', { ...push, body: 'Fare {{fare}}' })).rejects.toThrow('{{fare}}');
    await expect(svc.upsertTemplate({ key: 'x', channel: 'push', title: 'T', body: '{{otp}}' })).rejects.toThrow('{{otp}}');
    expect(svc.prisma.notificationCampaign.create).not.toHaveBeenCalled();
  });

  it('does not overwrite another template with the same key', async () => {
    const svc = make([]);
    await expect(svc.upsertTemplate({ key: 'x', channel: 'push', title: 'T', body: 'B' })).rejects.toThrow('already exists');
  });
});
