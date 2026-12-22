const ACRONYMS = new Set([
  'ai', 'api', 'cms', 'faq', 'fcm', 'gps', 'id', 'ip', 'kpi', 'kyc', 'otp', 'pdf', 'sin',
  'sla', 'sms', 'sos', 'sso', 'totp', 'ui', 'url', 'vip', 'eta', 'gst', 'hst', 'pst', 'qst',
]);

/** Database codes such as DRIVING_LICENSE or NEEDS_RESUBMISSION (at least two words). */
const ENUM_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

export function isEnumCode(v: unknown): v is string {
  return typeof v === 'string' && ENUM_CODE.test(v);
}

/** DRIVING_LICENSE -> "Driving License". Anything that is not a code is returned unchanged. */
export function humanize(v: string): string;
export function humanize(v: unknown): unknown;
export function humanize(v: unknown): unknown {
  if (!isEnumCode(v)) return v;
  return v
    .split('_')
    .map((w) => {
      const lower = w.toLowerCase();
      return ACRONYMS.has(lower) ? lower.toUpperCase() : lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

/** Like humanize, but also turns underscores in any other value into spaces. */
export function label(v: string): string {
  return ENUM_CODE.test(v) ? (humanize(v) as string) : v.replace(/_/g, ' ');
}
