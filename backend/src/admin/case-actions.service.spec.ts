jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../marketplace/driver-cancellation.service', () => ({
  DriverCancellationService: class {},
}));
jest.mock('../email/email-events.service', () => ({
  EmailEventsService: class {},
}));

import { UserRole } from '@prisma/client';
import { ROLE_SEEDS } from '../auth/permissions';
import {
  CaseActionsService,
  type CaseActionType,
} from './case-actions.service';

const boss = { id: 'boss', role: UserRole.SUPER_ADMIN };
const inspector = {
  id: 'insp',
  role: UserRole.ADMIN,
  permissions: ROLE_SEEDS.find((r) => r.slug === 'case-inspector')!
    .permissions as string[],
};

function build(
  over: { status?: string; assigneeId?: string; suspended?: boolean } = {},
) {
  const prisma: any = {
    supportCase: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'case-abc123',
        status: over.status ?? 'OPEN',
        assigneeId: over.assigneeId ?? 'insp',
        createdById: 'pax',
        createdAt: new Date(),
        driver: {
          id: 'drv',
          userId: 'du',
          fullName: 'Dee',
          approvalStatus: 'APPROVED',
          user: {
            email: null,
            phoneE164: '+16045550199',
            isSuspended: over.suspended ?? false,
            suspendedUntil: null,
          },
        },
      }),
    },
    supportCaseNote: { findMany: jest.fn().mockResolvedValue([]) },
    caseEvent: {
      create: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue({ caseId: 'case-abc123' }),
    },
    driverWarning: { count: jest.fn().mockResolvedValue(0) },
    ride: { count: jest.fn().mockResolvedValue(0) },
    user: {
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue({
        email: 'dee@example.com',
        phoneE164: '+16045550199',
        driverProfile: { fullName: 'Dee', approvalStatus: 'APPROVED' },
      }),
    },
    driverProfile: { update: jest.fn() },
    userSession: { updateMany: jest.fn() },
    auditLog: { create: jest.fn() },
    $transaction: jest.fn((jobs) => Promise.all(jobs)),
  };
  const discipline: any = {
    issueWarning: jest.fn().mockResolvedValue({ warningNumber: 2 }),
    terminateDriver: jest.fn(),
  };
  const notifications: any = {
    sendToUser: jest.fn().mockResolvedValue({}),
    textSuspension: jest.fn().mockResolvedValue(undefined),
    textReactivation: jest.fn().mockResolvedValue(undefined),
  };
  const emails: any = {
    sendAccountReactivated: jest.fn().mockResolvedValue(undefined),
  };
  const chats: any = { reply: jest.fn().mockResolvedValue({ alert: 'sent' }) };
  const service = new CaseActionsService(
    prisma,
    discipline,
    notifications,
    emails,
    chats,
  );
  const act = (
    actor: Parameters<CaseActionsService['act']>[0],
    type: CaseActionType,
    days?: number,
  ) => service.act(actor, 'case-abc123', { type, reason: 'Rude', days });
  return { prisma, discipline, notifications, emails, chats, service, act };
}

describe('CaseActionsService', () => {
  it('warns the driver and records it on the case', async () => {
    const { act, discipline, prisma } = build();
    await act(inspector, 'WARNING');
    expect(discipline.issueWarning).toHaveBeenCalledWith(
      'insp',
      'drv',
      expect.objectContaining({ reason: 'Rude', category: 'CONDUCT' }),
    );
    expect(prisma.caseEvent.create.mock.calls[0][0].data).toMatchObject({
      caseId: 'case-abc123',
      actorId: 'insp',
      kind: 'WARNING',
      text: 'Rude',
      data: { warningNumber: 2 },
    });
  });

  it('lets an inspector ask and warn, but not suspend or deactivate', async () => {
    const { act, service, prisma, discipline } = build();
    expect((await service.history(inspector, 'case-abc123')).allowed).toEqual([
      'EXPLANATION_REQUEST',
      'WARNING',
    ]);
    for (const type of ['SUSPENSION', 'DEACTIVATION'] as const) {
      await expect(act(inspector, type)).rejects.toThrow('Your role cannot');
    }
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(discipline.terminateDriver).not.toHaveBeenCalled();
  });

  it("hides another inspector's case", async () => {
    const { act } = build({ assigneeId: 'someone' });
    await expect(act(inspector, 'WARNING')).rejects.toThrow('Case not found');
  });

  it('suspends until a date and signs the driver out', async () => {
    const { act, prisma, notifications } = build();
    await act(boss, 'SUSPENSION', 7);
    expect(notifications.textSuspension).toHaveBeenCalledWith(
      'du',
      '+16045550199',
      'Rude',
      expect.any(String),
    );
    const { data } = prisma.user.update.mock.calls[0][0];
    expect(data.isSuspended).toBe(true);
    expect((data.suspendedUntil - Date.now()) / 86_400_000).toBeCloseTo(7, 2);
    expect(prisma.userSession.updateMany).toHaveBeenCalled();
  });

  it('refuses action on a closed case, except ending a suspension', async () => {
    await expect(
      build({ status: 'RESOLVED' }).act(boss, 'WARNING'),
    ).rejects.toThrow('Reopen the case');
    const closed = build({ status: 'RESOLVED', suspended: true });
    await closed.act(boss, 'REINSTATEMENT');
    expect(closed.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          isSuspended: false,
          suspendedUntil: null,
          suspensionNote: null,
        },
      }),
    );
  });

  it('does not ask a suspended driver, who could not answer', async () => {
    const { act, chats } = build({ suspended: true });
    await expect(act(boss, 'EXPLANATION_REQUEST')).rejects.toThrow('suspended');
    expect(chats.reply).not.toHaveBeenCalled();
  });

  it('ends a suspension on time and records it on the case', async () => {
    const { service, prisma, notifications, emails } = build();
    prisma.user.findMany.mockResolvedValue([{ id: 'du' }]);
    await service.liftEndedSuspensions();
    expect(prisma.caseEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        caseId: 'case-abc123',
        kind: 'SUSPENSION_ENDED',
      }),
    });
    const opts = { isDriver: true, needsReview: false };
    expect(notifications.textReactivation).toHaveBeenCalledWith(
      'du',
      '+16045550199',
      opts,
    );
    expect(emails.sendAccountReactivated).toHaveBeenCalledWith(
      'du',
      'Dee',
      'dee@example.com',
      opts,
    );
  });
});
