/**
 * Number of reverse-proxy hops (nginx etc.) in front of the API.
 * Required so `req.ip` (used by the rate limiter) is the real client IP
 * instead of the proxy IP. Defaults to 1 outside local/dev; override with
 * TRUST_PROXY=0|false (direct access) or a hop count.
 */
function parseTrustProxy(): number | boolean {
  const raw = (process.env.TRUST_PROXY ?? '').trim().toLowerCase();
  if (raw === 'false' || raw === '0') return false;
  if (raw === 'true') return 1;
  if (/^\d+$/.test(raw)) return parseInt(raw, 10);
  const env = process.env.NODE_ENV ?? 'local';
  return env === 'local' || env === 'development' || env === 'test' ? false : 1;
}

function resolveAppleServiceId(): string {
  return (process.env.APPLE_SERVICE_ID ?? '').trim() || 'com.canride.auth';
}

export default () => ({
  nodeEnv: process.env.NODE_ENV ?? 'local',
  trustProxy: parseTrustProxy(),
  port: parseInt(process.env.PORT ?? '3000', 10),
  appName: process.env.APP_NAME ?? 'can-go-api',
  databaseUrl: process.env.DATABASE_URL,
  redisUrl: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
  corsOrigins: (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET,
    refreshSecret: process.env.JWT_REFRESH_SECRET,
    accessTtl: process.env.JWT_ACCESS_TTL ?? '15m',
    refreshTtl: process.env.JWT_REFRESH_TTL ?? '30d',
  },
  oauth: {
    googleClientIds: Array.from(
      new Set([
        '400688849973-d3h2obnaoghc3ags7gsuo5j4a81drhr1.apps.googleusercontent.com',
        '400688849973-ba7bgucq57b9pd4uoq0fcinqu9j4bpqh.apps.googleusercontent.com',
        '400688849973-kmbvas6jpqfvn1o07psss2o9e9cdbqrs.apps.googleusercontent.com',
        '400688849973-fbha0s94bbh83cu7e1808nrgidfhgk0q.apps.googleusercontent.com',
        '400688849973-d326nvm7tpaf68ic61te5ngbtqoaraf0.apps.googleusercontent.com',
        ...(
          process.env.GOOGLE_OAUTH_CLIENT_IDS ??
          process.env.GOOGLE_OAUTH_CLIENT_ID ??
          ''
        )
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      ]),
    ),
    appleServiceId: resolveAppleServiceId(),
    appleClientIds: Array.from(
      new Set([
        'com.canride.passenger',
        'com.canride.driver',
        resolveAppleServiceId(),
        ...(process.env.APPLE_CLIENT_IDS ?? process.env.APPLE_CLIENT_ID ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      ]),
    ),
    /** Local/dev only — never enabled when NODE_ENV is production. */
    localMock:
      process.env.NODE_ENV !== 'production' &&
      (process.env.NODE_ENV === 'local' ||
        process.env.NODE_ENV === 'development' ||
        process.env.OAUTH_LOCAL_MOCK === 'true'),
  },
  providers: {
    payment: process.env.PAYMENT_PROVIDER ?? 'dev',
    payout: process.env.PAYOUT_PROVIDER ?? 'dev',
    sms: process.env.SMS_PROVIDER ?? 'twilio',
    otp: process.env.OTP_PROVIDER ?? 'prisma',
  },
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY,
    /** Public pk_test_ / pk_live_ — safe to expose to mobile/web clients. */
    publishableKey: process.env.STRIPE_PUBLISHABLE_KEY,
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
    /** Used only by test accounts created in the admin portal. */
    testSecretKey: process.env.STRIPE_TEST_SECRET_KEY,
    testPublishableKey: process.env.STRIPE_TEST_PUBLISHABLE_KEY,
    testWebhookSecret: process.env.STRIPE_TEST_WEBHOOK_SECRET,
    /** Apple Pay merchant identifier (e.g. merchant.com.canride.passenger) */
    merchantId: process.env.STRIPE_MERCHANT_ID,
    connectReturnUrl: process.env.STRIPE_CONNECT_RETURN_URL,
    connectRefreshUrl: process.env.STRIPE_CONNECT_REFRESH_URL,
  },
  twilio: {
    accountSid: process.env.TWILIO_ACCOUNT_SID,
    authToken: process.env.TWILIO_AUTH_TOKEN,
    fromNumber: process.env.TWILIO_FROM_NUMBER,
    messagingServiceSid: process.env.TWILIO_MESSAGING_SERVICE_SID,
  },
  admin: {
    totpEnforce: process.env.ADMIN_TOTP_ENFORCE === 'true',
    /**
     * An admin without 2FA can sign in, but only to set it up. Turned off by
     * ADMIN_REQUIRE_2FA=false, unless ADMIN_TOTP_ENFORCE (production) is on.
     */
    requireTwoFactor:
      process.env.ADMIN_TOTP_ENFORCE === 'true' ||
      process.env.ADMIN_REQUIRE_2FA !== 'false',
    passengerWebBase: (
      process.env.PASSENGER_WEB_BASE ||
      ((process.env.NODE_ENV ?? 'local') === 'production'
        ? 'https://www.can-rides.ca'
        : 'http://127.0.0.1:3002')
    ).replace(/\/+$/, ''),
    adminWebBase: (
      process.env.ADMIN_WEB_BASE ||
      ((process.env.NODE_ENV ?? 'local') === 'production'
        ? 'https://admin.can-rides.ca'
        : 'http://127.0.0.1:3001')
    ).replace(/\/+$/, ''),
    alertEmails: (process.env.ADMIN_ALERT_EMAILS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },
  maps: {
    provider: process.env.MAPS_PROVIDER ?? 'google',
    googleApiKey: process.env.GOOGLE_MAPS_API_KEY,
    /** Browser Maps JS key (HTTP-referrer restricted). Falls back to server key for local. */
    googleBrowserApiKey:
      process.env.GOOGLE_MAPS_BROWSER_API_KEY ||
      process.env.GOOGLE_MAPS_API_KEY ||
      '',
  },
  launchGate: {
    allowDevPaymentInProduction:
      process.env.ALLOW_DEV_PAYMENT_IN_PRODUCTION === 'true',
    allowMockSmsInProduction:
      process.env.ALLOW_MOCK_SMS_IN_PRODUCTION === 'true',
    /** Set true only after staging E2E green with real Payment/Payout/SMS. */
    stagingE2ePassed: process.env.STAGING_E2E_PASSED === 'true',
    /** Emergency only — bypasses STAGING_E2E_PASSED (still logged loudly). */
    allowProdWithoutStagingE2e:
      process.env.ALLOW_PROD_WITHOUT_STAGING_E2E === 'true',
  },
  /**
   * Ride marketplace lifecycle (see ride-lifecycle.ts).
   * Request expiry is pickupAt + unfulfilledGrace — never createdAt + fixed TTL.
   */
  rideLifecycle: {
    unfulfilledGraceMinutes: parseInt(
      process.env.RIDE_UNFULFILLED_GRACE_MINUTES ?? '60',
      10,
    ),
    paymentTtlMinutes: parseInt(
      process.env.RIDE_PAYMENT_TTL_MINUTES ?? '15',
      10,
    ),
    immediateThresholdMinutes: parseInt(
      process.env.RIDE_IMMEDIATE_THRESHOLD_MINUTES ?? '120',
      10,
    ),
  },
  firebase: {
    projectId: process.env.FIREBASE_PROJECT_ID ?? 'can-go-platform',
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH,
    serviceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
  },
  s3: {
    endpoint: process.env.S3_ENDPOINT,
    /** Host phones/browsers should use (LAN IP or public MinIO). Falls back to endpoint. */
    publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || process.env.S3_ENDPOINT,
    region: process.env.S3_REGION ?? 'us-east-1',
    accessKey: process.env.S3_ACCESS_KEY,
    secretKey: process.env.S3_SECRET_KEY,
    documentsBucket: process.env.S3_BUCKET_DOCUMENTS ?? 'cango-documents',
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
  },
  wallet: {
    currency: (process.env.WALLET_CURRENCY ?? 'CAD').toUpperCase(),
    minWithdrawalCad: process.env.WALLET_MIN_WITHDRAWAL_CAD ?? '10',
    maxWithdrawalCad: process.env.WALLET_MAX_WITHDRAWAL_CAD ?? '5000',
    manualReviewAlertCad: process.env.WALLET_MANUAL_REVIEW_ALERT_CAD ?? '5000',
    holdDays: parseInt(process.env.WALLET_HOLD_DAYS ?? '3', 10),
    dailyWithdrawalLimitCad:
      process.env.WALLET_DAILY_WITHDRAWAL_LIMIT_CAD || '',
    defaultCommissionPct: process.env.WALLET_DEFAULT_COMMISSION_PCT ?? '20',
  },
  email: {
    enabled: process.env.EMAIL_ENABLED === 'true',
    /**
     * Transport priority (DigitalOcean blocks outbound SMTP):
     * 1) EMAIL_RELAY_URL + EMAIL_RELAY_KEY → cPanel PHP HTTPS relay
     * 2) RESEND_API_KEY → Resend HTTP API
     * 3) SMTP_* → direct SMTP (local/dev only on DO)
     */
    relayUrl: process.env.EMAIL_RELAY_URL?.trim() || undefined,
    relayKey: process.env.EMAIL_RELAY_KEY?.trim() || undefined,
    resendApiKey: process.env.RESEND_API_KEY?.trim() || undefined,
    smtpHost: process.env.SMTP_HOST ?? 'mail.can-rides.ca',
    smtpPort: parseInt(process.env.SMTP_PORT ?? '465', 10),
    smtpUser: process.env.SMTP_USER ?? 'no-reply@can-rides.ca',
    smtpPass: process.env.SMTP_PASS,
    fromAddress: process.env.SMTP_FROM ?? 'Can Ride <no-reply@can-rides.ca>',
    assetBaseUrl:
      process.env.EMAIL_ASSET_BASE_URL ?? 'https://www.can-rides.ca/brand',
    appDeeplinkBaseUrl: process.env.APP_DEEPLINK_BASE_URL ?? 'canride://',
  },
  postRide: {
    tipReminderDelayMinutes: parseInt(
      process.env.POST_RIDE_TIP_REMINDER_DELAY_MINUTES ?? '60',
      10,
    ),
  },
});
