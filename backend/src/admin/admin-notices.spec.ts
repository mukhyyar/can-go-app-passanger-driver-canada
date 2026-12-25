jest.mock('@nestjs/config', () => ({
  ConfigService: jest.fn().mockImplementation(() => ({ get: jest.fn() })),
}));
jest.mock('@nestjs/jwt', () => ({
  JwtService: jest.fn().mockImplementation(() => ({
    sign: jest.fn(),
    verify: jest.fn(),
  })),
}));

import { AdminOpsService } from './admin.service';

function build(email?: { sendTemplate: jest.Mock }) {
  const count = (n: number) => ({ count: jest.fn().mockResolvedValue(n) });
  const prisma: any = {
    notificationCampaign: {
      create: jest.fn().mockResolvedValue({ id: 'camp-1' }),
      update: jest.fn().mockResolvedValue({}),
    },
    inAppAnnouncement: { create: jest.fn() },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    driverProfile: count(3),
    supportCase: count(2),
    payment: count(4),
    passengerProfile: count(5),
    rating: count(6),
  };
  const notifications: any = {
    logDelivery: jest.fn().mockResolvedValue({}),
    sendToUser: jest.fn(),
  };
  const service = new AdminOpsService(
    prisma,
    { get: jest.fn() } as any,
    notifications,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    { isReady: jest.fn().mockReturnValue(false) } as any,
    {} as any,
    { sendSms: jest.fn() } as any,
    undefined,
    email as any,
  );
  return { service, prisma, notifications };
}

describe('AdminOpsService.sendBroadcast (email)', () => {
  const users = [
    { id: 'u1', email: 'a@example.com' },
    { id: 'u2', email: 'b@example.com' },
    { id: 'u3', email: null },
  ];
  const dto = {
    channel: 'email',
    segment: 'PASSENGERS',
    title: 'Hi <b>there</b>',
    body: 'Line one\nLine two\n\nSecond <script>x</script>',
  };

  it('sends through the email service and logs sent only when delivered', async () => {
    const email = {
      sendTemplate: jest
        .fn()
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false),
    };
    const { service, notifications } = build(email);
    jest.spyOn(service as any, 'resolveSegment').mockResolvedValue(users);

    const res = await service.sendBroadcast('admin-1', dto);

    expect(email.sendTemplate).toHaveBeenCalledTimes(2); // user without email skipped
    expect(email.sendTemplate).toHaveBeenNthCalledWith(
      1,
      'admin_broadcast',
      'a@example.com',
      dto.title,
      expect.any(String),
      { throwOnError: true },
    );
    expect(res.sent).toBe(1);
    expect(res.recipients).toBe(3);
    const statuses = notifications.logDelivery.mock.calls.map(
      (c: any[]) => c[0].status,
    );
    expect(statuses).toEqual(['sent', 'failed']);
  });

  it('escapes the title and body in the email html', async () => {
    const email = { sendTemplate: jest.fn().mockResolvedValue(true) };
    const { service } = build(email);
    jest.spyOn(service as any, 'resolveSegment').mockResolvedValue([users[0]]);

    await service.sendBroadcast('admin-1', dto);

    const html = email.sendTemplate.mock.calls[0][3] as string;
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>there</b>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('Line one<br>Line two');
    expect(html.match(/<p>/g)).toHaveLength(2);
  });

  it('logs failed when the email service throws or is unavailable', async () => {
    const email = { sendTemplate: jest.fn().mockRejectedValue(new Error('x')) };
    const a = build(email);
    jest.spyOn(a.service as any, 'resolveSegment').mockResolvedValue([users[0]]);
    expect((await a.service.sendBroadcast('admin-1', dto)).sent).toBe(0);
    expect(a.notifications.logDelivery.mock.calls[0][0].status).toBe('failed');

    const b = build(undefined);
    jest.spyOn(b.service as any, 'resolveSegment').mockResolvedValue([users[0]]);
    expect((await b.service.sendBroadcast('admin-1', dto)).sent).toBe(0);
    expect(b.notifications.logDelivery.mock.calls[0][0].status).toBe('failed');
  });
});
