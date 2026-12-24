jest.mock('@nestjs/config', () => ({
  ConfigService: jest.fn().mockImplementation(() => ({
    get: jest.fn(),
  })),
}));
jest.mock('@nestjs/jwt', () => ({
  JwtService: jest.fn().mockImplementation(() => ({
    sign: jest.fn(),
    verify: jest.fn(),
  })),
}));

import { AdminOpsService } from './admin.service';
import { ROLE_SEEDS } from '../auth/permissions';
import { SupportCaseStatus, SupportCaseType, UserRole } from '@prisma/client';

const lead = (id = 'lead-1') => ({ id, role: UserRole.SUPER_ADMIN });

describe('AdminOpsService - Support Case Management & Assignment', () => {
  let service: AdminOpsService;
  let prisma: any;

  beforeEach(() => {
    prisma = {
      supportCase: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      caseEvent: { createMany: jest.fn() },
      supportCaseNote: {
        create: jest.fn().mockResolvedValue({ id: 'note-1' }),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        findFirst: jest.fn().mockResolvedValue({ id: 'admin-1' }),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({ id: 'audit-1' }),
      },
      notificationDelivery: { create: jest.fn(), updateMany: jest.fn() },
    };

    const mockConfig = { get: jest.fn() } as any;
    const mockNotifications = {} as any;
    const mockLaunchGate = {} as any;
    const mockFirebase = {} as any;
    const mockPasswords = {} as any;
    const mockTokens = {} as any;
    const mockStorage = { isReady: jest.fn().mockReturnValue(false) } as any;
    const mockPayments = {} as any;
    const mockSms = {} as any;

    service = new AdminOpsService(
      prisma,
      mockConfig,
      mockNotifications,
      mockLaunchGate,
      mockFirebase,
      mockPasswords,
      mockTokens,
      mockStorage,
      mockPayments,
      mockSms,
    );
  });

  describe('listCases', () => {
    it('filters unassigned cases when queue=unassigned and includes contact relations', async () => {
      await service.listCases(lead(), { queue: 'unassigned' });
      expect(prisma.supportCase.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { assigneeId: null },
          include: expect.objectContaining({
            assignee: expect.any(Object),
            passenger: expect.objectContaining({
              select: expect.objectContaining({
                user: expect.objectContaining({
                  select: { id: true, email: true, phoneE164: true },
                }),
              }),
            }),
            driver: expect.objectContaining({
              select: expect.objectContaining({
                user: expect.objectContaining({
                  select: { id: true, email: true, phoneE164: true },
                }),
              }),
            }),
            ride: expect.any(Object),
            payment: expect.any(Object),
            notes: expect.any(Object),
          }),
        }),
      );
    });

    it('filters assigned to admin when queue=assigned and adminId is given', async () => {
      await service.listCases(lead('admin-123'), { queue: 'assigned' });
      expect(prisma.supportCase.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { assigneeId: 'admin-123' },
        }),
      );
    });

    it('filters open cases when queue=open', async () => {
      await service.listCases(lead(), { queue: 'open' });
      expect(prisma.supportCase.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: {
              in: [
                SupportCaseStatus.OPEN,
                SupportCaseStatus.PENDING,
                SupportCaseStatus.UNDER_REVIEW,
                SupportCaseStatus.ASSIGNED,
                SupportCaseStatus.ESCALATED,
                SupportCaseStatus.LEGAL_ISSUE,
              ],
            },
          },
        }),
      );
    });

    it('filters escalated cases when queue=escalated', async () => {
      await service.listCases(lead(), { queue: 'escalated' });
      expect(prisma.supportCase.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: SupportCaseStatus.ESCALATED },
        }),
      );
    });
  });

  describe('listCaseAssignees', () => {
    it('offers only active people whose role can work on cases', async () => {
      await service.listCaseAssignees();
      const { where, select } = prisma.user.findMany.mock.calls[0][0];
      expect(where).toEqual({
        isSuspended: false,
        archivedAt: null,
        OR: [
          { role: UserRole.SUPER_ADMIN },
          {
            role: UserRole.ADMIN,
            adminRole: {
              permissions: { some: { permission: 'cases.manage' } },
            },
          },
        ],
      });
      expect(select).toMatchObject({ adminName: true, adminRole: {} });
    });
  });

  describe('Case Inspector', () => {
    const seed = ROLE_SEEDS.find((r) => r.slug === 'case-inspector')!;
    const inspector = {
      id: 'insp-1',
      role: UserRole.ADMIN,
      permissions: [...seed.permissions],
    };
    const owned = {
      id: 'case-1',
      status: SupportCaseStatus.ASSIGNED,
      assigneeId: 'insp-1',
      notes: [{ id: 'n1', authorId: 'boss', body: 'Please call them' }],
    };

    it('has no right to see every case or to assign', () => {
      expect(seed.permissions).toContain('cases.manage');
      expect(seed.permissions).not.toContain('cases.view_all');
      expect(seed.permissions).not.toContain('cases.assign');
    });

    it.each(['open', 'unassigned', 'all', 'resolved', undefined])(
      'lists only their own cases in the %s queue',
      async (queue) => {
        await service.listCases(inspector, { queue });
        expect(
          prisma.supportCase.findMany.mock.calls[0][0].where.assigneeId,
        ).toBe('insp-1');
      },
    );

    it('cannot open or change a case assigned to someone else', async () => {
      prisma.supportCase.findUnique.mockResolvedValue({
        ...owned,
        assigneeId: 'insp-2',
      });
      await expect(service.getCase(inspector, 'case-1')).rejects.toThrow(
        'Case not found',
      );
      await expect(
        service.updateCase(inspector, 'case-1', { note: 'hi' }),
      ).rejects.toThrow('Case not found');
      expect(prisma.supportCase.update).not.toHaveBeenCalled();
      expect(prisma.supportCaseNote.create).not.toHaveBeenCalled();
    });

    it('can resolve and note their own case, but not hand it over', async () => {
      prisma.supportCase.findUnique.mockResolvedValue(owned);
      prisma.supportCase.update.mockResolvedValue(owned);
      await service.updateCase(inspector, 'case-1', {
        status: SupportCaseStatus.RESOLVED,
        note: 'Refund agreed',
      });
      expect(prisma.supportCase.update).toHaveBeenCalledTimes(1);
      expect(prisma.supportCaseNote.create).toHaveBeenCalledTimes(1);

      for (const assigneeId of ['insp-2', null]) {
        await expect(
          service.updateCase(inspector, 'case-1', { assigneeId }),
        ).rejects.toThrow('cannot assign');
      }
      expect(prisma.supportCase.update).toHaveBeenCalledTimes(1);
    });

    it('keeps a case they open themselves', async () => {
      prisma.supportCase.create.mockResolvedValue({ id: 'case-9' });
      await service.createCase(inspector, { title: 'New' });
      expect(prisma.supportCase.create.mock.calls[0][0].data).toMatchObject({
        assigneeId: 'insp-1',
        status: SupportCaseStatus.ASSIGNED,
      });
      await service.createCase(lead(), { title: 'New' });
      expect(
        prisma.supportCase.create.mock.calls[1][0].data,
      ).not.toHaveProperty('assigneeId');
    });

    it('refuses to assign to someone who cannot work on cases', async () => {
      prisma.supportCase.findUnique.mockResolvedValue(owned);
      prisma.user.findFirst.mockResolvedValue(null);
      await expect(
        service.updateCase(lead(), 'case-1', { assigneeId: 'analyst-1' }),
      ).rejects.toThrow('cannot work on cases');
      expect(prisma.supportCase.update).not.toHaveBeenCalled();
    });

    it('shows who wrote each note', async () => {
      prisma.supportCase.findUnique.mockResolvedValue(owned);
      prisma.user.findMany.mockResolvedValue([
        { id: 'boss', adminName: 'Sam Lead', email: 'sam@example.com' },
      ]);
      const res = await service.getCase(inspector, 'case-1');
      expect(res.notes[0].authorName).toBe('Sam Lead');
    });

    it('keeps full case access for the roles that had it', () => {
      for (const r of ROLE_SEEDS.filter((x) => x.slug !== 'case-inspector')) {
        const has = (p: string) => (r.permissions as string[]).includes(p);
        expect([r.slug, has('cases.view_all')]).toEqual([
          r.slug,
          has('cases.view'),
        ]);
        expect([r.slug, has('cases.assign')]).toEqual([
          r.slug,
          has('cases.manage'),
        ]);
      }
    });
  });

  describe('getCase', () => {
    it('returns a single case with all relations', async () => {
      prisma.supportCase.findUnique.mockResolvedValue({
        id: 'case-1',
        title: 'Ride dispute',
        status: SupportCaseStatus.OPEN,
        assignee: null,
        passenger: { id: 'pax-1', fullName: 'John Doe', userId: 'user-1' },
        driver: { id: 'drv-1', fullName: 'Jane Smith', userId: 'user-2' },
        ride: {
          id: 'ride-1',
          fromLabel: 'Point A',
          toLabel: 'Point B',
          status: 'COMPLETED',
        },
        payment: {
          id: 'pay-1',
          amount: 25.5,
          currency: 'CAD',
          status: 'SUCCEEDED',
        },
        notes: [],
      });

      const res = await service.getCase(lead(), 'case-1');
      expect(res.id).toBe('case-1');
      expect(res.ride.id).toBe('ride-1');
    });

    it('throws NotFoundException if case does not exist', async () => {
      prisma.supportCase.findUnique.mockResolvedValue(null);
      await expect(service.getCase(lead(), 'missing')).rejects.toThrow(
        'Case not found',
      );
    });
  });

  describe('updateCase - assignment and status transitions', () => {
    it('needs an outcome to close a case', async () => {
      prisma.supportCase.findUnique.mockResolvedValue({
        id: 'case-1',
        status: SupportCaseStatus.OPEN,
        assigneeId: null,
      });
      await expect(
        service.updateCase(lead(), 'case-1', {
          status: SupportCaseStatus.RESOLVED,
        }),
      ).rejects.toThrow('outcome');
      expect(prisma.supportCase.update).not.toHaveBeenCalled();
    });

    it('tells the new assignee, but not someone who takes a case themselves', async () => {
      const before = { id: 'case-1', title: 'Rude driver', assigneeId: null };
      prisma.supportCase.findUnique.mockResolvedValue({ ...before, notes: [] });
      prisma.supportCase.update.mockResolvedValue({
        ...before,
        assigneeId: 'insp-1',
      });
      await service.updateCase(lead(), 'case-1', { assigneeId: 'insp-1' });
      expect(prisma.notificationDelivery.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'insp-1',
          templateKey: 'admin.case_assigned',
          dataJson: { caseId: 'case-1' },
        }),
      });

      prisma.notificationDelivery.create.mockClear();
      await service.updateCase(lead('insp-1'), 'case-1', {
        assigneeId: 'insp-1',
      });
      expect(prisma.notificationDelivery.create).not.toHaveBeenCalled();
    });

    it('auto-transitions OPEN to ASSIGNED when assigning to an admin', async () => {
      prisma.supportCase.findUnique
        .mockResolvedValueOnce({
          id: 'case-1',
          status: SupportCaseStatus.OPEN,
          assigneeId: null,
        })
        .mockResolvedValueOnce({
          id: 'case-1',
          status: SupportCaseStatus.ASSIGNED,
          assigneeId: 'admin-1',
          assignee: {
            id: 'admin-1',
            email: 'agent@can-rides.ca',
            role: UserRole.ADMIN,
          },
          notes: [],
        });

      prisma.supportCase.update.mockResolvedValue({
        id: 'case-1',
        status: SupportCaseStatus.ASSIGNED,
        assigneeId: 'admin-1',
      });

      const res = await service.updateCase(lead('admin-curr'), 'case-1', {
        assigneeId: 'admin-1',
      });

      expect(prisma.supportCase.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'case-1' },
          data: {
            status: SupportCaseStatus.ASSIGNED,
            assigneeId: 'admin-1',
          },
        }),
      );
      expect(res?.status).toBe(SupportCaseStatus.ASSIGNED);
    });

    it('auto-transitions ASSIGNED to OPEN when unassigning (assigneeId: null)', async () => {
      prisma.supportCase.findUnique
        .mockResolvedValueOnce({
          id: 'case-1',
          status: SupportCaseStatus.ASSIGNED,
          assigneeId: 'admin-1',
        })
        .mockResolvedValueOnce({
          id: 'case-1',
          status: SupportCaseStatus.OPEN,
          assigneeId: null,
          assignee: null,
          notes: [],
        });

      prisma.supportCase.update.mockResolvedValue({
        id: 'case-1',
        status: SupportCaseStatus.OPEN,
        assigneeId: null,
      });

      const res = await service.updateCase(lead('admin-curr'), 'case-1', {
        assigneeId: null,
      });

      expect(prisma.supportCase.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'case-1' },
          data: {
            status: SupportCaseStatus.OPEN,
            assigneeId: null,
          },
        }),
      );
      expect(res?.status).toBe(SupportCaseStatus.OPEN);
    });

    it('preserves explicitly provided status even if assigneeId is modified', async () => {
      prisma.supportCase.findUnique
        .mockResolvedValueOnce({
          id: 'case-1',
          status: SupportCaseStatus.OPEN,
          assigneeId: null,
        })
        .mockResolvedValueOnce({
          id: 'case-1',
          status: SupportCaseStatus.ESCALATED,
          assigneeId: 'admin-1',
          notes: [],
        });

      prisma.supportCase.update.mockResolvedValue({
        id: 'case-1',
        status: SupportCaseStatus.ESCALATED,
        assigneeId: 'admin-1',
      });

      await service.updateCase(lead('admin-curr'), 'case-1', {
        assigneeId: 'admin-1',
        status: SupportCaseStatus.ESCALATED,
      });

      expect(prisma.supportCase.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            status: SupportCaseStatus.ESCALATED,
            assigneeId: 'admin-1',
          },
        }),
      );
    });

    it('creates a note when note text is included in update', async () => {
      prisma.supportCase.findUnique
        .mockResolvedValueOnce({
          id: 'case-1',
          status: SupportCaseStatus.OPEN,
          assigneeId: null,
        })
        .mockResolvedValueOnce({
          id: 'case-1',
          status: SupportCaseStatus.ASSIGNED,
          assigneeId: 'admin-1',
          notes: [{ id: 'note-1', body: 'Reassigning to tier 2' }],
        });

      prisma.supportCase.update.mockResolvedValue({
        id: 'case-1',
        status: SupportCaseStatus.ASSIGNED,
        assigneeId: 'admin-1',
      });

      await service.updateCase(lead('admin-curr'), 'case-1', {
        assigneeId: 'admin-1',
        note: 'Reassigning to tier 2',
      });

      expect(prisma.supportCaseNote.create).toHaveBeenCalledWith({
        data: {
          caseId: 'case-1',
          authorId: 'admin-curr',
          body: 'Reassigning to tier 2',
        },
      });
    });
  });
});
