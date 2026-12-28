jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('@nestjs/jwt', () => ({ JwtService: class {} }));

import { TokensService } from './tokens.service';

function setup(existing: Record<string, unknown>) {
  const prisma = {
    refreshToken: {
      findFirst: jest.fn().mockResolvedValue({
        id: 't1',
        userId: 'u1',
        familyId: 'f1',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
        ...existing,
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    userSession: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const service = new TokensService({} as never, {} as never, prisma as never);
  return { service, prisma };
}

const suspended = {
  isSuspended: true,
  suspendedUntil: null,
  suspensionNote: 'Insurance has expired',
};

describe('refreshing the session of a suspended account', () => {
  it.each([null, new Date()])('gives the reason (revoked: %s)', async (at) => {
    const { service } = setup({ revokedAt: at, user: suspended });
    await expect(service.rotateRefresh('x')).rejects.toThrow(
      /Your account is suspended.*Insurance has expired/,
    );
  });

  it('still ends every session when an old token is reused', async () => {
    const { service, prisma } = setup({
      revokedAt: new Date(),
      user: { isSuspended: false },
    });
    await expect(service.rotateRefresh('x')).rejects.toThrow('reuse detected');
    expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
    expect(prisma.userSession.updateMany).toHaveBeenCalled();
  });
});
