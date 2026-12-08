jest.mock('@nestjs/config', () => ({
  ConfigService: jest.fn().mockImplementation(() => ({
    get: jest.fn(),
  })),
}));
jest.mock('@nestjs/jwt', () => ({
  JwtService: jest.fn().mockImplementation(() => ({
    signAsync: jest.fn(),
    verifyAsync: jest.fn(),
  })),
}));
jest.mock('jose', () => ({
  createRemoteJWKSet: jest.fn(),
  jwtVerify: jest.fn(),
}));

import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { AdminOpsService } from './admin.service';
import { AuthService } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ConfigService } from '@nestjs/config';

describe('Admin & Auth User Impersonation', () => {
  const makeConfig = () =>
    ({
      get: jest.fn((key: string) => {
        if (key === 'admin.passengerWebBase') return 'https://www.can-rides.ca';
        if (key === 'admin.adminWebBase') return 'https://admin.can-rides.ca';
        if (key === 'admin.impersonationTtlMinutes') return 15;
        return undefined;
      }),
    }) as unknown as ConfigService;

  describe('AdminOpsService.issueImpersonation & revokeImpersonation', () => {
    it('rejects write-mode impersonation (readOnly: false) for non-SUPER_ADMIN', async () => {
      const prisma = {
        user: { findUnique: jest.fn() },
        impersonationSession: { create: jest.fn() },
      } as unknown as PrismaService;
      const service = new AdminOpsService(
        prisma,
        makeConfig(),
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

      await expect(
        service.issueImpersonation(
          'admin_1',
          'user_1',
          { reason: 'Investigating trip issue', readOnly: false },
          { adminRole: UserRole.ADMIN },
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('issues write-enabled driver console URL for dual-role user when called by SUPER_ADMIN', async () => {
      const prisma = {
        user: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'user_dual',
            email: 'dual@example.com',
            role: UserRole.PASSENGER,
            isSuspended: false,
            passengerProfile: { id: 'pax_1', fullName: 'Dual User' },
            driverProfile: { id: 'drv_1', fullName: 'Dual Driver' },
          }),
        },
        impersonationSession: {
          create: jest.fn().mockResolvedValue({ id: 'imp_123' }),
        },
        auditLog: { create: jest.fn().mockResolvedValue({}) },
      } as unknown as PrismaService;
      const service = new AdminOpsService(
        prisma,
        makeConfig(),
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

      const res = await service.issueImpersonation(
        'super_1',
        'user_dual',
        {
          reason: 'Testing driver offer on live ride',
          readOnly: false,
          asRole: 'DRIVER',
          ttlMinutes: 30,
        },
        { adminRole: UserRole.SUPER_ADMIN },
      );

      expect(res.readOnly).toBe(false);
      expect(res.target.effectiveRole).toBe(UserRole.DRIVER);
      expect(res.loginUrl).toMatch(
        /^https:\/\/admin\.can-rides\.ca\/preview\/driver\?t=.+&as=driver$/,
      );
    });

    it('revokes both ImpersonationSession and linked UserSession rows', async () => {
      const prisma = {
        impersonationSession: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'imp_99',
            targetUserId: 'user_1',
            revokedAt: null,
          }),
          update: jest.fn().mockResolvedValue({}),
        },
        userSession: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        auditLog: { create: jest.fn().mockResolvedValue({}) },
      } as unknown as PrismaService;
      const service = new AdminOpsService(
        prisma,
        makeConfig(),
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

      const res = await service.revokeImpersonation('admin_1', 'imp_99', '1.2.3.4');
      expect(res).toEqual({ id: 'imp_99', status: 'REVOKED' });
      expect(prisma.impersonationSession.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'imp_99' },
        }),
      );
      expect(prisma.userSession.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { deviceId: 'imp:imp_99', revokedAt: null },
        }),
      );
    });
  });

  describe('AuthService.consumeImpersonation', () => {
    const makeAuth = (prisma: unknown, tokens: unknown) =>
      new AuthService(
        prisma as PrismaService,
        {} as never,
        tokens as never,
        makeConfig(),
        {} as never,
        {} as never,
      );

    it('rejects second consume of a single-use impersonation token', async () => {
      const prisma = {
        isReady: jest.fn().mockResolvedValue(true),
        $queryRaw: jest.fn().mockResolvedValue([]),
        impersonationSession: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'imp_1',
            adminId: 'admin_1',
            targetUserId: 'user_1',
            readOnly: true,
            expiresAt: new Date(Date.now() + 600_000),
            consumedAt: new Date(),
            revokedAt: null,
            target: {
              id: 'user_1',
              role: UserRole.PASSENGER,
              isSuspended: false,
              archivedAt: null,
            },
          }),
        },
        userLoginLink: { findUnique: jest.fn().mockResolvedValue(null) },
      };
      const auth = makeAuth(prisma, {});

      await expect(
        auth.consumeImpersonation('a'.repeat(32)),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('allows reuse for non-singleUse UserLoginLink, respects asRole, and returns adminUrl', async () => {
      const prisma = {
        isReady: jest.fn().mockResolvedValue(true),
        $queryRaw: jest.fn().mockResolvedValue([]),
        impersonationSession: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'imp_2',
            adminId: 'admin_1',
            targetUserId: 'user_dual',
            readOnly: true,
            expiresAt: new Date(Date.now() + 600_000),
            consumedAt: new Date(Date.now() - 10_000),
            revokedAt: null,
            target: {
              id: 'user_dual',
              email: 'dual@example.com',
              phoneE164: '+14165550100',
              phoneVerifiedAt: new Date(),
              role: UserRole.PASSENGER,
              isSuspended: false,
              archivedAt: null,
              adminTotpEnabled: false,
              passengerProfile: { id: 'pax_1', fullName: 'Dual Pax' },
              driverProfile: {
                id: 'drv_1',
                fullName: 'Dual Driver',
                approvalStatus: 'APPROVED',
                isActivated: true,
              },
            },
          }),
          update: jest.fn().mockResolvedValue({}),
        },
        userLoginLink: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'lnk_1',
            singleUse: false,
            revokedAt: null,
          }),
          update: jest.fn().mockResolvedValue({}),
        },
        auditLog: { create: jest.fn().mockResolvedValue({}) },
      };
      const tokens = {
        issueImpersonationAccess: jest.fn().mockResolvedValue({
          accessToken: 'jwt-imp',
          refreshToken: null,
          impersonation: { enabled: true, readOnly: true },
        }),
      };
      const auth = makeAuth(prisma, tokens);

      const res = await auth.consumeImpersonation('b'.repeat(32), {
        asRole: 'DRIVER',
      });

      expect(tokens.issueImpersonationAccess).toHaveBeenCalledWith(
        expect.objectContaining({
          targetUserId: 'user_dual',
          targetRole: UserRole.DRIVER,
        }),
      );
      expect(prisma.userLoginLink.update).toHaveBeenCalled();
      expect(res.adminUrl).toBe('https://admin.can-rides.ca');
      expect(res.user.role).toBe(UserRole.DRIVER);
    });
  });
});
