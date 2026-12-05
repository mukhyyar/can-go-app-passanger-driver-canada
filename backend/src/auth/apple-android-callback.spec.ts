jest.mock('@nestjs/config', () => ({
  ConfigService: class MockConfigService {
    get = jest.fn();
  },
}));
jest.mock('@nestjs/jwt', () => ({
  JwtService: class MockJwtService {
    signAsync = jest.fn();
    verifyAsync = jest.fn();
  },
}));
jest.mock('@nestjs/passport', () => ({
  AuthGuard: () => class MockAuthGuard {},
}));
jest.mock('jose', () => ({
  createRemoteJWKSet: jest.fn(() => jest.fn()),
  jwtVerify: jest.fn(),
}));

import { BadRequestException } from '@nestjs/common';
import type { Request, Response } from 'express';
import configuration from '../config/configuration';
import { AuthController } from './auth.controller';
import type { AuthService } from './auth.service';
import { OAuthVerifyService } from './oauth-verify.service';

describe('Apple Sign-In Android callback & Services ID config', () => {
  const controller = new AuthController({} as AuthService);

  function mockRes() {
    const redirect = jest.fn().mockReturnThis();
    return { redirect } as unknown as Response & { redirect: jest.Mock };
  }

  it('redirects passenger callback body fields into Android intent:// URL with 307', () => {
    const res = mockRes();
    const req = {
      body: {
        code: 'c_123',
        id_token: 'tok_abc',
        state: 'st_xyz',
        user: { name: { firstName: 'Jane', lastName: 'Doe' } },
      },
    } as unknown as Request;

    controller.oauthAppleAndroidCallback('passenger', req, res);

    expect(res.redirect).toHaveBeenCalledTimes(1);
    const [status, target] = res.redirect.mock.calls[0] as [number, string];
    expect(status).toBe(307);
    expect(target.startsWith('intent://callback?')).toBe(true);
    expect(
      target.endsWith('#Intent;package=com.canride.passenger;scheme=signinwithapple;end'),
    ).toBe(true);
    const qs = target.slice('intent://callback?'.length, target.indexOf('#Intent;'));
    const parsed = new URLSearchParams(qs);
    expect(parsed.get('code')).toBe('c_123');
    expect(parsed.get('id_token')).toBe('tok_abc');
    expect(parsed.get('state')).toBe('st_xyz');
    expect(parsed.get('user')).toBe(
      JSON.stringify({ name: { firstName: 'Jane', lastName: 'Doe' } }),
    );
  });

  it('redirects driver callback to com.canride.driver package', () => {
    const res = mockRes();
    const req = {
      body: { code: 'drv_code', id_token: 'drv_tok' },
    } as unknown as Request;

    controller.oauthAppleAndroidCallback('driver', req, res);

    expect(res.redirect).toHaveBeenCalledWith(
      307,
      'intent://callback?code=drv_code&id_token=drv_tok#Intent;package=com.canride.driver;scheme=signinwithapple;end',
    );
  });

  it('rejects unsupported app target', () => {
    const res = mockRes();
    const req = { body: { code: 'x' } } as unknown as Request;

    expect(() =>
      controller.oauthAppleAndroidCallback('admin', req, res),
    ).toThrow(BadRequestException);
  });

  describe('Services ID configuration', () => {
    const prevServiceId = process.env.APPLE_SERVICE_ID;

    afterEach(() => {
      if (prevServiceId === undefined) {
        delete process.env.APPLE_SERVICE_ID;
      } else {
        process.env.APPLE_SERVICE_ID = prevServiceId;
      }
    });

    it('defaults APPLE_SERVICE_ID to com.canride.auth and includes it in appleAudiences', () => {
      delete process.env.APPLE_SERVICE_ID;
      const cfg = configuration();
      expect(cfg.oauth.appleServiceId).toBe('com.canride.auth');
      expect(cfg.oauth.appleClientIds).toContain('com.canride.auth');

      const mockConfig = {
        get: (key: string) => {
          if (key === 'oauth.appleServiceId') return cfg.oauth.appleServiceId;
          if (key === 'oauth.appleClientIds') return cfg.oauth.appleClientIds;
          return undefined;
        },
      };
      const verify = new OAuthVerifyService(mockConfig as any);
      expect(verify.appleServiceId()).toBe('com.canride.auth');
      expect(verify.appleAudiences()).toContain('com.canride.auth');
    });

    it('uses custom APPLE_SERVICE_ID when configured', () => {
      process.env.APPLE_SERVICE_ID = 'com.canride.custom.service';
      const cfg = configuration();
      expect(cfg.oauth.appleServiceId).toBe('com.canride.custom.service');
      expect(cfg.oauth.appleClientIds).toContain('com.canride.custom.service');
    });
  });
});
