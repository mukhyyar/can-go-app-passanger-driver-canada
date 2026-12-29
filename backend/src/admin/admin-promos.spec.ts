jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('@nestjs/jwt', () => ({ JwtService: class {} }));

import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PatchPromoDto } from './admin.dto';
import { AdminOpsService } from './admin.service';

describe('editing and deleting promo codes', () => {
  function setup(row: object | null) {
    const promoCode = {
      findUnique: jest.fn().mockResolvedValue(row),
      update: jest.fn(({ data }) => Promise.resolve({ ...row, ...data })),
      delete: jest.fn().mockResolvedValue({}),
    };
    const auditLog = { create: jest.fn().mockResolvedValue({}) };
    const service: AdminOpsService = new (AdminOpsService as any)(
      ...[{ promoCode, auditLog }, ...Array(12).fill({})],
    );
    return { service, promoCode, auditLog };
  }
  const percent = { id: 'p1', code: 'SAVE', percentOff: 10, amountOff: null };

  it('changes the discount and clears limits', async () => {
    const { service, promoCode } = setup(percent);
    await service.patchPromo('admin', 'p1', {
      percentOff: 15,
      maxUses: null,
      endsAt: null,
    });
    expect(promoCode.update.mock.calls[0][0].data).toEqual({
      percentOff: 15,
      amountOff: null,
      maxUses: null,
      endsAt: null,
    });
  });

  it('switches a percentage code to a fixed amount', async () => {
    const { service, promoCode } = setup(percent);
    await service.patchPromo('admin', 'p1', { amountOff: 10 });
    expect(promoCode.update.mock.calls[0][0].data).toEqual({
      percentOff: null,
      amountOff: 10,
    });
  });

  it('leaves the discount alone when only the status changes', async () => {
    const { service, promoCode } = setup(percent);
    await service.patchPromo('admin', 'p1', { active: false });
    expect(promoCode.update.mock.calls[0][0].data).toEqual({ active: false });
  });

  it('does not mix a percentage with a fixed amount', async () => {
    const { service, promoCode } = setup(percent);
    await expect(
      service.patchPromo('admin', 'p1', { percentOff: 5, amountOff: 5 }),
    ).rejects.toThrow('not both');
    expect(promoCode.update).not.toHaveBeenCalled();
  });

  it('deletes a code and records what it was', async () => {
    const { service, promoCode, auditLog } = setup(percent);
    await service.deletePromo('admin', 'p1');
    expect(promoCode.delete).toHaveBeenCalledWith({ where: { id: 'p1' } });
    expect(auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'PROMO_DELETE',
      before: percent,
    });
    await expect(setup(null).service.deletePromo('a', 'x')).rejects.toThrow(
      'not found',
    );
  });

  it('refuses impossible values', async () => {
    const errors = async (body: object) =>
      (await validate(plainToInstance(PatchPromoDto, body))).length;
    expect(await errors({ percentOff: 101 })).toBe(1);
    expect(await errors({ maxUses: 0 })).toBe(1);
    expect(await errors({ endsAt: 'soon' })).toBe(1);
    expect(await errors({ percentOff: 20, maxUses: null, endsAt: null })).toBe(
      0,
    );
  });
});
