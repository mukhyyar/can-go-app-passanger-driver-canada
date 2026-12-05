import { createHash } from 'crypto';
import { PrismaOtpProvider } from './prisma-otp.provider';

function sha256(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

describe('PrismaOtpProvider', () => {
  let mockPrisma: any;
  let mockSms: any;
  let provider: PrismaOtpProvider;

  beforeEach(() => {
    mockPrisma = {
      otpChallenge: {
        create: jest.fn(),
        delete: jest.fn().mockResolvedValue({}),
        findUnique: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    mockSms = {
      name: 'twilio',
      sendSms: jest.fn().mockResolvedValue({ providerMessageId: 'SM123' }),
    };
    provider = new PrismaOtpProvider(mockPrisma, mockSms);
  });

  it('issues OTP with 10-minute TTL without pre-invalidating open sibling challenges', async () => {
    const before = Date.now();
    mockPrisma.otpChallenge.create.mockImplementation(async ({ data }: any) => ({
      id: 'ch_new',
      ...data,
    }));

    const res = await provider.issue('+14165551234', 'login');

    expect(res.challengeId).toBe('ch_new');
    expect(mockPrisma.otpChallenge.updateMany).not.toHaveBeenCalled();
    expect(res.expiresAt.getTime() - before).toBeGreaterThanOrEqual(
      9.9 * 60 * 1000,
    );
    expect(mockSms.sendSms).toHaveBeenCalledWith(
      '+14165551234',
      expect.stringContaining('Expires in 10 minutes.'),
    );
  });

  it('returns distinct failure reasons for wrong code, expired, consumed, and max attempts', async () => {
    const future = new Date(Date.now() + 60_000);
    const past = new Date(Date.now() - 10_000);

    mockPrisma.otpChallenge.findUnique.mockResolvedValueOnce({
      id: 'ch_1',
      phoneE164: '+14165551234',
      purpose: 'login',
      codeHash: sha256('654321'),
      attempts: 0,
      expiresAt: future,
      consumedAt: null,
    });
    expect(await provider.verify('ch_1', '000000')).toEqual({
      ok: false,
      reason: 'INCORRECT_CODE',
    });

    mockPrisma.otpChallenge.findUnique.mockResolvedValueOnce({
      id: 'ch_exp',
      phoneE164: '+14165551234',
      purpose: 'login',
      codeHash: sha256('654321'),
      attempts: 0,
      expiresAt: past,
      consumedAt: null,
    });
    expect(await provider.verify('ch_exp', '654321')).toEqual({
      ok: false,
      reason: 'EXPIRED',
    });

    mockPrisma.otpChallenge.findUnique.mockResolvedValueOnce({
      id: 'ch_max',
      phoneE164: '+14165551234',
      purpose: 'login',
      codeHash: sha256('654321'),
      attempts: 5,
      expiresAt: future,
      consumedAt: null,
    });
    expect(await provider.verify('ch_max', '654321')).toEqual({
      ok: false,
      reason: 'TOO_MANY_ATTEMPTS',
    });

    mockPrisma.otpChallenge.findUnique.mockResolvedValueOnce({
      id: 'ch_used',
      phoneE164: '+14165551234',
      purpose: 'login',
      codeHash: sha256('654321'),
      attempts: 1,
      expiresAt: future,
      consumedAt: new Date(),
    });
    expect(await provider.verify('ch_used', '654321')).toEqual({
      ok: false,
      reason: 'CONSUMED',
    });
  });

  it('verifies late-arriving first SMS code against open sibling challenge and consumes sibling group', async () => {
    const future = new Date(Date.now() + 60_000);
    mockPrisma.otpChallenge.findUnique
      .mockResolvedValueOnce({
        id: 'ch_latest',
        phoneE164: '+14165551234',
        purpose: 'login',
        codeHash: sha256('222222'),
        attempts: 0,
        expiresAt: future,
        consumedAt: null,
      })
      .mockResolvedValueOnce({
        phoneE164: '+14165551234',
        purpose: 'login',
      });

    mockPrisma.otpChallenge.findFirst.mockResolvedValueOnce({
      id: 'ch_first',
      phoneE164: '+14165551234',
      purpose: 'login',
      codeHash: sha256('111111'),
      attempts: 0,
      expiresAt: future,
      consumedAt: null,
    });

    const verified = await provider.verify('ch_latest', '111111', {
      consume: false,
    });
    expect(verified).toEqual({
      ok: true,
      challengeId: 'ch_first',
      phoneE164: '+14165551234',
      purpose: 'login',
    });
    expect(mockPrisma.otpChallenge.updateMany).not.toHaveBeenCalled();

    const consumed = await provider.consume('ch_first');
    expect(consumed).toBe(true);
    expect(mockPrisma.otpChallenge.updateMany).toHaveBeenCalledTimes(2);
  });
});
