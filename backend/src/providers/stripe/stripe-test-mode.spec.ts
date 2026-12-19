import { createHmac } from 'crypto';
import { StripePaymentProvider } from '../payment/stripe-payment.provider';
import { StripeModeService } from './stripe-mode.service';

jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));

const settings: Record<string, string> = {
  'stripe.secretKey': 'sk_live_real',
  'stripe.publishableKey': 'pk_live_real',
  'stripe.webhookSecret': 'whsec_live',
  'stripe.testSecretKey': 'sk_test_fake',
  'stripe.testPublishableKey': 'pk_test_fake',
  'stripe.testWebhookSecret': 'whsec_test',
};

const setup = (isTest: boolean, overrides: Record<string, string> = {}) => {
  const all = { ...settings, ...overrides };
  const config = { get: (key: string) => all[key] } as never;
  const prisma = {
    ride: { findUnique: jest.fn().mockResolvedValue({ isTest }) },
    payment: { findFirst: jest.fn().mockResolvedValue({ ride: { isTest } }) },
  } as never;
  const mode = new StripeModeService(config, prisma);
  return { mode, provider: new StripePaymentProvider(config, mode) };
};

describe('Stripe test accounts', () => {
  const realFetch = global.fetch;
  let fetchMock: jest.Mock;
  beforeEach(() => {
    fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'pi_1', status: 'succeeded' }),
    });
    global.fetch = fetchMock as never;
  });
  afterAll(() => {
    global.fetch = realFetch;
  });

  const keyUsed = () =>
    fetchMock.mock.calls.at(-1)[1].headers.Authorization as string;

  it.each([
    [true, 'Bearer sk_test_fake'],
    [false, 'Bearer sk_live_real'],
  ])('test ride %s charges and refunds with %s', async (isTest, expected) => {
    const { provider } = setup(isTest);
    await provider.createIntent({
      amount: 10,
      currency: 'CAD',
      rideId: 'r1',
      idempotencyKey: 'k1',
    });
    expect(keyUsed()).toBe(expected);
    await provider.retrieveIntent('pi_1');
    expect(keyUsed()).toBe(expected);
    await provider.refund('pi_1', 5);
    expect(keyUsed()).toBe(expected);
  });

  it.each([
    ['missing', ''],
    ['a live key', 'sk_live_oops'],
  ])('never charges a test ride when the test key is %s', async (_, value) => {
    const { provider } = setup(true, { 'stripe.testSecretKey': value });
    await expect(
      provider.createIntent({
        amount: 10,
        currency: 'CAD',
        rideId: 'r1',
        idempotencyKey: 'k1',
      }),
    ).rejects.toThrow('Test payments are not configured');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('marks which webhook secret signed an event', async () => {
    const { provider } = setup(false);
    const body = JSON.stringify({ id: 'evt', type: 'x', data: { object: {} } });
    const signed = (secret: string) => {
      const t = Math.floor(Date.now() / 1000);
      const v1 = createHmac('sha256', secret)
        .update(`${t}.${body}`)
        .digest('hex');
      return { 'stripe-signature': `t=${t},v1=${v1}` };
    };
    const live = await provider.parseWebhook(signed('whsec_live'), body);
    const test = await provider.parseWebhook(signed('whsec_test'), body);
    expect(live.testSigned).toBe(false);
    expect(test.testSigned).toBe(true);
    await expect(
      provider.parseWebhook(signed('whsec_other'), body),
    ).rejects.toThrow('Invalid Stripe webhook signature');
  });
});
