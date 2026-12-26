export const DRIVER_ACCOUNT: Record<string, { label: string; tone: 'ok' | 'warn' | 'bad' | 'info' }> = {
  ACTIVE: { label: 'Active', tone: 'ok' },
  PROFILE_INCOMPLETE: { label: 'Profile not completed', tone: 'warn' },
  SUSPENDED: { label: 'Suspended', tone: 'bad' },
  TEST: { label: 'Test account', tone: 'info' },
  DELETED: { label: 'Deleted', tone: 'bad' },
};
