import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomInt } from 'crypto';
import type { OtpProvider, OtpPurpose } from './otp-provider.interface';
import { SMS_PROVIDER } from '../sms/sms-provider.interface';
import type { SmsProvider } from '../sms/sms-provider.interface';
import { PrismaService } from '../../prisma/prisma.service';

const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;

/** Persists OTP challenges in Postgres; sends via SmsProvider. */
@Injectable()
export class PrismaOtpProvider implements OtpProvider {
  readonly name = 'prisma';
  private readonly logger = new Logger(PrismaOtpProvider.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SMS_PROVIDER) private readonly sms: SmsProvider,
  ) {}

  async issue(phoneE164: string, purpose: OtpPurpose) {
    // Mock SMS: fixed code for local/staging test without reading server logs.
    const code =
      this.sms.name === 'mock' ? '111111' : String(randomInt(100000, 999999));
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);

    // Keep prior unexpired challenges open so late-arriving SMS codes remain
    // valid until one succeeds and `consume()` invalidates the whole group.
    const row = await this.prisma.otpChallenge.create({
      data: {
        phoneE164,
        purpose,
        codeHash: hash(code),
        expiresAt,
      },
    });

    try {
      await this.sms.sendSms(
        phoneE164,
        `CAN-RIDE verification code: ${code}. Expires in 10 minutes.`,
      );
    } catch (err) {
      await this.prisma.otpChallenge
        .delete({ where: { id: row.id } })
        .catch(() => undefined);
      throw err;
    }

    const debugCode =
      (process.env.NODE_ENV === 'local' ||
        process.env.NODE_ENV === 'development') &&
      this.sms.name === 'mock'
        ? code
        : undefined;

    this.logger.debug(`OTP issued challenge=${row.id} purpose=${purpose}`);
    return { challengeId: row.id, expiresAt, debugCode };
  }

  async verify(
    challengeId: string,
    rawCode: string,
    options?: { consume?: boolean },
  ) {
    const code = rawCode.trim();
    const row = await this.prisma.otpChallenge.findUnique({
      where: { id: challengeId },
    });
    if (!row) return { ok: false, reason: 'NOT_FOUND' as const };
    if (row.consumedAt) return { ok: false, reason: 'CONSUMED' as const };
    if (row.expiresAt.getTime() < Date.now()) {
      return { ok: false, reason: 'EXPIRED' as const };
    }
    if (row.attempts >= MAX_OTP_ATTEMPTS) {
      return { ok: false, reason: 'TOO_MANY_ATTEMPTS' as const };
    }

    await this.prisma.otpChallenge.update({
      where: { id: row.id },
      data: { attempts: { increment: 1 } },
    });

    const codeHash = hash(code);
    let matched = row.codeHash === codeHash ? row : null;

    if (!matched) {
      const sibling = await this.prisma.otpChallenge.findFirst({
        where: {
          phoneE164: row.phoneE164,
          purpose: row.purpose,
          id: { not: row.id },
          consumedAt: null,
          expiresAt: { gt: new Date() },
          attempts: { lt: MAX_OTP_ATTEMPTS },
          codeHash,
        },
        orderBy: { createdAt: 'desc' },
      });
      if (sibling) {
        matched = sibling;
      }
    }

    if (!matched) {
      return { ok: false, reason: 'INCORRECT_CODE' as const };
    }

    if (options?.consume !== false) {
      const consumed = await this.consume(matched.id);
      if (!consumed) {
        return { ok: false, reason: 'CONSUMED' as const };
      }
    }

    return {
      ok: true,
      challengeId: matched.id,
      phoneE164: matched.phoneE164,
      purpose: matched.purpose as OtpPurpose,
    };
  }

  async consume(challengeId: string): Promise<boolean> {
    const now = new Date();
    const updated = await this.prisma.otpChallenge.updateMany({
      where: { id: challengeId, consumedAt: null },
      data: { consumedAt: now },
    });
    if (updated.count === 0) return false;

    const row = await this.prisma.otpChallenge.findUnique({
      where: { id: challengeId },
      select: { phoneE164: true, purpose: true },
    });
    if (row) {
      await this.prisma.otpChallenge.updateMany({
        where: {
          phoneE164: row.phoneE164,
          purpose: row.purpose,
          consumedAt: null,
        },
        data: { consumedAt: now },
      });
    }
    return true;
  }
}

function hash(code: string) {
  return createHash('sha256').update(code).digest('hex');
}
