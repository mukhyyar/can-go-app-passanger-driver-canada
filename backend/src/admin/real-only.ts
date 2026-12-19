import { PrismaService } from '../prisma/prisma.service';

const realRide = { isTest: false };
const realUser = { isTestAccount: false };
const realDriver = { user: realUser };

/** Condition that leaves test-account data out of each model. */
export const REAL_ONLY: Record<string, object> = {
  Ride: realRide,
  Offer: { ride: realRide },
  Payment: { ride: realRide },
  RideFinancial: { ride: realRide },
  Refund: { payment: { ride: realRide } },
  Rating: { ride: realRide },
  User: realUser,
  PassengerProfile: { user: realUser },
  DriverProfile: realDriver,
  DriverWalletEntry: { driver: realDriver },
  DriverPayout: { driver: realDriver },
};

const FILTERED = ['findMany', 'findFirst', 'count', 'aggregate', 'groupBy'];

/**
 * A client for reporting: its list and total queries skip test accounts and
 * test rides. Raw SQL is not covered and has to filter for itself.
 */
export function realOnly(prisma: PrismaService): PrismaService {
  // Unit tests pass plain mocks.
  if (typeof prisma?.$extends !== 'function') return prisma;
  return prisma.$extends({
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          const filter = REAL_ONLY[model];
          if (!filter || !FILTERED.includes(operation)) return query(args);
          const next = (args ?? {}) as { where?: object };
          return query({
            ...next,
            where: next.where ? { AND: [next.where, filter] } : filter,
          } as typeof args);
        },
      },
    },
  }) as unknown as PrismaService;
}
