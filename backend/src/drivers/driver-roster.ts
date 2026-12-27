import { Prisma } from '@prisma/client';

/**
 * The one rule for admin pages that list "all drivers": every driver profile,
 * nothing left out. Test and deleted accounts are listed with a label, and
 * their money stays out of totals. Pages must not add their own filter or cap.
 */
export const DRIVER_IDENTITY = {
  id: true,
  userId: true,
  fullName: true,
  createdAt: true,
  user: {
    select: {
      email: true,
      phoneE164: true,
      isSuspended: true,
      isTestAccount: true,
      archivedAt: true,
      passengerProfile: { select: { fullName: true } },
    },
  },
} satisfies Prisma.DriverProfileSelect;

type Named = {
  id: string;
  fullName?: string | null;
  user?: {
    email?: string | null;
    phoneE164?: string | null;
    passengerProfile?: { fullName: string } | null;
  } | null;
};

/** Newest first, so a driver who just signed up is on the first page. */
export const DRIVER_ORDER = {
  createdAt: 'desc',
} satisfies Prisma.DriverProfileOrderByWithRelationInput;

/**
 * Name to show for a driver. Phone and Apple sign-ups have no name until the
 * driver completes the profile, so fall back to something that identifies them.
 */
export function driverName(d: Named): string {
  return (
    d.fullName?.trim() ||
    d.user?.passengerProfile?.fullName?.trim() ||
    d.user?.email ||
    d.user?.phoneE164 ||
    `No name (${d.id.slice(-6).toUpperCase()})`
  );
}

export type DriverAccount =
  'DELETED' | 'TEST' | 'SUSPENDED' | 'PROFILE_INCOMPLETE' | 'ACTIVE';

export function driverAccount(d: {
  fullName?: string | null;
  user?: {
    isSuspended?: boolean;
    isTestAccount?: boolean;
    archivedAt?: Date | null;
  } | null;
}): DriverAccount {
  if (d.user?.archivedAt) return 'DELETED';
  if (d.user?.isTestAccount) return 'TEST';
  if (d.user?.isSuspended) return 'SUSPENDED';
  return d.fullName?.trim() ? 'ACTIVE' : 'PROFILE_INCOMPLETE';
}
