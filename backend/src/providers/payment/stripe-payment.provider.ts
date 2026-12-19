import { createHmac, timingSafeEqual } from 'crypto';
import {
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PaymentIntentInput,
  PaymentIntentResult,
  PaymentProvider,
  RefundResult,
  VerifiedWebhookEvent,
} from './payment-provider.interface';
import { StripeKeys, StripeModeService } from '../stripe/stripe-mode.service';

/**
 * Stripe PaymentIntents adapter (Phase 2).
 * Requires STRIPE_SECRET_KEY. Webhook signature verified when STRIPE_WEBHOOK_SECRET is set.
 */
@Injectable()
export class StripePaymentProvider implements PaymentProvider {
  readonly name = 'stripe';
  private readonly logger = new Logger(StripePaymentProvider.name);
  private readonly secret: string | undefined;
  private readonly webhookSecret: string | undefined;
  private readonly nodeEnv: string;

  private readonly testWebhookSecret: string | undefined;

  constructor(
    config: ConfigService,
    @Optional() private readonly mode?: StripeModeService,
  ) {
    this.secret = config.get<string>('stripe.secretKey');
    this.webhookSecret = config.get<string>('stripe.webhookSecret');
    this.testWebhookSecret = config.get<string>('stripe.testWebhookSecret');
    this.nodeEnv =
      config.get<string>('nodeEnv') ?? process.env.NODE_ENV ?? 'local';
  }

  private keyFor(keys: StripeKeys | undefined) {
    const secret = keys ? keys.secretKey : this.secret;
    if (!secret) {
      throw new ServiceUnavailableException(
        'STRIPE_SECRET_KEY is required when PAYMENT_PROVIDER=stripe',
      );
    }
    return secret;
  }

  async createIntent(input: PaymentIntentInput): Promise<PaymentIntentResult> {
    const secret = this.keyFor(await this.mode?.forRide(input.rideId));
    const amountCents = Math.round(input.amount * 100);
    if (amountCents < 50) {
      throw new ServiceUnavailableException('Amount below Stripe minimum');
    }
    const body = new URLSearchParams();
    body.set('amount', String(amountCents));
    body.set('currency', input.currency.toLowerCase());
    body.set('confirm', 'false');
    // Let Stripe PaymentSheet / mobile SDK offer card + region wallets (GPay, etc.).
    body.set('automatic_payment_methods[enabled]', 'true');
    body.set('automatic_payment_methods[allow_redirects]', 'never');
    body.set('metadata[rideId]', input.rideId);
    body.set('metadata[idempotencyKey]', input.idempotencyKey);
    if (input.metadata) {
      for (const [k, v] of Object.entries(input.metadata)) {
        body.set(`metadata[${k}]`, v);
      }
    }

    const res = await fetch('https://api.stripe.com/v1/payment_intents', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Idempotency-Key': input.idempotencyKey,
      },
      body,
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok) {
      this.logger.error(`Stripe createIntent failed: ${JSON.stringify(data)}`);
      throw new ServiceUnavailableException(
        (data.error as { message?: string })?.message ?? 'Stripe error',
      );
    }
    const statusRaw = String(data.status ?? '');
    const status: PaymentIntentResult['status'] =
      statusRaw === 'succeeded'
        ? 'succeeded'
        : statusRaw === 'canceled'
          ? 'failed'
          : 'requires_payment';
    return {
      provider: this.name,
      intentId: String(data.id),
      clientSecret: data.client_secret ? String(data.client_secret) : undefined,
      status,
    };
  }

  async retrieveIntent(
    intentId: string,
    rideId?: string,
  ): Promise<PaymentIntentResult> {
    const secret = this.keyFor(await this.mode?.forPayment(intentId, rideId));
    const res = await fetch(
      `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(intentId)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${secret}` },
      },
    );
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok) {
      this.logger.error(
        `Stripe retrieveIntent failed: ${JSON.stringify(data)}`,
      );
      throw new ServiceUnavailableException(
        (data.error as { message?: string })?.message ??
          'Stripe retrieve failed',
      );
    }
    const statusRaw = String(data.status ?? '');
    const status: PaymentIntentResult['status'] =
      statusRaw === 'succeeded'
        ? 'succeeded'
        : statusRaw === 'canceled'
          ? 'failed'
          : statusRaw === 'requires_payment_method' ||
              statusRaw === 'requires_confirmation' ||
              statusRaw === 'requires_action' ||
              statusRaw === 'requires_capture' ||
              statusRaw === 'processing'
            ? 'requires_payment'
            : statusRaw === 'payment_failed'
              ? 'failed'
              : 'requires_payment';
    return {
      provider: this.name,
      intentId: String(data.id),
      clientSecret: data.client_secret ? String(data.client_secret) : undefined,
      status,
      metadata:
        data.metadata && typeof data.metadata === 'object'
          ? Object.fromEntries(
              Object.entries(data.metadata as Record<string, unknown>).map(
                ([k, v]) => [k, String(v ?? '')],
              ),
            )
          : undefined,
    };
  }

  async parseWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer | string,
  ): Promise<VerifiedWebhookEvent> {
    const raw =
      typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
    if (this.nodeEnv === 'production' && !this.webhookSecret) {
      throw new ServiceUnavailableException(
        'STRIPE_WEBHOOK_SECRET is required in production',
      );
    }
    const testSigned = verifyWebhook(
      headers,
      raw,
      this.webhookSecret,
      this.testWebhookSecret,
    );
    const event = JSON.parse(raw) as {
      id: string;
      type: string;
      data?: { object?: Record<string, unknown> };
    };
    const obj = event.data?.object ?? {};
    // Only terminal payment_intent events map to a status. Non-terminal events
    // (e.g. payment_intent.created) leave status undefined so the marketplace
    // handler acknowledges them without treating them as succeeded/failed.
    let status: string | undefined;
    if (event.type === 'payment_intent.succeeded') status = 'succeeded';
    else if (event.type === 'payment_intent.payment_failed') status = 'failed';
    const paymentRef =
      typeof obj.payment_intent === 'string' && obj.payment_intent
        ? obj.payment_intent
        : obj.id
          ? String(obj.id)
          : undefined;
    return {
      provider: this.name,
      eventId: event.id,
      type: event.type,
      paymentRef,
      status,
      testSigned,
      raw: event,
    };
  }

  async refund(paymentId: string, amount?: number): Promise<RefundResult> {
    const secret = this.keyFor(await this.mode?.forPayment(paymentId));
    const body = new URLSearchParams();
    body.set('payment_intent', paymentId);
    if (amount != null) body.set('amount', String(Math.round(amount * 100)));
    const res = await fetch('https://api.stripe.com/v1/refunds', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok) {
      throw new ServiceUnavailableException('Stripe refund failed');
    }
    return { refundId: String(data.id), status: String(data.status) };
  }
}

/**
 * Accepts the live or the test signing secret. Returns true when the test one
 * matched, so the caller can limit the event to test rides.
 */
export function verifyWebhook(
  headers: Record<string, string | string[] | undefined>,
  raw: string,
  secret: string | undefined,
  testSecret: string | undefined,
): boolean {
  if (!secret && !testSecret) return false;
  const sig = header(headers, 'stripe-signature');
  if (sig && secret && verifyStripeSignature(raw, sig, secret)) return false;
  if (sig && testSecret && verifyStripeSignature(raw, sig, testSecret)) {
    return true;
  }
  throw new ServiceUnavailableException('Invalid Stripe webhook signature');
}

export function header(
  headers: Record<string, string | string[] | undefined>,
  name: string,
) {
  const v = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

export function verifyStripeSignature(
  payload: string,
  headerValue: string,
  secret: string,
) {
  const parts = Object.fromEntries(
    headerValue.split(',').map((p) => {
      const [k, ...rest] = p.split('=');
      return [k.trim(), rest.join('=')];
    }),
  );
  const t = parts.t;
  const v1 = parts.v1;
  if (!t || !v1) return false;
  const age = Math.abs(Date.now() / 1000 - Number(t));
  if (age > 300) return false;
  const expected = createHmac('sha256', secret)
    .update(`${t}.${payload}`)
    .digest('hex');
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
  } catch {
    return false;
  }
}
