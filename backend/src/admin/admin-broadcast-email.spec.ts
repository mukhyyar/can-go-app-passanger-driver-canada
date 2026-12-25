jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('@nestjs/jwt', () => ({ JwtService: class {} }));

import { AdminOpsService } from './admin.service';
import { EmailService } from '../email/email.service';

/** The real email service, with only the relay's HTTP answer faked. */
describe('email broadcast', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    jest.useRealTimers();
  });

  function setup(status: number, reply: object, enabled = true) {
    const relay = jest.fn().mockImplementation(() =>
      Promise.resolve({
        ok: status < 400,
        status,
        json: () => Promise.resolve(reply),
      }),
    );
    global.fetch = relay as any;
    const settings: Record<string, unknown> = {
      'email.enabled': enabled,
      'email.relayUrl': 'https://relay.test/',
      'email.relayKey': 'k',
      'email.fromAddress': 'Can Ride <no-reply@example.com>',
    };
    const config: any = { get: (k: string) => settings[k] };
    const prisma: any = {
      notificationCampaign: {
        create: jest.fn().mockResolvedValue({ id: 'c1' }),
        update: jest.fn(),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'driver', email: 'd@example.com', role: 'DRIVER' },
          { id: 'rider', email: 'p@example.com', role: 'PASSENGER' },
          { id: 'phone-only', email: null, role: 'PASSENGER' },
        ]),
      },
      auditLog: { create: jest.fn() },
    };
    const logDelivery = jest.fn().mockResolvedValue({});
    const args: any[] = Array(13).fill({});
    args[0] = prisma;
    args[2] = { logDelivery };
    args[11] = new EmailService(config, prisma);
    const service: AdminOpsService = new (AdminOpsService as any)(...args);
    const send = () =>
      service.sendBroadcast('admin', {
        channel: 'email',
        segment: 'ALL',
        title: 'Hello',
        body: 'News',
      });
    return { send, relay, logDelivery };
  }

  it('emails drivers and passengers, and counts people without an address', async () => {
    const { send, relay, logDelivery } = setup(200, { ok: true, id: 'm1' });
    await expect(send()).resolves.toMatchObject({
      sent: 2,
      failed: 0,
      noContact: 1,
      recipients: 3,
    });
    expect(relay.mock.calls.map((c) => JSON.parse(c[1].body).to)).toEqual([
      'd@example.com',
      'p@example.com',
    ]);
    expect(logDelivery).toHaveBeenCalledTimes(2);
  });

  it('reports and logs why the mail server refused', async () => {
    jest.useFakeTimers();
    const { send, logDelivery } = setup(403, {
      ok: false,
      error: 'IP not allowed',
    });
    const result = send();
    await jest.advanceTimersByTimeAsync(10_000);
    await expect(result).resolves.toMatchObject({
      sent: 0,
      failed: 2,
      error: 'IP not allowed',
    });
    expect(logDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        errorCode: 'IP not allowed',
      }),
    );
  });

  it('says so when email is turned off on the server', async () => {
    const { send, relay } = setup(200, { ok: true }, false);
    const result = await send();
    expect(result.failed).toBe(2);
    expect(result.error).toContain('turned off');
    expect(relay).not.toHaveBeenCalled();
  });
});
