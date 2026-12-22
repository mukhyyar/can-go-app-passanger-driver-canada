import {
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { StripeKeys, StripeModeService } from './stripe-mode.service';

/**
 * Whether a connected account has finished onboarding for CAN-RIDE payouts:
 * it can take transfers and pay out to the bank. Accounts created with
 * Accounts v2 have the recipient configuration only, so charges_enabled stays
 * false on them; an active transfers capability counts instead. Accounts
 * created earlier with v1 (card_payments + transfers) still pass on
 * charges_enabled as before.
 */
export function isConnectAccountReady(account: {
  chargesEnabled?: boolean | null;
  payoutsEnabled?: boolean | null;
  transfersActive?: boolean | null;
}): boolean {
  return Boolean(
    account.payoutsEnabled &&
    (account.chargesEnabled || account.transfersActive),
  );
}

@Injectable()
export class StripeConnectService {
  private readonly logger = new Logger(StripeConnectService.name);
  private readonly stripe: Stripe | null = null;
  private readonly secretKey: string | undefined;

  private testStripe: Stripe | null = null;

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly mode?: StripeModeService,
  ) {
    this.secretKey = this.config.get<string>('stripe.secretKey');
    if (this.secretKey) {
      this.stripe = this.connect(this.secretKey);
    }
  }

  private connect(secretKey: string): Stripe {
    return new Stripe(secretKey, {
      apiVersion: '2025-02-24.acacia' as any,
      appInfo: {
        name: 'CAN-RIDE Marketplace',
        version: '1.0.0',
      },
    });
  }

  isConfigured(): boolean {
    return !!this.stripe;
  }

  private getClient(keys?: StripeKeys): Stripe {
    if (keys?.test) {
      this.testStripe ??= this.connect(keys.secretKey!);
      return this.testStripe;
    }
    if (!this.stripe) {
      throw new ServiceUnavailableException(
        'STRIPE_SECRET_KEY is not configured',
      );
    }
    return this.stripe;
  }

  /**
   * Creates an Express-dashboard connected account for a Canadian driver.
   *
   * Uses Accounts v2 (POST /v2/core/accounts): Stripe no longer lets new
   * Connect setups create accounts with POST /v1/accounts. Only creation moved;
   * Stripe still accepts these account ids on the v1 endpoints used below
   * (account links, retrieve, login links, transfers), so drivers onboarded
   * with v1 accounts keep working unchanged.
   *
   * The account gets the recipient configuration only: CAN-RIDE uses Separate
   * Charges & Transfers, so drivers receive transfers and are never the
   * merchant of record. An Express dashboard requires the platform to be the
   * fees and losses collector.
   */
  async createDriverExpressAccount(
    driverId: string,
    email: string,
    opts?: { isIndividual?: boolean },
  ): Promise<string> {
    const stripe = this.getClient(await this.mode?.forDriver(driverId));
    const entityType = opts?.isIndividual === false ? 'company' : 'individual';
    const account = await stripe.v2.core.accounts.create(
      {
        contact_email: email || undefined,
        dashboard: 'express',
        identity: { country: 'CA', entity_type: entityType },
        configuration: {
          recipient: {
            capabilities: {
              stripe_balance: { stripe_transfers: { requested: true } },
            },
          },
        },
        defaults: {
          currency: 'cad',
          responsibilities: {
            fees_collector: 'application',
            losses_collector: 'application',
          },
        },
        metadata: {
          driverId,
          platform: 'CAN_RIDE',
        },
      },
      // The client stays pinned to an older version for v1 calls; v2
      // endpoints need the version this SDK release was built for.
      { apiVersion: Stripe.API_VERSION },
    );
    this.logger.log(
      `Created Stripe Express account ${account.id} for driver ${driverId} (${entityType})`,
    );
    await this.setDailyPayouts(stripe, account.id);
    return account.id;
  }

  /**
   * Transferred funds go out to the driver's bank daily; CAN-RIDE controls the
   * hold before it makes the Transfer. Daily is already Stripe's default for
   * Canada, so a failure here is logged and does not stop onboarding.
   */
  private async setDailyPayouts(stripe: Stripe, accountId: string) {
    try {
      await stripe.accounts.update(accountId, {
        settings: { payouts: { schedule: { interval: 'daily' } } },
      });
    } catch (err) {
      this.logger.warn(
        `Could not set daily payouts on ${accountId}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Generates a hosted onboarding link for the driver.
   */
  async createAccountOnboardingLink(
    accountId: string,
    returnUrl?: string,
    refreshUrl?: string,
  ): Promise<string> {
    const stripe = this.getClient(await this.mode?.forAccount(accountId));
    const appBase = (
      this.config.get<string>('admin.passengerWebBase') ||
      'https://www.can-rides.ca'
    ).replace(/\/+$/, '');
    const defaultReturn =
      this.config.get<string>('stripe.connectReturnUrl') ||
      `${appBase}/stripe/return?accountId=${encodeURIComponent(accountId)}`;
    const defaultRefresh =
      this.config.get<string>('stripe.connectRefreshUrl') ||
      `${appBase}/stripe/refresh?accountId=${encodeURIComponent(accountId)}`;
    const link = await stripe.accountLinks.create({
      account: accountId,
      refresh_url: refreshUrl || defaultRefresh,
      return_url: returnUrl || defaultReturn,
      type: 'account_onboarding',
    });
    return link.url;
  }

  /**
   * Generates a single-use login link to the Stripe Express Dashboard.
   */
  async createDashboardLoginLink(accountId: string): Promise<string> {
    const stripe = this.getClient(await this.mode?.forAccount(accountId));
    const link = await stripe.accounts.createLoginLink(accountId);
    return link.url;
  }

  /**
   * Fetches latest account verification, payout, and charge status from Stripe.
   */
  async getAccountStatus(accountId: string) {
    const stripe = this.getClient(await this.mode?.forAccount(accountId));
    const account = await stripe.accounts.retrieve(accountId);
    return {
      id: account.id,
      chargesEnabled: account.charges_enabled,
      payoutsEnabled: account.payouts_enabled,
      transfersActive: account.capabilities?.transfers === 'active',
      detailsSubmitted: account.details_submitted,
      requirements: {
        currentlyDue: account.requirements?.currently_due ?? [],
        eventuallyDue: account.requirements?.eventually_due ?? [],
        pastDue: account.requirements?.past_due ?? [],
        disabledReason: account.requirements?.disabled_reason ?? null,
      },
    };
  }

  /**
   * Separate Charges & Transfers:
   * Transfers the net driver earnings from the platform to the driver's Express account
   * after ride completion and post-ride hold/verification checks.
   */
  async transferToDriver(params: {
    amount: number;
    currency: string;
    destinationAccountId: string;
    transferGroup: string;
    rideId: string;
    driverId?: string;
    sourceTransaction?: string;
    idempotencyKey?: string;
  }): Promise<{ transferId: string; amountCents: number }> {
    const stripe = this.getClient(await this.mode?.forRide(params.rideId));
    const amountCents = Math.round(params.amount * 100);
    if (amountCents <= 0) {
      throw new Error(`Invalid transfer amount: ${params.amount}`);
    }

    const transfer = await stripe.transfers.create(
      {
        amount: amountCents,
        currency: params.currency.toLowerCase(),
        destination: params.destinationAccountId,
        transfer_group: params.transferGroup,
        ...(params.sourceTransaction
          ? { source_transaction: params.sourceTransaction }
          : {}),
        metadata: {
          rideId: params.rideId,
          driverId: params.driverId ?? '',
          payoutType: 'trip_completion',
        },
      },
      params.idempotencyKey
        ? { idempotencyKey: params.idempotencyKey }
        : undefined,
    );

    this.logger.log(
      `Transferred ${amountCents} ${params.currency} to ${params.destinationAccountId} for ride ${params.rideId} (tr: ${transfer.id})`,
    );

    return {
      transferId: transfer.id,
      amountCents,
    };
  }

  /**
   * Reverses a previously created transfer to a connected driver account
   * (e.g. when a full/partial refund or chargeback occurs after a transfer).
   */
  async reverseTransfer(params: {
    transferId: string;
    amount?: number;
    rideId?: string;
    reason?: string;
  }): Promise<{ reversalId: string; amountCents: number }> {
    const stripe = this.getClient(
      params.rideId
        ? await this.mode?.forRide(params.rideId)
        : undefined,
    );
    const opts: Stripe.TransferCreateReversalParams = {
      metadata: {
        ...(params.rideId ? { rideId: params.rideId } : {}),
        ...(params.reason ? { reason: params.reason } : {}),
      },
    };
    if (params.amount != null && params.amount > 0) {
      opts.amount = Math.round(params.amount * 100);
    }
    const reversal = await stripe.transfers.createReversal(
      params.transferId,
      opts,
    );
    this.logger.log(
      `Reversed transfer ${params.transferId} (reversal: ${reversal.id}, amountCents: ${reversal.amount})`,
    );
    return {
      reversalId: reversal.id,
      amountCents: reversal.amount,
    };
  }

  /**
   * Issues refund to passenger from the platform.
   */
  async issueRefund(params: {
    paymentIntentId: string;
    amount?: number;
    reason?: 'duplicate' | 'fraudulent' | 'requested_by_customer';
  }): Promise<{ refundId: string; status: string }> {
    const stripe = this.getClient(await this.mode?.forPayment(params.paymentIntentId));
    const opts: Stripe.RefundCreateParams = {
      payment_intent: params.paymentIntentId,
    };
    if (params.amount != null) {
      opts.amount = Math.round(params.amount * 100);
    }
    if (params.reason) {
      opts.reason = params.reason;
    }
    const refund = await stripe.refunds.create(opts);
    return {
      refundId: refund.id,
      status: refund.status || 'succeeded',
    };
  }
}
