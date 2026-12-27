/**
 * Turns what people type ("(416) 555-1234", "1 416 555 1234", "0044 …") into
 * the +15551234567 form the server needs. Returns null when it cannot be a
 * phone number. Without a country code the number is taken as Canada/US.
 */
export function toE164(raw: string): string | null {
  const text = raw.trim().replace(/^00/, '+');
  const digits = text.replace(/\D/g, '');
  const full = text.startsWith('+')
    ? digits
    : digits.length === 10
      ? `1${digits}`
      : digits;
  if (full.startsWith('1')) {
    return /^1[2-9]\d{9}$/.test(full) ? `+${full}` : null;
  }
  return text.startsWith('+') && /^[2-9]\d{7,14}$/.test(full) ? `+${full}` : null;
}

export const PHONE_HELP =
  'Enter a 10-digit phone number, such as 416 555 1234. Outside Canada and the US, start with + and the country code.';
