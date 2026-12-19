import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';

export type StripeKeys = {
  test: boolean;
  secretKey: string | undefined;
  publishableKey: string | undefined;
};

/**
 * Chooses the Stripe keys for a call. Test accounts (and their rides) use the
 * STRIPE_TEST_* keys; everyone else uses the normal keys. A test account never
 * falls back to the live keys.
 */
@Injectable()
export class StripeModeService {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  keys(test: boolean): StripeKeys {
    if (!test) {
      return {
        test,
        secretKey: this.config.get<string>('stripe.secretKey'),
        publishableKey: this.config.get<string>('stripe.publishableKey'),
      };
    }
    const secretKey = this.config.get<string>('stripe.testSecretKey');
    const publishableKey = this.config.get<string>('stripe.testPublishableKey');
    if (
      !secretKey?.startsWith('sk_test_') ||
      !publishableKey?.startsWith('pk_test_')
    ) {
      throw new ServiceUnavailableException(
        'Test payments are not configured: set STRIPE_TEST_SECRET_KEY and STRIPE_TEST_PUBLISHABLE_KEY',
      );
    }
    return { test, secretKey, publishableKey };
  }

  async isTestRide(rideId: string): Promise<boolean> {
    const ride = await this.prisma.ride.findUnique({
      where: { id: rideId },
      select: { isTest: true },
    });
    return ride?.isTest === true;
  }

  async forRide(rideId: string) {
    return this.keys(await this.isTestRide(rideId));
  }

  /** By PaymentIntent id or payment row id. */
  async forPayment(ref: string, rideId?: string) {
    if (rideId) return this.forRide(rideId);
    const payment = await this.prisma.payment.findFirst({
      where: { OR: [{ providerRef: ref }, { id: ref }] },
      select: { ride: { select: { isTest: true } } },
    });
    return this.keys(payment?.ride?.isTest === true);
  }

  async forDriver(driverProfileId: string) {
    const driver = await this.prisma.driverProfile.findUnique({
      where: { id: driverProfileId },
      select: { user: { select: { isTestAccount: true } } },
    });
    return this.keys(driver?.user?.isTestAccount === true);
  }

  /** By connected account id (acct_...). */
  async forAccount(accountId: string) {
    const driver = await this.prisma.driverProfile.findFirst({
      where: { stripeAccountId: accountId },
      select: { user: { select: { isTestAccount: true } } },
    });
    return this.keys(driver?.user?.isTestAccount === true);
  }
}
