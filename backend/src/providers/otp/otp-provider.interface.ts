export type OtpPurpose =
  'register' | 'login' | 'verify_phone' | 'password_reset';

export type OtpVerifyFailureReason =
  | 'NOT_FOUND'
  | 'CONSUMED'
  | 'EXPIRED'
  | 'TOO_MANY_ATTEMPTS'
  | 'INCORRECT_CODE';

export interface OtpProvider {
  readonly name: string;
  issue(
    phoneE164: string,
    purpose: OtpPurpose,
  ): Promise<{ challengeId: string; expiresAt: Date; debugCode?: string }>;
  verify(
    challengeId: string,
    code: string,
    options?: { consume?: boolean },
  ): Promise<{
    ok: boolean;
    reason?: OtpVerifyFailureReason;
    challengeId?: string;
    phoneE164?: string;
    purpose?: OtpPurpose;
  }>;
  consume(challengeId: string): Promise<boolean>;
}

export const OTP_PROVIDER = Symbol('OTP_PROVIDER');
