jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));

import { NotificationsService } from './notifications.service';

describe('suspension SMS', () => {
  function setup(
    sendSms = jest.fn().mockResolvedValue({ providerMessageId: 'SM1' }),
  ) {
    const create = jest.fn().mockResolvedValue({});
    const prisma: any = {
      isReady: () => Promise.resolve(true),
      notificationDelivery: { create },
    };
    const service = new NotificationsService(prisma, {} as any, undefined, {
      name: 'twilio',
      sendSms,
    });
    return { service, sendSms, create };
  }

  it('sends the reason and shows up in the delivery log only', async () => {
    const { service, sendSms, create } = setup();
    await service.textSuspension('u1', '+16045550199', 'Fraud:\n fake card');
    expect(sendSms).toHaveBeenCalledWith(
      '+16045550199',
      'CAN-RIDE: Your account is suspended. Reason: Fraud: fake card\nTo resolve this, email support@can-rides.ca with your explanation.',
    );
    const { data } = create.mock.calls[0][0];
    expect(data).toMatchObject({ channel: 'sms', status: 'sent' });
    expect(data.title ?? data.body).toBeUndefined();
  });

  it('shortens a long reason to two SMS parts', async () => {
    const { service, sendSms } = setup();
    await service.textSuspension(
      'u1',
      '+16045550199',
      'x'.repeat(900),
      'December 31, 2026',
    );
    expect(sendSms.mock.calls[0][1]).toContain('until December 31, 2026. ');
    expect(sendSms.mock.calls[0][1].length).toBeLessThanOrEqual(306);
  });

  it('logs a failed SMS without throwing', async () => {
    const { service, create } = setup(
      jest.fn().mockRejectedValue(new Error('Invalid phone number')),
    );
    await service.textSuspension('u1', '+1604', 'Fraud');
    expect(create.mock.calls[0][0].data).toMatchObject({
      status: 'failed',
      errorCode: 'Invalid phone number',
    });
  });

  it('does nothing without a phone number', async () => {
    const { service, sendSms, create } = setup();
    await service.textSuspension('u1', null, 'Fraud');
    expect(sendSms).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});
