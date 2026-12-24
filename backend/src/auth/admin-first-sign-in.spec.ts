jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('@nestjs/jwt', () => ({ JwtService: class {} }));
jest.mock('@nestjs/passport', () => ({ PassportStrategy: () => class {} }));

import { ForbiddenException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { of } from 'rxjs';
import configuration from '../config/configuration';
import { AuthService } from './auth.service';
import { AccountSetupInterceptor } from './guards/account-setup.interceptor';
import { JwtStrategy } from './jwt.strategy';

describe('first sign-in of a new team member', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  const member = {
    id: 'm1',
    email: 'agent@example.com',
    role: UserRole.ADMIN,
    passwordHash: 'hash',
    mustChangePassword: true,
    adminTotpEnabled: false,
    adminTotpSecret: null as string | null,
    adminRole: { permissions: [] },
  };

  function setup(user: typeof member) {
    process.env.ADMIN_TOTP_ENFORCE = 'true';
    process.env.ADMIN_REQUIRE_2FA = 'false';
    const admin = configuration().admin as Record<string, unknown>;
    const config = {
      get: (key: string) =>
        key.startsWith('admin.') ? admin[key.slice(6)] : undefined,
    } as any;
    const prisma = {
      isReady: () => Promise.resolve(true),
      user: {
        findFirst: () => Promise.resolve(user),
        findUnique: () => Promise.resolve(user),
      },
      auditLog: { create: () => Promise.resolve({}) },
    } as any;
    const auth = new AuthService(
      prisma,
      { verify: () => Promise.resolve(true) } as any,
      { issueSession: () => Promise.resolve({ accessToken: 't' }) } as any,
      config,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    return { auth, jwt: new JwtStrategy(config, prisma) };
  }

  const open = (user: unknown, url: string) =>
    new AccountSetupInterceptor().intercept(
      {
        getType: () => 'http',
        switchToHttp: () => ({
          getRequest: () => ({ user, originalUrl: url }),
        }),
      } as any,
      { handle: () => of('ok') },
    );

  const credentials = { email: member.email, password: 'temporary-pw' };

  it('lets them in without 2FA, but only to set up the account', async () => {
    const { auth, jwt } = setup(member);
    await expect(auth.login(credentials)).resolves.toMatchObject({
      accessToken: 't',
    });

    const session = await jwt.validate({ sub: 'm1', role: 'ADMIN' } as any);
    expect(() => open(session, '/api/auth/admin/2fa/setup')).not.toThrow();
    expect(() => open(session, '/api/admin/cases')).toThrow(ForbiddenException);
  });

  it('keeps the portal closed after the password change until 2FA is on', async () => {
    const { jwt } = setup({ ...member, mustChangePassword: false });
    const session = await jwt.validate({ sub: 'm1', role: 'ADMIN' } as any);
    expect(() => open(session, '/api/admin/cases')).toThrow(ForbiddenException);
  });

  it('asks for the code once 2FA is on', async () => {
    const { auth } = setup({
      ...member,
      adminTotpEnabled: true,
      adminTotpSecret: '00'.repeat(20),
    });
    await expect(auth.login(credentials)).rejects.toMatchObject({
      response: { code: 'TOTP_REQUIRED' },
    });
  });
});
