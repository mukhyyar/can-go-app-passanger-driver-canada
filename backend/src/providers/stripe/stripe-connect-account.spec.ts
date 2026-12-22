import {
  isConnectAccountReady,
  StripeConnectService,
} from './stripe-connect.service';
import { StripeModeService } from './stripe-mode.service';

jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));

const v1Create = jest.fn();
const v2Create = jest.fn();
const v1Update = jest.fn();
const clientKeys: string[] = [];

jest.mock('stripe', () => {
  const Stripe = jest.fn().mockImplementation((key: string) => {
    clientKeys.push(key);
    return {
      accounts: { create: v1Create, update: v1Update },
      v2: { core: { accounts: { create: v2Create } } },
    };
  });
  (Stripe as unknown as { API_VERSION: string }).API_VERSION =
    '2099-01-01.test';
  return { __esModule: true, default: Stripe };
});

const setup = (isTestAccount: boolean) => {
  const settings: Record<string, string> = {
    'stripe.secretKey': 'sk_live_real',
    'stripe.publishableKey': 'pk_live_real',
    'stripe.testSecretKey': 'sk_test_fake',
    'stripe.testPublishableKey': 'pk_test_fake',
  };
  const config = { get: (key: string) => settings[key] } as never;
  const prisma = {
    driverProfile: {
      findUnique: jest.fn().mockResolvedValue({ user: { isTestAccount } }),
    },
  } as never;
  return new StripeConnectService(
    config,
    new StripeModeService(config, prisma),
  );
};

describe('Stripe Connect account creation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    clientKeys.length = 0;
    v2Create.mockResolvedValue({ id: 'acct_v2' });
    v1Update.mockResolvedValue({});
  });

  it('creates an Express recipient account with Accounts v2, not v1', async () => {
    const service = setup(false);
    const id = await service.createDriverExpressAccount('drv_1', 'd@x.ca', {
      isIndividual: true,
    });

    expect(id).toBe('acct_v2');
    expect(v1Create).not.toHaveBeenCalled();
    expect(v2Create).toHaveBeenCalledWith(
      {
        contact_email: 'd@x.ca',
        dashboard: 'express',
        identity: { country: 'CA', entity_type: 'individual' },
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
        metadata: { driverId: 'drv_1', platform: 'CAN_RIDE' },
      },
      { apiVersion: '2099-01-01.test' },
    );
    expect(v1Update).toHaveBeenCalledWith('acct_v2', {
      settings: { payouts: { schedule: { interval: 'daily' } } },
    });
  });

  it('creates a company account when the driver is not an individual', async () => {
    await setup(false).createDriverExpressAccount('drv_1', 'd@x.ca', {
      isIndividual: false,
    });
    const [params] = v2Create.mock.calls[0] as [
      { identity: { entity_type: string } },
    ];
    expect(params.identity.entity_type).toBe('company');
  });

  it('uses the test key for a test driver', async () => {
    await setup(true).createDriverExpressAccount('drv_1', 'd@x.ca');
    expect(clientKeys.at(-1)).toBe('sk_test_fake');
    expect(v2Create).toHaveBeenCalledTimes(1);
  });

  it('still returns the account when the payout schedule cannot be set', async () => {
    v1Update.mockRejectedValue(new Error('not allowed'));
    await expect(
      setup(false).createDriverExpressAccount('drv_1', 'd@x.ca'),
    ).resolves.toBe('acct_v2');
  });
});

describe('isConnectAccountReady', () => {
  it.each([
    // v1 accounts (card_payments + transfers): unchanged behaviour
    [{ chargesEnabled: true, payoutsEnabled: true }, true],
    [{ chargesEnabled: true, payoutsEnabled: false }, false],
    // v2 recipient accounts: no charges, transfers capability instead
    [
      { chargesEnabled: false, payoutsEnabled: true, transfersActive: true },
      true,
    ],
    [
      { chargesEnabled: false, payoutsEnabled: true, transfersActive: false },
      false,
    ],
    [
      { chargesEnabled: false, payoutsEnabled: false, transfersActive: true },
      false,
    ],
  ])('%j -> %s', (account, expected) => {
    expect(isConnectAccountReady(account)).toBe(expected);
  });
});
