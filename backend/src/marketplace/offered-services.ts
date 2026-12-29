/**
 * Services currently offered (the ones the mobile apps can book). Car rental
 * and experiences are not offered, so the admin portal does not show them.
 */
export const OFFERED_SERVICE_TYPES = ['RIDE', 'PER_HOUR', 'DELIVERY'];

const SERVICE_NAMES: Record<string, string> = {
  RIDE: 'regular rides',
  PER_HOUR: 'hourly bookings',
  DELIVERY: 'deliveries',
};

/** "hourly bookings and deliveries", for messages to people. */
export function serviceNames(types: string[]): string {
  return types.map((t) => SERVICE_NAMES[t] ?? t).join(' and ');
}
