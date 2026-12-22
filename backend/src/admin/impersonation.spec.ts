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

import { AdminOpsService } from './admin.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ConfigService } from '@nestjs/config';

describe('Admin & Auth User Impersonation', () => {
  const makeConfig = () =>
    ({
      get: jest.fn((key: string) => {
        if (key === 'admin.passengerWebBase') return 'https://www.can-rides.ca';
        if (key === 'admin.adminWebBase') return 'https://admin.can-rides.ca';
        return undefined;
      }),
    }) as unknown as ConfigService;

  describe('AdminOpsService.revokeImpersonation', () => {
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
});
