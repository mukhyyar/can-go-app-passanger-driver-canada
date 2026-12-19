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


jest.mock('../storage/storage.service', () => ({ StorageService: class {} }));

import { BadRequestException } from '@nestjs/common';
import { AdminOpsService } from './admin.service';


describe('AdminOpsService.deleteFareRule', () => {
  const run = (rule: { vehicleClass: string; currency: string }) => {
    const ctx = {
      prisma: {
        fareRule: {
          findUnique: jest.fn().mockResolvedValue(rule),
          delete: jest.fn(),
        },
      },
      audit: jest.fn(),
    };
    const result = AdminOpsService.prototype.deleteFareRule.call(
      ctx as never,
      'admin',
      'rule-1',
    );
    return { ctx, result };
  };

  it('keeps the general CAD rule that booking depends on', async () => {
    const { ctx, result } = run({ vehicleClass: '*', currency: 'CAD' });
    await expect(result).rejects.toThrow(BadRequestException);
    expect(ctx.prisma.fareRule.delete).not.toHaveBeenCalled();
  });

  it.each([
    { vehicleClass: 'sedan', currency: 'CAD' },
    { vehicleClass: '*', currency: 'USD' },
  ])('deletes and audits $currency $vehicleClass', async (rule) => {
    const { ctx, result } = run(rule);
    await expect(result).resolves.toEqual({ ok: true });
    expect(ctx.prisma.fareRule.delete).toHaveBeenCalled();
    expect(ctx.audit).toHaveBeenCalled();
  });
});
