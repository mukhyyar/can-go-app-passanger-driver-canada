jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('@nestjs/jwt', () => ({ JwtService: class {} }));

import { UserRole } from '@prisma/client';
import { renderAccountSuspended } from '../email/templates/account_suspended';
import { AdminOpsService } from './admin.service';

describe('suspending an account', () => {
  function setup(user: Record<string, unknown> = {}) {
    const row = {
      id: 'u1',
      role: UserRole.PASSENGER,
      email: 'pat@example.com',
      phoneE164: '+16045550199',
      isSuspended: false,
      passengerProfile: { fullName: 'Pat' },
      driverProfile: null,
      ...user,
    };
    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue(row),
        update: jest.fn(({ data }: any) =>
          Promise.resolve({ ...row, ...data }),
        ),
      },
      userSession: { updateMany: jest.fn().mockResolvedValue({}) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const push = jest.fn().mockResolvedValue({ sent: 1 });
    const text = jest.fn().mockResolvedValue(undefined);
    const mail = jest.fn().mockResolvedValue(undefined);
    const back = jest.fn().mockResolvedValue(undefined);
    const textBack = jest.fn().mockResolvedValue(undefined);
    const args: any[] = Array(13).fill({});
    args[0] = prisma;
    args[2] = {
      sendToUser: push,
      textSuspension: text,
      textReactivation: textBack,
    };
    args[12] = { sendAccountSuspended: mail, sendAccountReactivated: back };
    const service: AdminOpsService = new (AdminOpsService as any)(...args);
    return { service, prisma, push, text, mail, back, textBack };
  }

  it('tells the person by push, SMS and email', async () => {
    const { service, push, text, mail } = setup();
    await service.setSuspended('admin', 'u1', true, 'Fraud: fake card');
    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        title: 'Account Suspended',
        body: 'Your CAN-RIDE account is suspended: Fraud: fake card',
      }),
    );
    expect(text).toHaveBeenCalledWith('u1', '+16045550199', 'Fraud: fake card');
    expect(mail).toHaveBeenCalledWith(
      'u1',
      'Pat',
      'pat@example.com',
      'Fraud: fake card',
      false,
    );
  });

  it('stays silent when asked to, or when nothing changed', async () => {
    const quiet = setup();
    await quiet.service.bulkSetSuspended(
      'admin',
      ['u1'],
      true,
      'Duplicate',
      undefined,
      false,
    );
    const again = setup({ isSuspended: true });
    await again.service.setSuspended('admin', 'u1', true, 'Duplicate');
    // The reason stays hidden at sign-in too.
    expect(
      quiet.prisma.user.update.mock.calls[0][0].data.suspensionNote,
    ).toBeNull();
    for (const { push, text, mail } of [quiet, again]) {
      expect(text).not.toHaveBeenCalled();
      expect(push).not.toHaveBeenCalled();
      expect(mail).not.toHaveBeenCalled();
    }
  });

  it('still suspends when the push fails', async () => {
    const { service, push } = setup();
    push.mockRejectedValue(new Error('FCM down'));
    await expect(
      service.setSuspended('admin', 'u1', true, 'Duplicate'),
    ).resolves.toEqual({ id: 'u1', isSuspended: true });
  });

  it('tells them when the account is active again', async () => {
    const { service, push, text, mail, back, textBack } = setup({
      isSuspended: true,
    });
    await service.setSuspended('admin', 'u1', false, 'Cleared');
    expect(push.mock.calls[0][0].title).toBe('Account Reactivated');
    expect(text).not.toHaveBeenCalled();
    expect(mail).not.toHaveBeenCalled();
    const opts = { isDriver: false, needsReview: false };
    expect(textBack).toHaveBeenCalledWith('u1', '+16045550199', opts);
    expect(back).toHaveBeenCalledWith('u1', 'Pat', 'pat@example.com', opts);
  });

  it('warns a driver who still needs approval', async () => {
    for (const [approvalStatus, needsReview] of [
      ['SUSPENDED', true],
      ['APPROVED', false],
    ]) {
      const { service, back } = setup({
        isSuspended: true,
        role: UserRole.DRIVER,
        driverProfile: { fullName: 'Dee', approvalStatus },
      });
      await service.setSuspended('admin', 'u1', false, 'Cleared');
      expect(back.mock.calls[0][3]).toEqual({ isDriver: true, needsReview });
    }
  });

  it('words the email for a passenger or a driver', () => {
    const html = (isDriver: boolean) =>
      renderAccountSuspended({ name: 'Pat', reason: 'x', isDriver }, '').html;
    expect(html(false)).not.toContain('driver account');
    expect(html(false)).toContain('book rides');
    expect(html(true)).toContain('driver account');
    expect(html(true)).toContain('How to resolve this');
  });
});
