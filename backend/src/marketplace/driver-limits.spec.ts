jest.mock('@nestjs/config', () => ({
  ConfigService: class MockConfigService {
    get = jest.fn();
  },
}));
jest.mock('@nestjs/jwt', () => ({
  JwtService: class MockJwtService {
    sign = jest.fn();
    verify = jest.fn();
  },
}));
jest.mock('../storage/storage.service', () => ({ StorageService: class {} }));

import { OfferStatus, RideStatus } from '@prisma/client';
import { MarketplaceService } from './marketplace.service';

const rate = (vehicleClass: string, guidanceAmount: number) => ({
  vehicleClass,
  guidanceAmount,
  minBid: guidanceAmount * 0.8,
  maxBid: guidanceAmount * 1.5,
});

const openRide = (offers: unknown[] = []) => ({
  id: 'ride-1',
  status: RideStatus.WAITING_FOR_OFFERS,
  pickupAt: new Date(Date.now() + 86_400_000),
  requestExpiresAt: new Date(Date.now() + 86_400_000),
  createdAt: new Date(),
  currency: 'CAD',
  vehicleClassIds: ['economy', 'van'],
  passenger: { userId: 'passenger-user', fullName: 'P' },
  offers,
  priceSnapshot: {
    ...rate('economy', 100),
    classRates: {
      '*': rate('*', 100),
      economy: rate('economy', 100),
      van: rate('van', 200),
      luxury: rate('luxury', 300),
    },
  },
});

function setup(ride: unknown) {
  const prisma = {
    user: {
      findUnique: jest.fn(({ where }) =>
        Promise.resolve(
          where.id === 'driver-user'
            ? {
                id: where.id,
                role: 'DRIVER',
                driverProfile: {
                  id: 'drv-1',
                  isActivated: true,
                  approvalStatus: 'APPROVED',
                },
              }
            : { id: where.id, role: 'PASSENGER', driverProfile: null },
        ),
      ),
    },
    ride: { findUnique: jest.fn().mockResolvedValue(ride) },
    vehicle: {
      findFirst: jest.fn().mockResolvedValue({ vehicleClass: 'van' }),
    },
  };
  return new MarketplaceService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { priceBreakdown: jest.fn(), enrichOffer: jest.fn() } as never,
    {} as never,
    { get: jest.fn() } as never,
  );
}

describe('bid limits shown to a driver', () => {
  it("shows the limits of the driver's default vehicle", async () => {
    const ride = await setup(openRide()).getRideForActor(
      'driver-user',
      'ride-1',
    );
    expect(ride.priceSnapshot).toMatchObject(rate('van', 200));
    expect(ride.pricingGuidance).toMatchObject({ minBid: 160, maxBid: 300 });
    // The bid form switches to these when another vehicle is chosen.
    expect(ride.pricingGuidance?.byVehicleClass?.luxury).toMatchObject({
      minBid: 240,
      maxBid: 450,
    });
    expect(ride.priceSnapshot).not.toHaveProperty('classRates');
  });

  it('shows the limits of the vehicle on an open bid', async () => {
    const offer = {
      id: 'offer-1',
      driverId: 'drv-1',
      status: OfferStatus.ACTIVE,
      bidAmount: 310,
      vehicle: { vehicleClass: 'luxury' },
    };
    const ride = await setup(openRide([offer])).getRideForActor(
      'driver-user',
      'ride-1',
    );
    expect(ride.pricingGuidance).toMatchObject({ minBid: 240, maxBid: 450 });
  });

  it('keeps the request price for the passenger', async () => {
    const ride = await setup(openRide()).getRideForActor(
      'passenger-user',
      'ride-1',
    );
    expect(ride.pricingGuidance).toMatchObject({ minBid: 80, maxBid: 150 });
    expect(ride.pricingGuidance).not.toHaveProperty('byVehicleClass');
    expect(ride.priceSnapshot).not.toHaveProperty('classRates');
  });
});
