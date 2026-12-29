import { frozenPromoDiscount } from './promo.util';
import {
  commissionRate as frozenRate,
  frozenCommission,
} from './commission.util';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailEventsService } from '../email/email-events.service';
import {
  DocumentLifecycleStatus,
  DocumentReviewStatus,
  DriverApprovalStatus,
  DriverPayoutStatus,
  OfferStatus,
  Prisma,
  RideStatus,
  SupportCaseStatus,
  SupportCaseType,
  UserRole,
  WalletDirection,
  WalletEntryStatus,
  WalletEntryType,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
} from '../providers/payment/payment-provider.interface';
import {
  isConnectAccountReady,
  StripeConnectService,
} from '../providers/stripe/stripe-connect.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PromoService } from '../cms/cms.service';
import {
  asJson,
  PricingService,
  round2,
  doubleForRoundTrip,
  guidanceForVehicle,
  limitsByVehicleClass,
  type PriceSnapshot,
} from './pricing.service';
import type {
  AddRideTipDto,
  CreateChangeRequestDto,
  CreateOfferDto,
  CreatePaymentIntentDto,
  CreateRideDto,
  PaymentQuoteDto,
  PayLostItemFeeDto,
  ReportRideDto,
  ResolveLostItemDto,
  RespondLostItemDto,
  SetLostItemPickupLocationDto,
  UpdateOfferDto,
  UpdateRideDto,
} from './dto/marketplace.dto';
import { isAllowedOfferValidity, OFFER_OPTION_KEYS } from './offer.constants';
import { TrackingGateway } from '../tracking/tracking.gateway';
import { LocationStoreService } from '../tracking/location-store.service';
import {
  MAPS_PROVIDER,
  type MapsProvider,
} from '../maps/maps-provider.interface';
import {
  computeEnRouteEligibility,
  formatTimeFriendly,
} from '../trips/trip-schedule-gate.util';
import { RideLifecycleService } from './ride-lifecycle.service';
import {
  computeEnquiryDiscountState,
  ENQUIRY_DISCOUNT_PCT,
  loadRideLifecycleConfig,
  serializeLifecycleFlags,
  isOverdueBooking,
  UNCONFIRMED_ENQUIRY_STATUSES,
} from './ride-lifecycle';

import { OfferPresentationService } from './offer-presentation.service';
import {
  CancellationPolicyService,
  publicTierKey,
  resolveIncludedWaitingMinutes,
} from './cancellation-policy.service';
import { DriverCancellationService } from './driver-cancellation.service';
import {
  isMaterialRideEdit,
  isPassengerEditableStatus,
} from './ride-update.logic';
import { WaitingTimeService } from './waiting-time.service';
import { validateRideSchedule } from './ride-schedule.logic';
import { StorageService } from '../storage/storage.service';
import { sanitizeContentDispositionFilename } from '../drivers/vehicle-photos.util';
import { REQUIRED_DOC_TYPES } from '../drivers/documents.constants';

const DEFAULT_OFFER_VALIDITY_SECONDS = 30 * 60;

@Injectable()
export class MarketplaceService {
  private readonly payTtlMs: number;
  private readonly logger = new Logger(MarketplaceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
    @Inject(PAYMENT_PROVIDER) private readonly payments: PaymentProvider,
    private readonly notifications: NotificationsService,
    private readonly promos: PromoService,
    private readonly lifecycle: RideLifecycleService,
    private readonly presentation: OfferPresentationService,
    private readonly storage: StorageService,
    private readonly config: ConfigService,
    @Optional() private readonly tracking?: TrackingGateway,
    @Optional() private readonly stripeConnect?: StripeConnectService,
    @Optional() private readonly emailEvents?: EmailEventsService,
    @Optional() private readonly cancellationPolicy?: CancellationPolicyService,
    @Optional() private readonly driverCancellation?: DriverCancellationService,
    @Optional()
    @Inject(MAPS_PROVIDER)
    private readonly maps?: MapsProvider,
    @Optional() private readonly locationStore?: LocationStoreService,
    @Optional() private readonly waiting?: WaitingTimeService,
  ) {
    this.payTtlMs = loadRideLifecycleConfig().paymentTtlMs;
  }

  /** Public Stripe client configuration for PaymentSheet — never the secret key. */
  private async stripeClientConfig(rideId: string) {
    const ride = await this.prisma.ride.findUnique({
      where: { id: rideId },
      select: { isTest: true },
    });
    const publishableKey =
      this.config
        .get<string>(
          ride?.isTest ? 'stripe.testPublishableKey' : 'stripe.publishableKey',
        )
        ?.trim() || null;
    const merchantId =
      this.config.get<string>('stripe.merchantId')?.trim() || null;
    return {
      paymentProvider: this.payments.name,
      stripePublishableKey: publishableKey,
      stripeMerchantId: merchantId,
    };
  }

  // ---------- Passenger rides ----------

  /** Whether a code would be accepted at booking. Does not count as a use. */
  async checkPromo(code: string, serviceType?: string) {
    const promo = await this.promos.validate(code, 'CAD', serviceType);
    if (!promo) throw new BadRequestException('Enter a promo code');
    return {
      code: promo.code,
      percentOff: promo.percentOff != null ? Number(promo.percentOff) : null,
      amountOff: promo.amountOff != null ? Number(promo.amountOff) : null,
      currency: promo.currency,
      serviceTypes: promo.serviceTypes,
    };
  }

  async createRide(
    userId: string,
    dto: CreateRideDto,
    idempotencyKey?: string,
    ip?: string,
  ) {
    const passenger = await this.requirePassenger(userId);

    if (idempotencyKey) {
      const existing = await this.prisma.ride.findUnique({
        where: { idempotencyKey },
      });
      if (existing) return this.getRideForActor(userId, existing.id);
    }

    const vehicleClass = dto.vehicleClassIds[0] ?? '*';
    const currency = dto.currency ?? 'CAD';
    const passengerUser = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { passengerProfile: true },
    });
    const vip = passengerUser?.passengerProfile?.isVip === true;
    const quote = await this.pricing.quoteRide({
      serviceType: dto.serviceType,
      fromLat: dto.fromLat,
      fromLng: dto.fromLng,
      toLat: dto.toLat,
      toLng: dto.toLng,
      distanceKm: dto.distanceKm,
      durationMin: dto.durationMin,
      vehicleClass,
      currency,
      hours: dto.hours,
      days: dto.days,
      catalogItemId: dto.catalogItemId,
      vip,
    });

    const promo = await this.promos.validate(
      dto.promoCode,
      currency,
      dto.serviceType,
    );
    const isRoundTrip =
      dto.isRoundTrip === true ||
      String(dto.isRoundTrip).toLowerCase() === 'true' ||
      Boolean(dto.returnAt);
    let snapshot: PriceSnapshot & { promo?: Record<string, unknown> } = {
      ...quote,
      isRoundTrip,
      legs: isRoundTrip ? 2 : 1,
    };
    if (isRoundTrip) snapshot = doubleForRoundTrip(snapshot);
    if (promo) {
      // Terms only; the discount is taken off each offer's passenger total.
      snapshot = {
        ...snapshot,
        promo: {
          code: promo.code,
          percentOff: promo.percentOff,
          amountOff: promo.amountOff,
        },
      };
    }

    const requiredOptions = this.resolveRequiredOptions(dto);

    const pickupAt = new Date(dto.pickupAt);
    const returnAtDate = dto.returnAt ? new Date(dto.returnAt) : undefined;
    validateRideSchedule({
      pickupAt,
      isRoundTrip,
      returnAt: returnAtDate,
    });

    const resolvedPickupWaitMin =
      dto.pickupWaitMin ??
      resolveIncludedWaitingMinutes({
        fromLabel: dto.fromLabel,
        flight: dto.flight,
        pickupAt,
        createdAt: new Date(),
        minutes: await this.waiting?.forService(dto.serviceType),
      });

    const booker = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isTestAccount: true },
    });
    const ride = await this.prisma.ride.create({
      data: {
        passengerId: passenger.id,
        isTest: booker?.isTestAccount === true,
        status: RideStatus.WAITING_FOR_OFFERS,
        serviceType: dto.serviceType,
        fromLabel: dto.fromLabel,
        toLabel: dto.toLabel,
        fromLat: dto.fromLat,
        fromLng: dto.fromLng,
        toLat: dto.toLat,
        toLng: dto.toLng,
        pickupAt,
        returnAt: returnAtDate,
        isRoundTrip,
        pickupWaitMin: resolvedPickupWaitMin,
        returnWaitMin: dto.returnWaitMin,
        vehicleClassIds: dto.vehicleClassIds,
        adults: dto.adults ?? 1,
        childSeatsJson: (dto.childSeatsJson ?? {}) as Prisma.InputJsonValue,
        flight: dto.flight,
        returnFlight: dto.returnFlight,
        signage: dto.signage,
        comment: dto.comment,
        requiredOptions: requiredOptions,
        promoCode: promo?.code ?? dto.promoCode,
        currency,
        priceSnapshot: asJson(snapshot),
        idempotencyKey: idempotencyKey ?? undefined,
        // Source of truth: pickupAt + grace — never createdAt + fixed TTL
        requestExpiresAt: this.lifecycle.computeRequestExpiresAt(pickupAt),
      },
    });

    if (promo) await this.promos.incrementUse(promo.id);

    await this.transition(
      ride.id,
      null,
      RideStatus.WAITING_FOR_OFFERS,
      'passenger',
      userId,
      { action: 'createRide', quote: guidanceForVehicle(snapshot, null) },
    );
    await this.audit(userId, 'ride.create', 'Ride', ride.id, ip);
    void this.notifyDriversOfNewRequest(ride);
    return this.getRideForActor(userId, ride.id);
  }

  async updateRide(
    userId: string,
    rideId: string,
    dto: UpdateRideDto,
    ip?: string,
  ) {
    const passenger = await this.requirePassenger(userId);
    const ride = await this.prisma.ride.findFirst({
      where: { id: rideId, passengerId: passenger.id },
    });
    if (!ride) throw new NotFoundException('Ride not found');
    if (!isPassengerEditableStatus(ride.status)) {
      throw new BadRequestException(`Cannot edit ride in ${ride.status}`);
    }

    const priorSnap =
      ride.priceSnapshot && typeof ride.priceSnapshot === 'object'
        ? (ride.priceSnapshot as Record<string, unknown>)
        : {};

    const fromLabel = dto.fromLabel ?? ride.fromLabel;
    const toLabel = dto.toLabel !== undefined ? dto.toLabel : ride.toLabel;
    const fromLat = dto.fromLat ?? ride.fromLat;
    const fromLng = dto.fromLng ?? ride.fromLng;
    const toLat = dto.toLat !== undefined ? dto.toLat : ride.toLat;
    const toLng = dto.toLng !== undefined ? dto.toLng : ride.toLng;
    const pickupAt = dto.pickupAt ? new Date(dto.pickupAt) : ride.pickupAt;
    const isRoundTrip =
      dto.isRoundTrip !== undefined
        ? dto.isRoundTrip === true ||
          String(dto.isRoundTrip).toLowerCase() === 'true'
        : Boolean(ride.isRoundTrip) || Boolean(ride.returnAt);
    const returnAtRaw = isRoundTrip
      ? dto.returnAt !== undefined
        ? dto.returnAt
          ? new Date(dto.returnAt)
          : null
        : ride.returnAt
      : null;
    validateRideSchedule({
      pickupAt,
      isPickupExplicitlyUpdated: Boolean(dto.pickupAt),
      isRoundTrip,
      returnAt: returnAtRaw,
      isReturnExplicitlyUpdated: Boolean(dto.returnAt),
    });
    const vehicleClassIds = dto.vehicleClassIds ?? ride.vehicleClassIds;
    if (!vehicleClassIds.length) {
      throw new BadRequestException('vehicleClassIds required');
    }

    const hours =
      dto.hours ??
      (typeof priorSnap.hours === 'number' ? priorSnap.hours : undefined);
    const days =
      dto.days ??
      (typeof priorSnap.days === 'number' ? priorSnap.days : undefined);
    const catalogItemId =
      dto.catalogItemId ??
      (typeof priorSnap.catalogItemId === 'string'
        ? priorSnap.catalogItemId
        : undefined);

    const material = isMaterialRideEdit(
      {
        fromLabel: ride.fromLabel,
        toLabel: ride.toLabel,
        fromLat: ride.fromLat,
        fromLng: ride.fromLng,
        toLat: ride.toLat,
        toLng: ride.toLng,
        pickupAt: ride.pickupAt,
        returnAt: ride.returnAt,
        isRoundTrip: ride.isRoundTrip,
        vehicleClassIds: ride.vehicleClassIds,
        hours: typeof priorSnap.hours === 'number' ? priorSnap.hours : null,
        days: typeof priorSnap.days === 'number' ? priorSnap.days : null,
      },
      {
        fromLabel,
        toLabel,
        fromLat,
        fromLng,
        toLat,
        toLng,
        pickupAt,
        returnAt: returnAtRaw,
        isRoundTrip,
        vehicleClassIds,
        hours: hours ?? null,
        days: days ?? null,
      },
    );

    const passengerUser = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { passengerProfile: true },
    });
    const vip = passengerUser?.passengerProfile?.isVip === true;
    const vehicleClass = vehicleClassIds[0] ?? '*';
    const currency = ride.currency;
    const quote = await this.pricing.quoteRide({
      serviceType: ride.serviceType,
      fromLat,
      fromLng,
      toLat: toLat ?? undefined,
      toLng: toLng ?? undefined,
      distanceKm: dto.distanceKm,
      durationMin: dto.durationMin,
      vehicleClass,
      currency,
      hours,
      days,
      catalogItemId,
      vip,
    });

    let snapshot: PriceSnapshot & { promo?: Record<string, unknown> } = {
      ...quote,
      isRoundTrip,
      legs: isRoundTrip ? 2 : 1,
    };
    if (isRoundTrip) snapshot = doubleForRoundTrip(snapshot);
    if (priorSnap.promo && typeof priorSnap.promo === 'object') {
      snapshot = {
        ...snapshot,
        promo: priorSnap.promo as Record<string, unknown>,
      };
    }

    const adults = dto.adults ?? ride.adults;
    const childSeatsJson =
      dto.childSeatsJson !== undefined
        ? dto.childSeatsJson
        : ((ride.childSeatsJson as Record<string, unknown>) ?? {});
    const flight = dto.flight !== undefined ? dto.flight : ride.flight;
    const returnFlight =
      dto.returnFlight !== undefined ? dto.returnFlight : ride.returnFlight;
    const signage = dto.signage !== undefined ? dto.signage : ride.signage;
    const comment = dto.comment !== undefined ? dto.comment : ride.comment;
    // A new pickup place, flight or time can mean another free waiting time.
    const waitChanged =
      fromLabel !== ride.fromLabel ||
      (flight || null) !== (ride.flight || null) ||
      pickupAt.getTime() !== ride.pickupAt.getTime();
    const pickupWaitMin =
      dto.pickupWaitMin ??
      (waitChanged
        ? resolveIncludedWaitingMinutes({
            fromLabel,
            flight,
            pickupAt,
            createdAt: new Date(),
            minutes: await this.waiting?.forService(ride.serviceType),
          })
        : ride.pickupWaitMin);
    const returnWaitMin =
      dto.returnWaitMin !== undefined ? dto.returnWaitMin : ride.returnWaitMin;

    const requiredOptions = this.resolveRequiredOptions({
      serviceType: ride.serviceType as CreateRideDto['serviceType'],
      fromLabel,
      fromLat,
      fromLng,
      pickupAt: pickupAt.toISOString(),
      vehicleClassIds,
      signage: signage ?? undefined,
      childSeatsJson,
      requiredOptions:
        dto.requiredOptions ??
        (Array.isArray(ride.requiredOptions)
          ? (ride.requiredOptions as string[])
          : undefined),
    });

    const nextStatus = material ? RideStatus.WAITING_FOR_OFFERS : ride.status;

    if (material) {
      await this.prisma.offer.updateMany({
        where: {
          rideId,
          status: { in: [OfferStatus.ACTIVE, OfferStatus.SELECTED] },
        },
        data: { status: OfferStatus.WITHDRAWN, withdrawnAt: new Date() },
      });
    }

    await this.prisma.ride.update({
      where: { id: rideId },
      data: {
        fromLabel,
        toLabel,
        fromLat,
        fromLng,
        toLat,
        toLng,
        pickupAt,
        returnAt: isRoundTrip ? (returnAtRaw ?? undefined) : null,
        isRoundTrip,
        pickupWaitMin,
        returnWaitMin,
        vehicleClassIds,
        adults,
        childSeatsJson: childSeatsJson as Prisma.InputJsonValue,
        flight,
        returnFlight: isRoundTrip ? returnFlight : null,
        signage,
        comment,
        requiredOptions: requiredOptions,
        priceSnapshot: asJson(snapshot),
        requestExpiresAt: this.lifecycle.computeRequestExpiresAt(pickupAt),
        status: nextStatus,
        ...(material ? { selectedOfferId: null, assignedDriverId: null } : {}),
      },
    });

    await this.transition(
      rideId,
      ride.status,
      nextStatus,
      'passenger',
      userId,
      {
        action: 'updateRide',
        material,
        quote: guidanceForVehicle(snapshot, null),
        withdrawnOffers: material,
      },
    );
    await this.audit(userId, 'ride.update', 'Ride', rideId, ip);

    if (material) {
      const updated = await this.prisma.ride.findUnique({
        where: { id: rideId },
      });
      if (updated) void this.notifyDriversOfNewRequest(updated);
    }

    return this.getRideForActor(userId, rideId);
  }

  /** Fan-out new open request to zone-matched (or zoneless) activated drivers. */
  private async notifyDriversOfNewRequest(ride: {
    id: string;
    fromLat: number;
    fromLng: number;
    fromLabel: string;
    toLabel: string | null;
    pickupAt: Date;
  }) {
    try {
      const matched = await this.findEligibleDriverUserIds(
        ride.fromLat,
        ride.fromLng,
      );
      const userIds = await this.sameModeUserIds(ride.id, matched);
      if (!userIds.length) return;

      const toLabel = ride.toLabel ?? '';
      const payload = {
        type: 'request.created',
        rideId: ride.id,
        fromLabel: ride.fromLabel,
        toLabel,
        fromLat: ride.fromLat,
        fromLng: ride.fromLng,
        pickupAt: ride.pickupAt.toISOString(),
      };
      this.tracking?.emitToDrivers(userIds, 'marketplace.request', payload);
      void this.notifications.notifyNewRideRequest({
        userIds,
        rideId: ride.id,
        fromLabel: ride.fromLabel,
        toLabel,
        pickupAt: ride.pickupAt.toISOString(),
      });
    } catch (err) {
      // Never fail createRide because of notification fan-out.
      this.logger.warn(
        `notifyDriversOfNewRequest failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /** Test rides go to test drivers only, real rides to real drivers only. */
  private async sameModeUserIds(
    rideId: string,
    userIds: string[],
  ): Promise<string[]> {
    if (!userIds.length) return userIds;
    const ride = await this.prisma.ride.findUnique({
      where: { id: rideId },
      select: { isTest: true },
    });
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds }, isTestAccount: ride?.isTest === true },
      select: { id: true },
    });
    return users.map((u) => u.id);
  }

  /** Activated + approved drivers whose zones contain pickup (or have no geom zones). */
  private async findEligibleDriverUserIds(
    fromLat: number,
    fromLng: number,
  ): Promise<string[]> {
    const ids = new Set<string>();
    try {
      const matched = await this.prisma.$queryRawUnsafe<
        Array<{ userId: string }>
      >(
        `SELECT DISTINCT d."userId" AS "userId"
         FROM "DriverProfile" d
         INNER JOIN "OperatingZone" z ON z."driverId" = d.id
         WHERE d."isActivated" = true
           AND d."approvalStatus" = 'APPROVED'
           AND d."drivingEnabled" = true
           AND z.geom IS NOT NULL
           AND ST_Contains(
             z.geom,
             ST_SetSRID(ST_MakePoint($1, $2), 4326)
           )`,
        fromLng,
        fromLat,
      );
      for (const row of matched) {
        if (row.userId) ids.add(row.userId);
      }
    } catch {
      // PostGIS unavailable — fall through to zoneless drivers only.
    }

    // Drivers with zero geom zones see all open rides (same as listOpenRequests fallback).
    try {
      const zoneless = await this.prisma.$queryRawUnsafe<
        Array<{ userId: string }>
      >(
        `SELECT d."userId" AS "userId"
         FROM "DriverProfile" d
         WHERE d."isActivated" = true
           AND d."approvalStatus" = 'APPROVED'
           AND d."drivingEnabled" = true
           AND NOT EXISTS (
             SELECT 1 FROM "OperatingZone" z
             WHERE z."driverId" = d.id AND z.geom IS NOT NULL
           )`,
      );
      for (const row of zoneless) {
        if (row.userId) ids.add(row.userId);
      }
    } catch {
      // ignore
    }

    return [...ids];
  }

  async listPassengerRides(userId: string) {
    const passenger = await this.requirePassenger(userId);
    const rides = await this.prisma.ride.findMany({
      where: { passengerId: passenger.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        offers: {
          where: { status: { in: [OfferStatus.ACTIVE, OfferStatus.SELECTED] } },
          include: {
            vehicle: true,
            driver: {
              select: {
                id: true,
                fullName: true,
                userId: true,
                createdAt: true,
                languagesJson: true,
              },
            },
          },
        },
        selectedOffer: {
          include: {
            vehicle: true,
            driver: {
              select: {
                id: true,
                fullName: true,
                userId: true,
                createdAt: true,
                languagesJson: true,
              },
            },
          },
        },
        originalDriver: {
          select: {
            id: true,
            fullName: true,
            avatarStorageKey: true,
            user: { select: { phoneE164: true } },
          },
        },
        supportCases: {
          select: {
            id: true,
            title: true,
            type: true,
            status: true,
            createdById: true,
            createdAt: true,
            updatedAt: true,
            notes: {
              select: {
                id: true,
                body: true,
                createdAt: true,
              },
              orderBy: { createdAt: 'asc' },
            },
          },
        },
      },
    });
    return Promise.all(
      rides.map((r) =>
        this.serializeRide(r, {
          enrichOffers: true,
          showPin: true,
          actorUserId: userId,
        }),
      ),
    );
  }

  async getRideForActor(userId: string, rideId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { passengerProfile: true, driverProfile: true },
    });
    if (!user) throw new ForbiddenException();

    const ride = await this.prisma.ride.findUnique({
      where: { id: rideId },
      include: {
        offers: {
          include: {
            vehicle: true,
            driver: {
              select: {
                id: true,
                fullName: true,
                userId: true,
                createdAt: true,
                languagesJson: true,
                isActivated: true,
              },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
        selectedOffer: {
          include: {
            vehicle: true,
            driver: {
              select: {
                id: true,
                fullName: true,
                userId: true,
                createdAt: true,
                languagesJson: true,
              },
            },
          },
        },
        originalDriver: {
          select: {
            id: true,
            fullName: true,
            avatarStorageKey: true,
            user: { select: { phoneE164: true } },
          },
        },
        events: { orderBy: { createdAt: 'asc' }, take: 100 },
        payments: true,
        passenger: { select: { id: true, fullName: true, userId: true } },
        supportCases: {
          select: {
            id: true,
            title: true,
            type: true,
            status: true,
            createdById: true,
            createdAt: true,
            updatedAt: true,
            notes: {
              select: {
                id: true,
                body: true,
                createdAt: true,
              },
              orderBy: { createdAt: 'asc' },
            },
          },
        },
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const isPassenger = ride.passenger.userId === userId;
    const isAssignedDriver =
      !!user.driverProfile && ride.assignedDriverId === user.driverProfile.id;
    const isOriginalDriver =
      !!user.driverProfile && ride.originalDriverId === user.driverProfile.id;
    const hasOffer =
      !!user.driverProfile &&
      ride.offers.some((o) => o.driverId === user.driverProfile!.id);
    const isOpenRequest =
      ride.status === RideStatus.WAITING_FOR_OFFERS ||
      ride.status === RideStatus.OFFER_SELECTION;
    const isEligibleOpenDriver =
      !!user.driverProfile &&
      user.driverProfile.isActivated &&
      user.driverProfile.approvalStatus === DriverApprovalStatus.APPROVED &&
      isOpenRequest &&
      (!ride.requestExpiresAt || ride.requestExpiresAt.getTime() > Date.now());
    const isAdmin =
      user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN;

    if (
      !isPassenger &&
      !isAssignedDriver &&
      !isOriginalDriver &&
      !hasOffer &&
      !isEligibleOpenDriver &&
      !isAdmin
    ) {
      throw new ForbiddenException('Not allowed to view this ride');
    }

    const driverId = user.driverProfile?.id;
    const driverVehicleClass =
      driverId && isOpenRequest && !isPassenger && !isAdmin
        ? this.biddingClass(
            ride.offers.filter((o) => o.driverId === driverId),
            await this.defaultVehicleClass(driverId),
          )
        : null;

    return this.serializeRide(ride, {
      driverVehicleClass,
      includeEvents: true,
      enrichOffers: isPassenger || isAdmin,
      showPin: isPassenger || isAdmin,
      actorUserId: userId,
      isAdmin,
    });
  }

  async cancelRide(userId: string, rideId: string, ip?: string) {
    const passenger = await this.requirePassenger(userId);
    const ride = await this.prisma.ride.findFirst({
      where: { id: rideId, passengerId: passenger.id },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const cancellable: RideStatus[] = [
      RideStatus.WAITING_FOR_OFFERS,
      RideStatus.OFFER_SELECTION,
      RideStatus.PAYMENT_PENDING,
      RideStatus.BOOKED,
      RideStatus.DRIVER_EN_ROUTE,
      RideStatus.DRIVER_ARRIVED,
      RideStatus.TRIP_STARTED,
      RideStatus.IN_PROGRESS,
    ];
    const isOverdue = isOverdueBooking(ride);
    if (!cancellable.includes(ride.status) && !isOverdue) {
      throw new BadRequestException(`Cannot cancel from ${ride.status}`);
    }

    await this.lifecycle.requireTransition({
      rideId: ride.id,
      from: ride.status,
      to: RideStatus.PASSENGER_CANCELLED,
      actorType: 'passenger',
      actorId: userId,
      payload: {
        reason: isOverdue
          ? 'overdue_stalled_passenger_cancel'
          : 'passenger_cancel',
        cancelledBy: 'PASSENGER',
        cancelledAt: new Date().toISOString(),
      },
    });
    const activeOffers = await this.prisma.offer.findMany({
      where: {
        rideId,
        status: { in: [OfferStatus.ACTIVE, OfferStatus.SELECTED] },
      },
      include: { driver: { select: { userId: true } } },
    });
    const offeringDriverUserIds = [
      ...new Set(
        activeOffers
          .map((o) => o.driver?.userId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];

    await this.prisma.offer.updateMany({
      where: { rideId, status: OfferStatus.ACTIVE },
      data: { status: OfferStatus.WITHDRAWN },
    });

    let refundAmount = 0;
    let cancellationFee = 0;
    let providerCompAmount = 0;
    let driverCredited = false;
    let evaluationLabel = 'Cancellation Policy';

    try {
      const payment = await this.prisma.payment.findFirst({
        where: {
          rideId,
          status: {
            in: ['succeeded', 'captured', 'paid', 'SUCCEEDED', 'CAPTURED'],
          },
        },
        include: { refunds: true },
      });
      if (payment) {
        const alreadyRefunded = payment.refunds
          .filter((r) => r.status === 'succeeded' || r.status === 'pending')
          .reduce((sum, r) => sum + Number(r.amount), 0);
        const remaining = Number(payment.amount) - alreadyRefunded;

        if (isOverdue || !this.cancellationPolicy) {
          refundAmount = Math.max(0, remaining);
          evaluationLabel = isOverdue
            ? 'Overdue ride cancellation'
            : 'Standard cancellation';
        } else {
          const evalResult =
            await this.cancellationPolicy.evaluateCancellation(rideId);
          refundAmount = Math.min(
            remaining,
            Math.max(0, evalResult.passengerRefundAmount),
          );
          cancellationFee = evalResult.cancellationFee;
          providerCompAmount = evalResult.providerCompAmount;
          evaluationLabel = evalResult.passengerDisplayLabel;
        }

        if (refundAmount > 0.01) {
          const isFull = Math.abs(refundAmount - remaining) < 0.01;
          let gatewayRefundId: string | undefined;
          let gatewayStatus = 'succeeded';
          let gatewayResponse: Record<string, unknown> = {};

          if (this.payments?.refund) {
            try {
              const res = await this.payments.refund(
                payment.providerRef ?? payment.id,
                refundAmount,
              );
              gatewayRefundId = res.refundId;
              gatewayStatus =
                res.status === 'succeeded' || res.status === 'pending'
                  ? res.status
                  : 'succeeded';
              gatewayResponse = res;
            } catch (gatewayErr) {
              this.logger.error(
                `Gateway refund error on cancelRide for ride ${rideId}: ${gatewayErr}`,
              );
              gatewayStatus = 'failed';
              gatewayResponse = {
                error:
                  gatewayErr instanceof Error
                    ? gatewayErr.message
                    : String(gatewayErr),
              };
            }
          }

          await this.prisma.$transaction(async (tx) => {
            await tx.refund.create({
              data: {
                paymentId: payment.id,
                amount: refundAmount,
                currency: payment.currency,
                type: isFull ? 'FULL' : 'PARTIAL',
                reason: `Cancellation refund (${evaluationLabel})`,
                internalNote: `Automated cancellation refund for ride ${rideId}`,
                status: gatewayStatus,
                gatewayRefundId,
                gatewayResponse:
                  gatewayResponse as unknown as Prisma.InputJsonValue,
                requestedById: userId,
              },
            });
            if (gatewayStatus !== 'failed') {
              await tx.payment.update({
                where: { id: payment.id },
                data: { status: isFull ? 'refunded' : 'partially_refunded' },
              });
            }
            await tx.rideFinancial.updateMany({
              where: { rideId },
              data: {
                refundAmount: refundAmount,
                refundReason: evaluationLabel,
                refundedAt: new Date(),
                ...(providerCompAmount > 0
                  ? { driverNetEarning: providerCompAmount }
                  : {}),
              },
            });

            // Credit driver compensation if applicable
            if (providerCompAmount > 0.01 && ride.assignedDriverId) {
              await tx.driverWalletEntry.create({
                data: {
                  driverId: ride.assignedDriverId,
                  type: WalletEntryType.ADJUSTMENT,
                  direction: WalletDirection.CREDIT,
                  amount: providerCompAmount,
                  currency: payment.currency,
                  status: WalletEntryStatus.POSTED,
                  rideId: ride.id,
                  description: `Cancellation compensation (${evaluationLabel}) · Ride ${ride.id.slice(0, 8)}`,
                  metaJson: {
                    rideId: ride.id,
                    tier: evaluationLabel,
                    compensatedAt: new Date().toISOString(),
                  },
                },
              });
            }
          });
        } else if (providerCompAmount > 0.01 && ride.assignedDriverId) {
          // Zero refund to passenger, but provider compensation applies from retained fee
          await this.prisma.$transaction(async (tx) => {
            await tx.rideFinancial.updateMany({
              where: { rideId },
              data: {
                refundAmount: 0,
                refundReason: `${evaluationLabel} (No passenger refund)`,
                refundedAt: new Date(),
                driverNetEarning: providerCompAmount,
              },
            });
            await tx.driverWalletEntry.create({
              data: {
                driverId: ride.assignedDriverId!,
                type: WalletEntryType.ADJUSTMENT,
                direction: WalletDirection.CREDIT,
                amount: providerCompAmount,
                currency: payment.currency,
                status: WalletEntryStatus.POSTED,
                rideId: ride.id,
                description: `Cancellation compensation (${evaluationLabel}) · Ride ${ride.id.slice(0, 8)}`,
                metaJson: {
                  rideId: ride.id,
                  tier: evaluationLabel,
                  compensatedAt: new Date().toISOString(),
                },
              },
            });
          });
        }
        driverCredited =
          providerCompAmount > 0.01 && Boolean(ride.assignedDriverId);
      }
    } catch (err) {
      this.logger.error(
        `Error processing cancellation financial settlement: ${err}`,
      );
    }

    await this.audit(userId, 'ride.cancel', 'Ride', rideId, ip);
    const cancelBody =
      refundAmount > 0
        ? `Your ride was cancelled. An eligible refund of CAD $${refundAmount.toFixed(2)} has been processed (${evaluationLabel}).`
        : cancellationFee > 0
          ? `Your ride was cancelled. A cancellation fee of CAD $${cancellationFee.toFixed(2)} applies per cancellation terms (${evaluationLabel}).`
          : 'Your ride request was cancelled.';

    void this.notifications.notifyRideStatus({
      userIds: [userId],
      rideId,
      status: RideStatus.PASSENGER_CANCELLED,
      title: 'Ride cancelled',
      body: cancelBody,
      targetRole: ['PASSENGER', 'PASSENGER_WEB'],
    });

    if (offeringDriverUserIds.length > 0) {
      this.tracking?.emitToDrivers(
        offeringDriverUserIds,
        'ride.status.changed',
        {
          rideId,
          status: RideStatus.PASSENGER_CANCELLED,
        },
      );
      void this.notifications.notifyRideStatus({
        userIds: offeringDriverUserIds,
        rideId,
        status: RideStatus.PASSENGER_CANCELLED,
        title: 'Ride cancelled by passenger',
        body: `Passenger cancelled ride request ${ride.id.slice(0, 8)}.`,
        targetRole: ['DRIVER'],
      });
    }

    this.tracking?.broadcastToRide(rideId, 'ride.status.changed', {
      rideId,
      status: RideStatus.PASSENGER_CANCELLED,
    });

    if (driverCredited && ride.assignedDriverId) {
      const driverUser = await this.prisma.driverProfile.findUnique({
        where: { id: ride.assignedDriverId },
        select: { userId: true },
      });
      if (driverUser) {
        void this.notifications.notifyCancellationPay({
          userId: driverUser.userId,
          rideId,
          amount: providerCompAmount,
        });
      }
    }

    return this.getRideForActor(userId, rideId);
  }

  /**
   * Section 11: Attempt Replacement Driver when Provider Fails to Arrive.
   * - Retains original provider in ride.originalDriverId
   * - Records RideEvent provider_replaced snapshot
   * - Unassigns failing driver and withdraws their offer
   * - Flags failing driver account for review (unjustified cancellation / no-show)
   * - Reopens ride to WAITING_FOR_OFFERS (escrowed payment remains held)
   * - Dispatches urgent replacement broadcast
   */
  async attemptReplacement(userId: string, rideId: string, ip?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { passengerProfile: true },
    });
    const isAdmin =
      user?.role === UserRole.ADMIN || user?.role === UserRole.SUPER_ADMIN;

    const ride = await this.prisma.ride.findUnique({
      where: { id: rideId },
      include: {
        passenger: true,
        selectedOffer: { include: { driver: true } },
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const isPassenger = ride.passenger?.userId === userId;
    if (!isPassenger && !isAdmin) {
      throw new ForbiddenException(
        'Not allowed to request replacement for this ride',
      );
    }

    const failingDriverId = ride.assignedDriverId;
    if (!failingDriverId) {
      throw new BadRequestException('No assigned provider to replace');
    }

    const terminalStatuses: RideStatus[] = [
      RideStatus.COMPLETED,
      RideStatus.PASSENGER_CANCELLED,
      RideStatus.DRIVER_CANCELLED,
      RideStatus.ADMIN_CANCELLED,
      RideStatus.EXPIRED,
      RideStatus.NO_SHOW,
    ];
    if (terminalStatuses.includes(ride.status)) {
      throw new BadRequestException(
        `Cannot replace driver from status ${ride.status}`,
      );
    }

    const originalDriverId = ride.originalDriverId ?? failingDriverId;
    const failingDriver = await this.prisma.driverProfile.findUnique({
      where: { id: failingDriverId },
      include: { user: true },
    });

    const previousStatus = ride.status;

    // Retain original provider, unassign current driver, reopen to WAITING_FOR_OFFERS
    await this.prisma.$transaction(async (tx) => {
      await tx.ride.update({
        where: { id: rideId },
        data: {
          originalDriverId,
          assignedDriverId: null,
          selectedOfferId: null,
          status: RideStatus.WAITING_FOR_OFFERS,
          requestExpiresAt: new Date(Date.now() + 30 * 60 * 1000), // extend search window
        },
      });

      // Withdraw failing driver's offer so they are not reselected
      await tx.offer.updateMany({
        where: { rideId, driverId: failingDriverId },
        data: { status: OfferStatus.WITHDRAWN },
      });

      // Preserve snapshot in RideEvent
      await tx.rideEvent.create({
        data: {
          rideId,
          fromStatus: previousStatus,
          toStatus: RideStatus.WAITING_FOR_OFFERS,
          actorType: 'passenger',
          actorId: userId,
          payload: {
            action: 'provider_replaced',
            reason: 'provider_failed_to_arrive',
            failingDriverId,
            originalDriverId,
            failingDriverName: failingDriver?.fullName ?? 'Original Driver',
            reassignedAt: new Date().toISOString(),
            isUrgentReplacement: true,
          },
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: userId,
          action: 'ride.provider_replacement_attempted',
          resource: 'Ride',
          resourceId: rideId,
          ip,
          meta: {
            failingDriverId,
            originalDriverId,
          },
        },
      });
    });

    // Flag failing provider for review
    if (this.driverCancellation) {
      await this.driverCancellation.flagProviderForNoShow({
        driverId: failingDriverId,
        rideId,
        actorId: userId,
        reasonDetails:
          'Passenger requested replacement driver because provider failed to arrive.',
        ip,
      });
    }

    // Broadcast urgent replacement to nearby drivers & passenger
    this.tracking?.emitRideEvent(rideId, {
      type: 'ride.replacement_requested',
      rideId,
      status: RideStatus.WAITING_FOR_OFFERS,
      isUrgentReplacement: true,
    });
    if (ride.passenger?.userId) {
      this.tracking?.emitToPassengers(
        [ride.passenger.userId],
        'ride.status.changed',
        {
          rideId,
          status: RideStatus.WAITING_FOR_OFFERS,
          isUrgentReplacement: true,
        },
      );
    }

    return this.getRideForActor(userId, rideId);
  }

  /**
   * Section 11: Cancel Booking when Provider Fails to Arrive.
   * - 100% full refund to passenger (fare + fees + tips/taxes)
   * - $0.00 provider earnings
   * - Transitions status to PASSENGER_CANCELLED with provider_no_show reason
   * - Flags failing provider account for compliance review
   * - Retains original provider in history
   */
  async cancelProviderNoShow(userId: string, rideId: string, ip?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { passengerProfile: true },
    });
    const isAdmin =
      user?.role === UserRole.ADMIN || user?.role === UserRole.SUPER_ADMIN;

    const ride = await this.prisma.ride.findUnique({
      where: { id: rideId },
      include: {
        passenger: true,
        selectedOffer: { include: { driver: true } },
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const isPassenger = ride.passenger?.userId === userId;
    if (!isPassenger && !isAdmin) {
      throw new ForbiddenException('Not allowed to cancel this ride');
    }

    const cancellable: RideStatus[] = [
      RideStatus.WAITING_FOR_OFFERS,
      RideStatus.OFFER_SELECTION,
      RideStatus.PAYMENT_PENDING,
      RideStatus.BOOKED,
      RideStatus.DRIVER_EN_ROUTE,
      RideStatus.DRIVER_ARRIVED,
    ];
    if (!cancellable.includes(ride.status) && !isOverdueBooking(ride)) {
      throw new BadRequestException(
        `Cannot cancel ride with current status: ${ride.status}`,
      );
    }

    const failingDriverId = ride.assignedDriverId ?? ride.originalDriverId;
    const previousStatus = ride.status;

    await this.prisma.$transaction(async (tx) => {
      await tx.ride.update({
        where: { id: rideId },
        data: { status: RideStatus.PASSENGER_CANCELLED },
      });

      await tx.offer.updateMany({
        where: {
          rideId,
          status: { in: [OfferStatus.ACTIVE, OfferStatus.SELECTED] },
        },
        data: { status: OfferStatus.WITHDRAWN },
      });

      await tx.rideEvent.create({
        data: {
          rideId,
          fromStatus: previousStatus,
          toStatus: RideStatus.PASSENGER_CANCELLED,
          actorType: 'passenger',
          actorId: userId,
          payload: {
            action: 'provider_no_show_cancel',
            reason: 'provider_no_show',
            failingDriverId: failingDriverId ?? null,
            originalDriverId: ride.originalDriverId ?? failingDriverId ?? null,
            cancelledBy: 'PASSENGER',
            cancelledAt: new Date().toISOString(),
            isProviderNoShow: true,
          },
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: userId,
          action: 'ride.provider_no_show_cancel',
          resource: 'Ride',
          resourceId: rideId,
          ip,
          meta: {
            failingDriverId,
            previousStatus,
          },
        },
      });
    });

    // Process 100% full refund
    let refundAmount = 0;
    try {
      const payment = await this.prisma.payment.findFirst({
        where: {
          rideId,
          status: {
            in: ['succeeded', 'captured', 'paid', 'SUCCEEDED', 'CAPTURED'],
          },
        },
        include: { refunds: true },
      });
      if (payment) {
        const alreadyRefunded = payment.refunds
          .filter((r) => r.status === 'succeeded' || r.status === 'pending')
          .reduce((sum, r) => sum + Number(r.amount), 0);
        const remaining = Number(payment.amount) - alreadyRefunded;
        if (remaining > 0.01) {
          refundAmount = remaining;
          let gatewayRefundId: string | undefined;
          let gatewayStatus = 'succeeded';
          let gatewayResponse: Record<string, unknown> = {};

          if (this.payments) {
            try {
              const res = await this.payments.refund(
                payment.providerRef ?? payment.id,
                remaining,
              );
              gatewayRefundId = res.refundId;
              gatewayStatus =
                res.status === 'succeeded' || res.status === 'pending'
                  ? res.status
                  : 'succeeded';
              gatewayResponse = res;
            } catch (gatewayErr) {
              this.logger.error(
                `Gateway refund error on provider no show for ride ${rideId}: ${gatewayErr}`,
              );
              gatewayStatus = 'failed';
              gatewayResponse = {
                error:
                  gatewayErr instanceof Error
                    ? gatewayErr.message
                    : String(gatewayErr),
              };
            }
          }

          await this.prisma.$transaction(async (tx) => {
            await tx.refund.create({
              data: {
                paymentId: payment.id,
                amount: remaining,
                currency: payment.currency,
                type: 'FULL',
                reason:
                  '100% full refund due to provider no-show (failed to arrive)',
                internalNote: `Provider no-show refund for ride ${rideId}`,
                status: gatewayStatus,
                gatewayRefundId,
                gatewayResponse:
                  gatewayResponse as unknown as Prisma.InputJsonValue,
                requestedById: userId,
              },
            });
            await tx.payment.update({
              where: { id: payment.id },
              data: { status: 'refunded' },
            });
            await tx.rideFinancial.updateMany({
              where: { rideId },
              data: {
                refundAmount: remaining,
                refundReason: 'Provider failed to arrive (No-Show)',
                refundedAt: new Date(),
                driverNetEarning: 0,
                marketplaceFee: 0,
              },
            });
          });
        }
      }
    } catch (err) {
      this.logger.error(
        `Error processing refund on provider no show for ride ${rideId}: ${err}`,
      );
    }

    // Flag failing provider for no-show review
    if (failingDriverId && this.driverCancellation) {
      await this.driverCancellation.flagProviderForNoShow({
        driverId: failingDriverId,
        rideId,
        actorId: userId,
        reasonDetails:
          'Passenger cancelled ride because provider failed to arrive at pickup location.',
        ip,
      });
    }

    // Notifications
    if (ride.passenger?.userId) {
      const refundNotice =
        refundAmount > 0
          ? ` A 100% full refund of CAD $${refundAmount.toFixed(2)} has been processed.`
          : '';
      await this.notifications.notifyRideStatus({
        userIds: [ride.passenger.userId],
        rideId,
        status: RideStatus.PASSENGER_CANCELLED,
        title: 'Booking Cancelled (Provider No-Show)',
        body: `Your booking was cancelled because the provider did not arrive.${refundNotice}`,
        targetRole: ['PASSENGER', 'PASSENGER_WEB'],
      });
    }

    this.tracking?.emitRideEvent(rideId, {
      type: 'ride.cancelled',
      rideId,
      status: RideStatus.PASSENGER_CANCELLED,
      reason: 'provider_no_show',
    });

    return this.getRideForActor(userId, rideId);
  }

  async getCancellationQuote(userId: string, rideId: string) {
    const passenger = await this.requirePassenger(userId);
    const ride = await this.prisma.ride.findFirst({
      where: { id: rideId, passengerId: passenger.id },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    if (this.cancellationPolicy) {
      const evaluation = await this.cancellationPolicy.evaluateCancellation(
        ride.id,
      );
      return {
        rideId: ride.id,
        status: ride.status,
        matchedTier: {
          key: publicTierKey(evaluation.tier.tierKey),
          name: evaluation.tier.name,
          label: evaluation.passengerDisplayLabel,
          terms: evaluation.termsSummary,
        },
        hoursBeforePickup: evaluation.hoursBeforePickup,
        estimatedRefund: evaluation.passengerRefundAmount,
        cancellationFee: evaluation.cancellationFee,
        currency: evaluation.currency,
      };
    }

    return {
      rideId: ride.id,
      status: ride.status,
      matchedTier: {
        key: 'STANDARD',
        name: 'Standard Cancellation',
        label: 'Cancellation Policy',
        terms: 'Eligible refunds are processed per cancellation terms.',
      },
      estimatedRefund: 0,
      cancellationFee: 0,
      currency: ride.currency,
    };
  }

  async createChangeRequest(
    userId: string,
    rideId: string,
    dto: CreateChangeRequestDto,
    ip?: string,
  ) {
    const passenger = await this.requirePassenger(userId);
    const ride = await this.prisma.ride.findFirst({
      where: { id: rideId, passengerId: passenger.id },
      include: {
        selectedOffer: { include: { driver: { select: { userId: true } } } },
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const preTrip: RideStatus[] = [
      RideStatus.BOOKED,
      RideStatus.DRIVER_EN_ROUTE,
      RideStatus.DRIVER_ARRIVED,
    ];
    const ongoing: RideStatus[] = [
      RideStatus.DRIVER_EN_ROUTE,
      RideStatus.DRIVER_ARRIVED,
      RideStatus.TRIP_STARTED,
      RideStatus.IN_PROGRESS,
    ];
    const allowedByType: Record<CreateChangeRequestDto['type'], RideStatus[]> =
      {
        FLIGHT_DELAY: preTrip,
        RESCHEDULE: preTrip,
        CURRENT_RIDE_HELP: ongoing,
        BILLING_HELP: [RideStatus.COMPLETED],
        REFUND_REQUEST: [RideStatus.COMPLETED],
        LOST_ITEM: [RideStatus.COMPLETED],
      };
    const allowed = allowedByType[dto.type];
    if (!allowed.includes(ride.status)) {
      throw new BadRequestException(
        `Change request ${dto.type} not allowed from ${ride.status}`,
      );
    }

    const titles: Record<CreateChangeRequestDto['type'], string> = {
      FLIGHT_DELAY: 'Flight delay reported',
      RESCHEDULE: 'Reschedule request',
      BILLING_HELP: 'Billing help request',
      REFUND_REQUEST: 'Refund request',
      CURRENT_RIDE_HELP: 'Help with current ride',
      LOST_ITEM: 'Lost item inquiry',
    };
    const caseType =
      dto.type === 'BILLING_HELP' || dto.type === 'REFUND_REQUEST'
        ? SupportCaseType.BILLING
        : SupportCaseType.GENERAL;

    const noteLines = [
      `Type: ${dto.type}`,
      dto.flightNumber ? `Flight: ${dto.flightNumber}` : null,
      dto.proposedPickupAt ? `Proposed pickup: ${dto.proposedPickupAt}` : null,
      dto.contactPhone ? `Passenger contact phone: ${dto.contactPhone}` : null,
      dto.note ? `Note: ${dto.note}` : null,
    ].filter(Boolean) as string[];

    const row = await this.prisma.supportCase.create({
      data: {
        title: titles[dto.type],
        type: caseType,
        createdById: userId,
        passengerProfileId: passenger.id,
        driverProfileId: ride.assignedDriverId ?? undefined,
        rideId,
        slaDueAt: new Date(Date.now() + 24 * 3600_000),
        notes: {
          create: {
            authorId: userId,
            body: noteLines.join('\n'),
            internal: false,
          },
        },
      },
    });

    await this.prisma.rideEvent.create({
      data: {
        rideId,
        fromStatus: ride.status,
        toStatus: ride.status,
        actorType: 'passenger',
        actorId: userId,
        payload: { action: 'change_request', type: dto.type, caseId: row.id },
      },
    });

    await this.audit(userId, 'ride.change_request', 'SupportCase', row.id, ip);

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (user?.email) {
      void this.emailEvents?.sendSupportReceived(
        userId,
        user.email,
        shortIdFrom(row.id),
        passenger.fullName,
      );
    }

    // Notify Admins
    const code = shortIdFrom(ride.id);
    void this.notifications.notifyAdmins({
      title: `Ride Help Request: ${titles[dto.type]}`,
      body: `Ride #${code}: Passenger requested help (${titles[dto.type]}). Tap to view and chat with customer.`,
      templateKey: 'admin.ride_help',
      eventId: `admin.help.${row.id}`,
      data: {
        type: 'ride_help_request',
        caseId: row.id,
        rideId,
        helpType: dto.type,
        deepLink: `/admin/rides/${rideId}`,
      },
    });

    const driverUserId = ride.selectedOffer?.driver.userId;
    const notifyDriver =
      driverUserId &&
      (dto.type === 'FLIGHT_DELAY' ||
        dto.type === 'RESCHEDULE' ||
        dto.type === 'LOST_ITEM');
    if (notifyDriver) {
      const isLostItem = dto.type === 'LOST_ITEM';
      const body = isLostItem
        ? `Passenger reported leaving an item in your vehicle on completed ride #${shortIdFrom(ride.id)}. Please check your vehicle.`
        : (dto.note?.slice(0, 120) ?? titles[dto.type]);
      void this.notifications.notifyRideStatus({
        userIds: [driverUserId],
        rideId,
        status: isLostItem ? 'LOST_ITEM' : 'CHANGE_REQUEST',
        title: titles[dto.type],
        body,
        targetRole: 'DRIVER',
        data: {
          type: dto.type,
          changeRequestId: row.id,
          requestType: dto.type,
          deepLink: `/driver/trip/${rideId}`,
        },
      });
    }

    return { id: row.id, status: 'OPEN' as const };
  }

  async reportRide(
    userId: string,
    rideId: string,
    dto: ReportRideDto,
    ip?: string,
  ) {
    const ride = await this.prisma.ride.findUnique({
      where: { id: rideId },
      include: {
        passenger: true,
        selectedOffer: { include: { driver: true } },
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const userDriverProfile = await this.prisma.driverProfile.findUnique({
      where: { userId },
      select: { id: true },
    });

    let driverUserId = ride.selectedOffer?.driver?.userId;
    if (!driverUserId && ride.assignedDriverId) {
      const dp = await this.prisma.driverProfile.findUnique({
        where: { id: ride.assignedDriverId },
        select: { userId: true },
      });
      driverUserId = dp?.userId;
    }

    const isPassenger = ride.passenger?.userId === userId;
    const isDriver =
      (driverUserId != null && driverUserId === userId) ||
      ride.selectedOffer?.driver?.userId === userId ||
      (!!userDriverProfile && ride.assignedDriverId === userDriverProfile.id);

    if (!isPassenger && !isDriver) {
      throw new ForbiddenException('Only ride participants can report a ride');
    }

    const actorRole = isPassenger ? 'PASSENGER' : 'DRIVER';
    const primaryReason = dto.reasons[0] || 'Unspecified issue';

    const isSafety = dto.reasons.some((r) =>
      /safety|reckless|speeding|threat|unsafe|assault|harass|intoxicated|aggressive|weapon|injury/i.test(
        r,
      ),
    );
    const caseType = isSafety
      ? SupportCaseType.SAFETY
      : SupportCaseType.DISPUTE;

    const noteLines = [
      `Reporter: ${actorRole}`,
      `Selected reasons: ${dto.reasons.join(', ')}`,
      dto.details ? `Additional details: ${dto.details}` : null,
    ].filter(Boolean) as string[];

    const row = await this.prisma.supportCase.create({
      data: {
        title: `Ride report (${actorRole}): ${primaryReason}`,
        type: caseType,
        createdById: userId,
        passengerProfileId: ride.passengerId,
        driverProfileId: ride.assignedDriverId ?? undefined,
        rideId,
        slaDueAt: new Date(Date.now() + 24 * 3600_000),
        notes: {
          create: {
            authorId: userId,
            body: noteLines.join('\n'),
            internal: false,
          },
        },
      },
    });

    // Notify Admins
    const reportCode = shortIdFrom(rideId);
    void this.notifications.notifyAdmins({
      title: `Ride Report: ${primaryReason}`,
      body: `Ride #${reportCode} reported by ${actorRole}. Priority: ${isSafety ? 'HIGH (Safety)' : 'Normal (Dispute)'}. Tap to review and chat.`,
      templateKey: 'admin.ride_report',
      eventId: `admin.report.${row.id}`,
      data: {
        type: 'ride_report',
        caseId: row.id,
        rideId,
        actorRole,
        isSafety: String(isSafety),
        deepLink: `/admin/rides/${rideId}`,
      },
    });

    const reportUser = await this.prisma.user?.findUnique({
      where: { id: userId },
    });
    if (reportUser?.email) {
      const pName = isPassenger
        ? ride.passenger.fullName
        : (userDriverProfile as any)?.fullName || 'User';
      void this.emailEvents?.sendSupportReceived(
        userId,
        reportUser.email,
        shortIdFrom(row.id),
        pName,
      );
    }

    if (isSafety) {
      const reporterName = isPassenger
        ? ride.passenger.fullName
        : (userDriverProfile as any)?.fullName || 'User';
      void this.emailEvents?.sendAdminCriticalIssueAlert(
        rideId,
        reportCode,
        reporterName,
        actorRole,
        primaryReason,
      );
    }

    await this.prisma.rideEvent.create({
      data: {
        rideId,
        fromStatus: ride.status,
        toStatus: ride.status,
        actorType: isPassenger ? 'passenger' : 'driver',
        actorId: userId,
        payload: {
          action: 'ride_reported',
          role: actorRole,
          reasons: dto.reasons,
          details: dto.details,
          caseId: row.id,
        },
      },
    });

    await this.audit(userId, 'ride.reported', 'SupportCase', row.id, ip);

    return {
      ok: true,
      caseId: row.id,
      title: row.title,
      type: row.type,
      status: row.status,
    };
  }

  async selectOffer(
    userId: string,
    rideId: string,
    offerId: string,
    ip?: string,
  ) {
    const passenger = await this.requirePassenger(userId);
    const ride = await this.prisma.ride.findFirst({
      where: { id: rideId, passengerId: passenger.id },
      include: { offers: true },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    // Idempotent: same offer already selected and awaiting payment.
    if (
      ride.status === RideStatus.PAYMENT_PENDING &&
      ride.selectedOfferId === offerId
    ) {
      return this.getRideForActor(userId, rideId);
    }

    if (
      ride.status !== RideStatus.OFFER_SELECTION &&
      ride.status !== RideStatus.WAITING_FOR_OFFERS
    ) {
      throw new BadRequestException(`Cannot select offer from ${ride.status}`);
    }

    const offer = ride.offers.find((o) => o.id === offerId);
    if (!offer || offer.status !== OfferStatus.ACTIVE) {
      throw new BadRequestException('Offer not available');
    }
    if (offer.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException('Offer expired');
    }

    // Reserve for payment only — do NOT close competing offers until payment
    // succeeds (markBooked). Optimistic locks prevent double-booking races.
    await this.prisma.$transaction(async (tx) => {
      const offerLock = await tx.offer.updateMany({
        where: {
          id: offerId,
          rideId,
          status: OfferStatus.ACTIVE,
          expiresAt: { gt: new Date() },
        },
        data: { status: OfferStatus.SELECTED, acceptedAt: new Date() },
      });
      if (offerLock.count !== 1) {
        throw new BadRequestException('Offer not available');
      }

      const startPin = String(Math.floor(1000 + Math.random() * 9000));
      const snapObj = (offer.priceSnapshot as Record<string, unknown>) ?? {};
      const priceSnapshotWithPin = {
        ...snapObj,
        startPin,
      };

      const rideLock = await tx.ride.updateMany({
        where: {
          id: rideId,
          passengerId: passenger.id,
          status: {
            in: [RideStatus.WAITING_FOR_OFFERS, RideStatus.OFFER_SELECTION],
          },
        },
        data: {
          selectedOfferId: offerId,
          assignedDriverId: offer.driverId,
          priceSnapshot: priceSnapshotWithPin,
          startPin,
          status: RideStatus.PAYMENT_PENDING,
          paymentExpiresAt: new Date(Date.now() + this.payTtlMs),
        },
      });
      if (rideLock.count !== 1) {
        throw new BadRequestException(
          'Ride is no longer available for booking',
        );
      }

      await tx.rideEvent.create({
        data: {
          rideId,
          fromStatus: ride.status,
          toStatus: RideStatus.PAYMENT_PENDING,
          actorType: 'passenger',
          actorId: userId,
          payload: { offerId, action: 'offer_reserved_for_payment' },
        },
      });
      await tx.offerHistory.create({
        data: {
          offerId,
          rideId,
          driverId: offer.driverId,
          action: 'RESERVED_FOR_PAYMENT',
          afterJson: { offerId, bidAmount: Number(offer.bidAmount) },
          actorId: userId,
        },
      });
    });

    await this.audit(userId, 'ride.select_offer', 'Offer', offerId, ip);

    const winnerUser = await this.prisma.driverProfile.findUnique({
      where: { id: offer.driverId },
      select: { userId: true },
    });
    if (winnerUser) {
      void this.notifications.notifyRideStatus({
        userIds: [winnerUser.userId],
        rideId,
        status: 'OFFER_RESERVED',
        title: 'Offer reserved',
        body: 'A passenger started booking your offer. Payment is pending.',
        targetRole: 'DRIVER',
        data: { rideId, offerId, type: 'OFFER_RESERVED' },
      });
    }
    this.tracking?.emitRideEvent(rideId, {
      type: 'offer.reserved',
      offerId,
      rideId,
      status: RideStatus.PAYMENT_PENDING,
    });
    if (passenger.userId) {
      this.tracking?.emitToPassengers(
        [passenger.userId],
        'ride.status.changed',
        {
          rideId,
          status: RideStatus.PAYMENT_PENDING,
          offerId,
        },
      );
    }

    // If the ride already has a valid captured payment (e.g. replacement driver after provider no-show),
    // immediately transition to BOOKED using the escrowed payment so passenger doesn't pay twice.
    const existingPayment = await this.prisma.payment.findFirst({
      where: {
        rideId,
        status: {
          in: ['succeeded', 'captured', 'paid', 'SUCCEEDED', 'CAPTURED'],
        },
      },
      include: { refunds: true },
    });
    if (existingPayment) {
      const alreadyRefunded = (existingPayment.refunds ?? [])
        .filter((r) => r.status === 'succeeded' || r.status === 'pending')
        .reduce((sum, r) => sum + Number(r.amount), 0);
      const remainingPaid = Number(existingPayment.amount) - alreadyRefunded;
      if (remainingPaid > 0.01) {
        await this.markBooked(rideId, existingPayment.id, userId);
      }
    }

    return this.getRideForActor(userId, rideId);
  }

  // ---------- Driver matching / offers ----------

  async listOpenRequests(userId: string) {
    const driver = await this.requireActivatedDriver(userId, {
      requirePayouts: false,
    });
    const openStatuses: RideStatus[] = [
      RideStatus.WAITING_FOR_OFFERS,
      RideStatus.OFFER_SELECTION,
    ];

    // Prefer PostGIS containment; fall back to all open rides if geom missing.
    let matchedIds: string[] = [];
    try {
      const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT r.id
         FROM "Ride" r
         WHERE r.status IN ('WAITING_FOR_OFFERS', 'OFFER_SELECTION')
           AND r."requestExpiresAt" > NOW()
           AND EXISTS (
             SELECT 1 FROM "OperatingZone" z
             WHERE z."driverId" = $1
               AND z.geom IS NOT NULL
               AND ST_Contains(
                 z.geom,
                 ST_SetSRID(ST_MakePoint(r."fromLng", r."fromLat"), 4326)
               )
           )
         ORDER BY r."createdAt" DESC
         LIMIT 50`,
        driver.id,
      );
      matchedIds = rows.map((r) => r.id);
    } catch {
      matchedIds = [];
    }

    const dismissals = await this.prisma.requestDismissal.findMany({
      where: { driverId: driver.id },
      select: { rideId: true },
    });
    const dismissed = new Set(dismissals.map((d) => d.rideId));

    const account = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isTestAccount: true },
    });
    const isTest = account?.isTestAccount === true;
    const rides = await this.prisma.ride.findMany({
      where:
        matchedIds.length > 0
          ? {
              id: { in: matchedIds.filter((id) => !dismissed.has(id)) },
              status: { in: openStatuses },
              isTest,
              requestExpiresAt: { gt: new Date() },
            }
          : {
              status: { in: openStatuses },
              isTest,
              requestExpiresAt: { gt: new Date() },
              id: { notIn: [...dismissed] },
            },
      include: {
        offers: {
          where: { driverId: driver.id },
          include: { vehicle: true },
          orderBy: { createdAt: 'desc' },
        },
        passenger: { select: { fullName: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    // Phase 3: exclude rides whose pickup date is a driver day-off
    const dayOffs = await this.prisma.driverDayOff.findMany({
      where: { driverId: driver.id },
      select: { date: true },
    });
    const offSet = new Set(
      dayOffs.map((d) => d.date.toISOString().slice(0, 10)),
    );
    const filtered = rides.filter((r) => {
      if (dismissed.has(r.id)) return false;
      const day = r.pickupAt.toISOString().slice(0, 10);
      return !offSet.has(day);
    });

    // If PostGIS matched none but driver has zones, don't dump all rides —
    // only fall back when driver has zero zones with geom.
    if (matchedIds.length === 0) {
      const zoneCount = await this.prisma.operatingZone.count({
        where: { driverId: driver.id },
      });
      if (zoneCount > 0) {
        const withGeom = await this.prisma.$queryRawUnsafe<
          Array<{ c: bigint }>
        >(
          `SELECT COUNT(*)::bigint AS c FROM "OperatingZone" WHERE "driverId" = $1 AND geom IS NOT NULL`,
          driver.id,
        );
        if (Number(withGeom[0]?.c ?? 0) > 0) {
          return [];
        }
      }
    }

    const defaultClass = await this.defaultVehicleClass(driver.id);
    return Promise.all(
      filtered.map(async (r) => {
        const serialized = await this.serializeRide(r, {
          driverVehicleClass: this.biddingClass(r.offers, defaultClass),
        });
        // Always serialize offers — raw Prisma Decimals become JSON strings and
        // break Flutter `as num` casts, wiping the entire open-requests list.
        const myOffers = (r.offers ?? []).map((o) =>
          this.serializeOffer(o as unknown as Record<string, unknown>),
        );
        return { ...serialized, myOffers, offers: myOffers };
      }),
    );
  }

  /** Booked / in-progress / completed trips assigned to this driver. */
  async listDriverRides(userId: string) {
    const driver = await this.requireActivatedDriver(userId, {
      requirePayouts: false,
    });
    const statuses: RideStatus[] = [
      RideStatus.BOOKED,
      RideStatus.DRIVER_EN_ROUTE,
      RideStatus.DRIVER_ARRIVED,
      RideStatus.TRIP_STARTED,
      RideStatus.IN_PROGRESS,
      RideStatus.COMPLETED,
      RideStatus.NO_SHOW,
      RideStatus.PASSENGER_CANCELLED,
      RideStatus.DRIVER_CANCELLED,
      RideStatus.ADMIN_CANCELLED,
    ];
    const rides = await this.prisma.ride.findMany({
      where: {
        assignedDriverId: driver.id,
        status: { in: statuses },
      },
      include: {
        offers: {
          where: { driverId: driver.id },
          include: { vehicle: true },
          orderBy: { createdAt: 'desc' },
        },
        selectedOffer: {
          include: { vehicle: true },
        },
        passenger: { select: { fullName: true } },
        supportCases: {
          select: {
            id: true,
            title: true,
            type: true,
            status: true,
            createdById: true,
            createdAt: true,
            updatedAt: true,
            notes: {
              select: {
                id: true,
                body: true,
                createdAt: true,
              },
              orderBy: { createdAt: 'asc' },
            },
          },
        },
      },
      orderBy: [{ pickupAt: 'desc' }, { createdAt: 'desc' }],
      take: 100,
    });

    return Promise.all(
      rides.map(async (r) => {
        const serialized = await this.serializeRide(r, { actorUserId: userId });
        const myOffers = (r.offers ?? []).map((o) =>
          this.serializeOffer(o as unknown as Record<string, unknown>),
        );
        const isCompleted = r.status === RideStatus.COMPLETED;
        return {
          ...serialized,
          myOffers,
          offers: myOffers,
          passengerName: isCompleted ? null : (r.passenger?.fullName ?? null),
        };
      }),
    );
  }

  async getDriverRequest(userId: string, rideId: string) {
    const driver = await this.requireActivatedDriver(userId, {
      requirePayouts: false,
    });
    const dismissed = await this.prisma.requestDismissal.findUnique({
      where: {
        rideId_driverId: { rideId, driverId: driver.id },
      },
    });
    if (dismissed) {
      throw new NotFoundException('Request not available');
    }
    await this.assertSameMode(userId, rideId);
    const ride = await this.getRideForActor(userId, rideId);
    const vehicles = await this.prisma.vehicle.findMany({
      where: { driverId: driver.id, isActive: true },
      orderBy: { createdAt: 'desc' },
    });
    for (const v of vehicles) {
      const nextApproval =
        v.approvalStatus === 'PENDING'
          ? 'APPROVED'
          : (v.approvalStatus ?? 'APPROVED');
      const nextInspection =
        v.inspectionStatus === 'PENDING'
          ? 'APPROVED'
          : (v.inspectionStatus ?? 'APPROVED');
      if (
        nextApproval !== v.approvalStatus ||
        nextInspection !== v.inspectionStatus
      ) {
        v.approvalStatus = nextApproval;
        v.inspectionStatus = nextInspection;
        try {
          await this.prisma.vehicle.update?.({
            where: { id: v.id },
            data: {
              approvalStatus: nextApproval,
              inspectionStatus: nextInspection,
            },
          });
        } catch {
          // non-fatal
        }
      }
    }
    const isCompleted = (ride.status as RideStatus) === RideStatus.COMPLETED;
    const passengerObj = (ride as Record<string, unknown>).passenger as
      Record<string, unknown> | null | undefined;
    const stripePayoutsVerified =
      Boolean(driver.stripeAccountId) &&
      Boolean(driver.stripePayoutsEnabled) &&
      driver.stripeAccountStatus === 'ACTIVE';

    let enRouteEligibility: Record<string, unknown> | null = null;
    const r = ride as Record<string, any>;
    if (
      r.assignedDriverId === driver.id &&
      (r.status as RideStatus) === RideStatus.BOOKED
    ) {
      let driverCoords: { lat: number; lng: number } | null = null;
      if (this.locationStore) {
        const cached = await this.locationStore.getRideDriver(String(r.id));
        if (cached && cached.lat != null && cached.lng != null) {
          driverCoords = { lat: cached.lat, lng: cached.lng };
        }
      }
      const elig = await computeEnRouteEligibility(
        {
          pickupAt: r.pickupAt,
          createdAt: r.createdAt,
          fromLat: Number(r.fromLat),
          fromLng: Number(r.fromLng),
        },
        {
          driverCoords,
          maps: this.maps,
        },
      );
      enRouteEligibility = {
        canGoEnRoute: elig.canGoEnRoute,
        isActivated: elig.isActivated,
        isScheduled: elig.isScheduled,
        scheduledPickupAt: elig.scheduledPickupAt.toISOString(),
        activationOpensAt: elig.activationOpensAt.toISOString(),
        allowedEnRouteAt: elig.allowedEnRouteAt.toISOString(),
        driveEtaMinutes: elig.driveEtaMinutes,
        bufferMinutes: elig.bufferMinutes,
        leadTimeMinutes: elig.leadTimeMinutes,
        remainingMinutesUntilUnlock: elig.remainingMinutesUntilUnlock,
        remainingMinutesUntilActivation: elig.remainingMinutesUntilActivation,
        reason: elig.reason,
      };
    }

    return {
      ...ride,
      passengerName: isCompleted
        ? null
        : ((passengerObj?.fullName as string | undefined) ?? null),
      eligibleVehicles: vehicles.map((v) => this.serializeVehicle(v)),
      offerValidityOptions: this.offerValidityLabels(),
      stripePayoutsVerified,
      payoutVerificationRequired: !stripePayoutsVerified,
      enRouteEligibility,
    };
  }

  async skipRequest(userId: string, rideId: string, ip?: string) {
    const driver = await this.requireActivatedDriver(userId, {
      requirePayouts: false,
    });
    const ride = await this.prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride) throw new NotFoundException('Ride not found');
    if (
      ride.status !== RideStatus.WAITING_FOR_OFFERS &&
      ride.status !== RideStatus.OFFER_SELECTION
    ) {
      throw new BadRequestException('Request is no longer open');
    }

    await this.prisma.requestDismissal.upsert({
      where: {
        rideId_driverId: { rideId, driverId: driver.id },
      },
      create: { rideId, driverId: driver.id },
      update: {},
    });
    await this.audit(userId, 'driver.request_skipped', 'Ride', rideId, ip);

    const next = await this.listOpenRequests(userId);
    return {
      ok: true,
      skippedRideId: rideId,
      nextRequestId: next[0]?.id ?? null,
      remaining: next.length,
    };
  }

  async createOffer(
    userId: string,
    rideId: string,
    dto: CreateOfferDto,
    ip?: string,
  ) {
    const driver = await this.requireActivatedDriver(userId, {
      requirePayouts: true,
    });

    if (dto.idempotencyKey) {
      const prior = await this.prisma.offer.findUnique({
        where: { idempotencyKey: dto.idempotencyKey },
      });
      if (prior) return this.serializeOffer(prior);
    }

    const ride = await this.prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride) throw new NotFoundException('Ride not found');
    await this.assertSameMode(userId, rideId);

    const dismissed = await this.prisma.requestDismissal.findUnique({
      where: {
        rideId_driverId: { rideId, driverId: driver.id },
      },
    });
    if (dismissed) {
      throw new BadRequestException('You skipped this request');
    }

    if (
      ride.status !== RideStatus.WAITING_FOR_OFFERS &&
      ride.status !== RideStatus.OFFER_SELECTION
    ) {
      throw new BadRequestException(`Cannot offer on ride in ${ride.status}`);
    }
    if (ride.requestExpiresAt && ride.requestExpiresAt.getTime() < Date.now()) {
      throw new BadRequestException('Ride request expired');
    }

    const existing = await this.prisma.offer.findFirst({
      where: {
        rideId,
        driverId: driver.id,
        status: { in: [OfferStatus.ACTIVE, OfferStatus.SELECTED] },
      },
    });
    if (existing) {
      throw new BadRequestException(
        'You already have an active offer on this ride — edit or withdraw it',
      );
    }

    const priced = this.resolveOfferPrices(ride, dto);
    const vehicle = await this.requireEligibleVehicle(
      driver.id,
      dto.vehicleId,
      ride,
    );
    const selectedOptions = this.normalizeSelectedOptions(
      [...(dto.selectedOptions ?? []), ...this.requiredOptionList(ride)],
      vehicle?.amenitiesJson,
    );
    this.assertRequiredOptions(ride, selectedOptions);

    const guidance = guidanceForVehicle(
      (ride.priceSnapshot ?? {}) as PriceSnapshot,
      vehicle?.vehicleClass,
    );
    if (!guidance.guidanceAmount) {
      throw new BadRequestException('Ride missing pricing guidance');
    }
    const enquiryDiscount = computeEnquiryDiscountState(
      {
        status: ride.status,
        pickupAt: ride.pickupAt,
        requestExpiresAt: ride.requestExpiresAt,
      },
      new Date(),
      this.lifecycle?.getConfig ? this.lifecycle.getConfig() : undefined,
    );
    const snapshot = this.pricing.freezeBid(guidance, priced.bidAmount, {
      outboundPrice: priced.outboundPrice,
      returnPrice: priced.returnPrice,
      enquiryDiscountPct: enquiryDiscount.discountPct,
    });

    const validForSeconds = this.resolveValiditySeconds(
      dto.validForSeconds,
      ride.requestExpiresAt,
    );
    const expiresAt = new Date(Date.now() + validForSeconds * 1000);

    const offer = await this.prisma.$transaction(async (tx) => {
      const created = await tx.offer.create({
        data: {
          rideId,
          driverId: driver.id,
          vehicleId: vehicle?.id,
          outboundPrice: priced.outboundPrice,
          returnPrice: priced.returnPrice,
          bidAmount: snapshot.bidAmount!,
          currency: dto.currency ?? ride.currency,
          priceSnapshot: asJson(snapshot),
          selectedOptions: selectedOptions,
          validForSeconds,
          status: OfferStatus.ACTIVE,
          expiresAt,
          idempotencyKey: dto.idempotencyKey ?? undefined,
        },
      });
      await tx.offerHistory.create({
        data: {
          offerId: created.id,
          rideId,
          driverId: driver.id,
          action: 'CREATED',
          afterJson: this.offerAuditPayload(created),
          actorId: userId,
        },
      });
      if (ride.status === RideStatus.WAITING_FOR_OFFERS) {
        await tx.ride.update({
          where: { id: ride.id },
          data: { status: RideStatus.OFFER_SELECTION },
        });
        await tx.rideEvent.create({
          data: {
            rideId: ride.id,
            fromStatus: ride.status,
            toStatus: RideStatus.OFFER_SELECTION,
            actorType: 'system',
            payload: { offerId: created.id, action: 'first_offer' },
          },
        });
      }
      return created;
    });

    await this.audit(userId, 'offer.create', 'Offer', offer.id, ip);

    const passenger = await this.prisma.passengerProfile.findUnique({
      where: { id: ride.passengerId },
      select: { userId: true },
    });
    if (passenger) {
      void this.notifyPassengerNewOffer({
        passengerUserId: passenger.userId,
        rideId,
        offerId: offer.id,
        driverId: driver.id,
        vehicleId: vehicle?.id ?? offer.vehicleId,
        currency: offer.currency,
        amount: Number(offer.bidAmount),
        vehicleName: vehicle?.name,
      });
      this.tracking?.emitToPassengers([passenger.userId], 'marketplace.offer', {
        type: 'offer.created',
        offerId: offer.id,
        rideId,
      });
    }
    this.tracking?.emitRideEvent(rideId, {
      type: 'offer.created',
      offerId: offer.id,
      rideId,
    });

    return this.serializeOffer(offer);
  }

  async updateOffer(
    userId: string,
    rideId: string,
    offerId: string,
    dto: UpdateOfferDto,
    ip?: string,
  ) {
    const driver = await this.requireActivatedDriver(userId, {
      requirePayouts: true,
    });

    if (dto.idempotencyKey) {
      const prior = await this.prisma.offer.findUnique({
        where: { idempotencyKey: dto.idempotencyKey },
      });
      if (prior) return this.serializeOffer(prior);
    }

    const existing = await this.prisma.offer.findFirst({
      where: { id: offerId, rideId, driverId: driver.id },
    });
    if (!existing) throw new NotFoundException('Offer not found');
    if (existing.status !== OfferStatus.ACTIVE) {
      throw new BadRequestException('Only active offers can be edited');
    }
    if (existing.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException('Offer expired');
    }

    const ride = await this.prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride) throw new NotFoundException('Ride not found');
    if (
      ride.status !== RideStatus.WAITING_FOR_OFFERS &&
      ride.status !== RideStatus.OFFER_SELECTION
    ) {
      throw new BadRequestException('Request is no longer open for offers');
    }

    const priced = this.resolveOfferPrices(ride, {
      outboundPrice: dto.outboundPrice ?? Number(existing.outboundPrice),
      returnPrice:
        dto.returnPrice !== undefined
          ? dto.returnPrice
          : existing.returnPrice != null
            ? Number(existing.returnPrice)
            : undefined,
      bidAmount: dto.bidAmount,
    });
    const vehicle = await this.requireEligibleVehicle(
      driver.id,
      dto.vehicleId ?? existing.vehicleId ?? undefined,
      ride,
    );
    const selectedOptions = this.normalizeSelectedOptions(
      dto.selectedOptions ??
        (Array.isArray(existing.selectedOptions)
          ? (existing.selectedOptions as string[])
          : []),
      vehicle?.amenitiesJson,
    );
    this.assertRequiredOptions(ride, selectedOptions);

    const guidance = guidanceForVehicle(
      (ride.priceSnapshot ?? {}) as PriceSnapshot,
      vehicle?.vehicleClass,
    );
    const enquiryDiscount = computeEnquiryDiscountState(
      {
        status: ride.status,
        pickupAt: ride.pickupAt,
        requestExpiresAt: ride.requestExpiresAt,
      },
      new Date(),
      this.lifecycle?.getConfig ? this.lifecycle.getConfig() : undefined,
    );
    const snapshot = this.pricing.freezeBid(guidance, priced.bidAmount, {
      outboundPrice: priced.outboundPrice,
      returnPrice: priced.returnPrice,
      enquiryDiscountPct: enquiryDiscount.discountPct,
    });
    const validForSeconds = this.resolveValiditySeconds(
      dto.validForSeconds ?? existing.validForSeconds,
      ride.requestExpiresAt,
    );
    const expiresAt = new Date(Date.now() + validForSeconds * 1000);

    const replacement = await this.prisma.$transaction(async (tx) => {
      await tx.offer.update({
        where: { id: existing.id },
        data: {
          status: OfferStatus.SUPERSEDED,
          withdrawnAt: new Date(),
        },
      });
      const created = await tx.offer.create({
        data: {
          rideId,
          driverId: driver.id,
          vehicleId: vehicle?.id,
          outboundPrice: priced.outboundPrice,
          returnPrice: priced.returnPrice,
          bidAmount: snapshot.bidAmount!,
          currency: existing.currency,
          priceSnapshot: asJson(snapshot),
          selectedOptions: selectedOptions,
          validForSeconds,
          status: OfferStatus.ACTIVE,
          expiresAt,
          version: existing.version + 1,
          supersedesOfferId: existing.id,
          idempotencyKey: dto.idempotencyKey ?? undefined,
        },
      });
      await tx.offerHistory.create({
        data: {
          offerId: created.id,
          rideId,
          driverId: driver.id,
          action: 'UPDATED',
          beforeJson: this.offerAuditPayload(existing),
          afterJson: this.offerAuditPayload(created),
          actorId: userId,
        },
      });
      return created;
    });

    await this.audit(userId, 'offer.update', 'Offer', replacement.id, ip);
    const passenger = await this.prisma.passengerProfile.findUnique({
      where: { id: ride.passengerId },
      select: { userId: true },
    });
    if (passenger) {
      this.tracking?.emitToPassengers([passenger.userId], 'marketplace.offer', {
        type: 'offer.updated',
        offerId: replacement.id,
        rideId,
        supersededOfferId: existing.id,
      });
      let updateImageUrl: string | null = null;
      try {
        const enriched = await this.presentation.enrichOffer({
          id: replacement.id,
          rideId,
          driverId: driver.id,
          vehicleId: vehicle?.id,
          bidAmount: priced.bidAmount,
          currency: existing.currency,
        });
        updateImageUrl = enriched.presentation.imageUrl;
      } catch {
        /* presentation enrichment is best-effort */
      }
      void this.notifications.notifyOfferUpdated({
        userId: passenger.userId,
        rideId,
        offerId: replacement.id,
        supersededOfferId: existing.id,
        title: 'Offer updated',
        body: 'A driver enhanced or updated their offer. Review the new details.',
        imageUrl: updateImageUrl,
      });
    }
    this.tracking?.emitRideEvent(rideId, {
      type: 'offer.updated',
      offerId: replacement.id,
      rideId,
      supersededOfferId: existing.id,
    });
    return this.serializeOffer(replacement);
  }

  async withdrawOffer(userId: string, offerId: string, ip?: string) {
    const driver = await this.requireActivatedDriver(userId, {
      requirePayouts: false,
    });
    const offer = await this.prisma.offer.findFirst({
      where: { id: offerId, driverId: driver.id },
    });
    if (!offer) throw new NotFoundException('Offer not found');
    if (offer.status !== OfferStatus.ACTIVE) {
      throw new BadRequestException('Only active offers can be withdrawn');
    }

    const updated = await this.prisma.offer.update({
      where: { id: offerId },
      data: {
        status: OfferStatus.WITHDRAWN,
        withdrawnAt: new Date(),
      },
    });
    await this.prisma.offerHistory.create({
      data: {
        offerId,
        rideId: offer.rideId,
        driverId: driver.id,
        action: 'WITHDRAWN',
        beforeJson: this.offerAuditPayload(offer),
        afterJson: this.offerAuditPayload(updated),
        actorId: userId,
      },
    });
    await this.audit(userId, 'offer.withdraw', 'Offer', offerId, ip);

    const ride = await this.prisma.ride.findUnique({
      where: { id: offer.rideId },
      include: { passenger: { select: { userId: true } } },
    });
    if (ride?.passenger?.userId) {
      void this.notifications.notifyRideStatus({
        userIds: [ride.passenger.userId],
        rideId: offer.rideId,
        status: 'OFFER_WITHDRAWN',
        title: 'Offer withdrawn',
        body: 'A driver withdrew their offer.',
        targetRole: ['PASSENGER', 'PASSENGER_WEB'],
        data: {
          type: 'OFFER_WITHDRAWN',
          offerId,
          deepLink: `/offers/${offer.rideId}`,
        },
      });
      this.tracking?.emitToPassengers(
        [ride.passenger.userId],
        'marketplace.offer',
        {
          type: 'offer.withdrawn',
          offerId,
          rideId: offer.rideId,
        },
      );
    }
    this.tracking?.emitRideEvent(offer.rideId, {
      type: 'offer.withdrawn',
      offerId,
      rideId: offer.rideId,
    });
    return this.serializeOffer(updated);
  }

  // ---------- Passenger book / pay enrichment ----------

  async validateBook(userId: string, rideId: string, offerId: string) {
    const passenger = await this.requirePassenger(userId);
    const ride = await this.prisma.ride.findFirst({
      where: { id: rideId, passengerId: passenger.id },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const offer = await this.loadOfferWithPresentation(offerId);
    if (!offer || offer.rideId !== rideId) {
      throw new NotFoundException('Offer not found');
    }

    const alreadySelected =
      ride.status === RideStatus.PAYMENT_PENDING &&
      ride.selectedOfferId === offerId &&
      offer.status === OfferStatus.SELECTED;

    if (
      !alreadySelected &&
      ride.status !== RideStatus.WAITING_FOR_OFFERS &&
      ride.status !== RideStatus.OFFER_SELECTION
    ) {
      throw new BadRequestException(
        `Cannot book from ride status ${ride.status}`,
      );
    }

    if (!alreadySelected) {
      if (offer.status !== OfferStatus.ACTIVE) {
        throw new BadRequestException('Offer is not active');
      }
      if (offer.expiresAt.getTime() < Date.now()) {
        throw new BadRequestException('Offer expired');
      }
      await this.assertOfferBookableDriverVehicle(offer);
    }

    const rawSnap = this.resolveOfferSnapshotForRide(ride, offer);
    const snap = rawSnap
      ? {
          ...rawSnap,
          outboundPrice:
            rawSnap.outboundPrice ??
            (offer.outboundPrice != null
              ? Number(offer.outboundPrice)
              : undefined),
          returnPrice:
            rawSnap.returnPrice ??
            (offer.returnPrice != null ? Number(offer.returnPrice) : undefined),
        }
      : undefined;
    const breakdown = this.presentation?.priceBreakdown?.(snap);
    const total =
      breakdown?.total != null
        ? breakdown.total
        : snap?.passengerTotal != null
          ? Number(snap.passengerTotal)
          : round2(Number(offer.bidAmount) * 1.2);
    const paymentQuote = this.presentation.computePaymentQuote({
      totalAmount: total,
      currency: offer.currency,
      paymentMode: 'FULL',
    });

    const basePolicy = this.presentation.cancellationPolicy({
      paymentMode: 'FULL',
    });
    const publicPolicy = this.cancellationPolicy
      ? await this.cancellationPolicy.getPublicPolicy(ride.serviceType)
      : null;

    return {
      ok: true as const,
      offer: await this.serializeOfferForPassenger({
        ...(offer as unknown as Record<string, unknown>),
        priceSnapshot: snap ?? offer.priceSnapshot,
      }),
      paymentQuote,
      cancellationPolicy: {
        ...basePolicy,
        title: publicPolicy?.title ?? basePolicy.title,
        body: publicPolicy?.description ?? basePolicy.body,
        tiers: publicPolicy?.tiers ?? [],
      },
      paymentMethods: this.presentation.paymentMethodsAvailable(),
      ...(await this.stripeClientConfig(ride.id)),
    };
  }

  async getPaymentQuote(userId: string, dto: PaymentQuoteDto) {
    const passenger = await this.requirePassenger(userId);
    const ride = await this.prisma.ride.findFirst({
      where: { id: dto.rideId, passengerId: passenger.id },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const offer = await this.loadOfferWithPresentation(dto.offerId);
    if (!offer || offer.rideId !== dto.rideId) {
      throw new NotFoundException('Offer not found');
    }

    const selectedForRide =
      offer.status === OfferStatus.SELECTED &&
      ride.selectedOfferId === offer.id;
    const bookable =
      offer.status === OfferStatus.ACTIVE &&
      offer.expiresAt.getTime() >= Date.now() &&
      (ride.status === RideStatus.WAITING_FOR_OFFERS ||
        ride.status === RideStatus.OFFER_SELECTION ||
        ride.status === RideStatus.PAYMENT_PENDING);

    if (!selectedForRide && !bookable) {
      throw new BadRequestException('Offer is not available for payment');
    }
    if (!selectedForRide) {
      await this.assertOfferBookableDriverVehicle(offer);
    }

    const mode = dto.paymentMode ?? 'FULL';
    const partialCfg = this.presentation.partialPaymentConfig();
    if (mode === 'PARTIAL' && !partialCfg.enabled) {
      throw new BadRequestException('Partial payment is not enabled');
    }

    const rawSnap = this.resolveOfferSnapshotForRide(ride, offer);
    const snap = rawSnap
      ? {
          ...rawSnap,
          outboundPrice:
            rawSnap.outboundPrice ??
            (offer.outboundPrice != null
              ? Number(offer.outboundPrice)
              : undefined),
          returnPrice:
            rawSnap.returnPrice ??
            (offer.returnPrice != null ? Number(offer.returnPrice) : undefined),
        }
      : undefined;
    const breakdown = this.presentation.priceBreakdown(snap);
    const total =
      breakdown?.total != null
        ? breakdown.total
        : snap?.passengerTotal != null
          ? Number(snap.passengerTotal)
          : round2(Number(offer.bidAmount) * 1.2);
    const paymentQuote = this.presentation.computePaymentQuote({
      totalAmount: total,
      currency: offer.currency,
      paymentMode: mode,
    });

    const baseCancellationPolicy = this.presentation.cancellationPolicy({
      paymentMode: mode,
    });
    const activePublicPolicy = this.cancellationPolicy
      ? await this.cancellationPolicy.getPublicPolicy(ride.serviceType)
      : null;

    return {
      paymentQuote,
      priceBreakdown: breakdown,
      partialEnabled: paymentQuote.partialEnabled,
      cancellationPolicy: {
        ...baseCancellationPolicy,
        title: activePublicPolicy?.title ?? baseCancellationPolicy.title,
        body: activePublicPolicy?.description ?? baseCancellationPolicy.body,
        tiers: activePublicPolicy?.tiers ?? [],
      },

      paymentMethods: this.presentation.paymentMethodsAvailable(dto.platform),
      ...(await this.stripeClientConfig(ride.id)),
      terms: {
        termsOfServiceUrl: '/legal/terms',
        privacyPolicyUrl: '/legal/privacy',
        cancellationPolicyUrl: '/legal/cancellation',
      },
    };
  }

  async getOfferDetail(userId: string, rideId: string, offerId: string) {
    const passenger = await this.requirePassenger(userId);
    const ride = await this.prisma.ride.findFirst({
      where: { id: rideId, passengerId: passenger.id },
      select: {
        id: true,
        status: true,
        pickupAt: true,
        requestExpiresAt: true,
        priceSnapshot: true,
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const offer = await this.loadOfferWithPresentation(offerId);
    if (!offer || offer.rideId !== rideId) {
      throw new NotFoundException('Offer not found');
    }

    const effectiveSnap = this.resolveOfferSnapshotForRide(ride, offer);
    const offerWithSnap = {
      ...(offer as unknown as Record<string, unknown>),
      priceSnapshot: effectiveSnap ?? offer.priceSnapshot,
    };
    const base = this.serializeOffer(offerWithSnap);
    const enriched = await this.presentation.enrichOffer(offerWithSnap, {
      includeReviews: true,
    });
    return {
      ...base,
      ...enriched,
      vehicleImages: enriched.presentation.images,
      vehicleImageUrl: enriched.presentation.imageUrl,
      reviews: enriched.presentation.reviews,
    };
  }

  /** Binary stream for approved or pending vehicle photos on an offer. */
  async getOfferVehiclePhotoContent(
    userId: string | null | undefined,
    rideId: string,
    offerId: string,
    documentId: string,
  ) {
    if (userId) {
      const passenger = await this.prisma.passengerProfile.findFirst({
        where: { userId },
        select: { id: true },
      });
      if (passenger) {
        const ride = await this.prisma.ride.findFirst({
          where: { id: rideId, passengerId: passenger.id },
          select: { id: true },
        });
        if (!ride) throw new NotFoundException('Ride not found');
      }
    } else {
      const ride = await this.prisma.ride.findUnique({
        where: { id: rideId },
        select: { id: true },
      });
      if (!ride) throw new NotFoundException('Ride not found');
    }

    const offer = await this.prisma.offer.findFirst({
      where: { id: offerId, rideId },
      select: { id: true, vehicleId: true },
    });
    if (!offer?.vehicleId) throw new NotFoundException('Offer not found');

    const doc = await this.prisma.driverDocument.findFirst({
      where: {
        id: documentId,
        vehicleId: offer.vehicleId,
        docType: 'vehicle_photo',
        status: {
          in: [DocumentReviewStatus.APPROVED, DocumentReviewStatus.PENDING],
        },
        lifecycleStatus: DocumentLifecycleStatus.CURRENT,
      },
      select: {
        id: true,
        storageKey: true,
        mimeType: true,
        originalFilename: true,
        docType: true,
      },
    });
    if (!doc) throw new NotFoundException('Photo not found');
    if (!doc.storageKey?.trim()) {
      throw new NotFoundException('Photo storage key missing');
    }
    if (!this.storage.isReady()) {
      throw new NotFoundException('Photo storage unavailable');
    }
    let object: { body: Buffer; contentType: string };
    try {
      object = await this.storage.getObjectBytes(doc.storageKey);
    } catch {
      throw new NotFoundException('Photo object no longer available');
    }
    return {
      body: object.body,
      contentType: doc.mimeType || object.contentType,
      filename: sanitizeContentDispositionFilename(
        doc.originalFilename ?? `${doc.docType}`,
      ),
    };
  }

  async listOfferReviews(
    userId: string,
    offerId: string,
    opts?: { cursor?: string; take?: number },
  ) {
    const passenger = await this.requirePassenger(userId);
    const offer = await this.prisma.offer.findUnique({
      where: { id: offerId },
      include: {
        ride: { select: { passengerId: true } },
        driver: { select: { userId: true } },
      },
    });
    if (!offer) throw new NotFoundException('Offer not found');
    if (offer.ride.passengerId !== passenger.id) {
      throw new ForbiddenException('Not allowed to view these reviews');
    }

    const take = Math.min(Math.max(opts?.take ?? 20, 1), 50);
    const ratings = await this.prisma.rating.findMany({
      where: {
        toUserId: offer.driver.userId,
        moderationStatus: 'VISIBLE',
        ...(opts?.cursor ? { createdAt: { lt: new Date(opts.cursor) } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: take + 1,
      select: {
        stars: true,
        comment: true,
        createdAt: true,
        fromUserId: true,
      },
    });
    const hasMore = ratings.length > take;
    const page = hasMore ? ratings.slice(0, take) : ratings;
    return {
      items: page.map((r) => ({
        stars: r.stars,
        text: r.comment ?? '',
        createdAt: r.createdAt,
        translatedFrom: null as string | null,
      })),
      nextCursor: hasMore
        ? page[page.length - 1]?.createdAt.toISOString()
        : null,
    };
  }

  async getPaymentStatus(userId: string, rideId: string) {
    const passenger = await this.requirePassenger(userId);
    const ride = await this.prisma.ride.findFirst({
      where: { id: rideId, passengerId: passenger.id },
      select: {
        id: true,
        status: true,
        pickupAt: true,
        requestExpiresAt: true,
        paymentExpiresAt: true,
        selectedOfferId: true,
        priceSnapshot: true,
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const payment = await this.prisma.payment.findFirst({
      where: { rideId },
      orderBy: { createdAt: 'desc' },
    });

    let priceBreakdown: any = null;
    if (ride.selectedOfferId) {
      const offer = await this.prisma.offer.findUnique({
        where: { id: ride.selectedOfferId },
      });
      if (offer) {
        const effectiveSnap = this.resolveOfferSnapshotForRide(ride, offer);
        priceBreakdown = this.presentation.priceBreakdown(
          (effectiveSnap ?? offer.priceSnapshot) as any,
        );
      }
    }
    if (!priceBreakdown && payment?.amount) {
      const amt = Number(payment.amount);
      const ridePrice = Math.round((amt / 1.2) * 100) / 100;
      const platformFee = Math.round(ridePrice * 0.2 * 100) / 100;
      priceBreakdown = {
        ridePrice,
        platformFee,
        marketplaceFee: platformFee,
        taxes: 0,
        total: amt,
        currency: payment.currency,
      };
    }

    return {
      rideId: ride.id,
      rideStatus: ride.status,
      paymentExpiresAt: ride.paymentExpiresAt,
      selectedOfferId: ride.selectedOfferId,
      priceBreakdown,
      totalAmount:
        priceBreakdown?.total ?? (payment ? Number(payment.amount) : null),
      payment: payment
        ? {
            id: payment.id,
            status: payment.status,
            amount: Number(payment.amount),
            currency: payment.currency,
            paymentMode: payment.paymentMode,
            onlineAmount:
              payment.onlineAmount != null
                ? Number(payment.onlineAmount)
                : null,
            cashAmount:
              payment.cashAmount != null ? Number(payment.cashAmount) : null,
            provider: payment.provider,
            createdAt: payment.createdAt,
            updatedAt: payment.updatedAt,
          }
        : null,
    };
  }

  async recordRideView(userId: string, rideId: string) {
    const passenger = await this.requirePassenger(userId);
    const ride = await this.prisma.ride.findFirst({
      where: { id: rideId, passengerId: passenger.id },
      select: { id: true, viewCount: true },
    });
    if (!ride) throw new NotFoundException('Ride not found');
    const updated = await this.prisma.ride.update({
      where: { id: rideId },
      data: { viewCount: { increment: 1 } },
      select: { id: true, viewCount: true },
    });
    return {
      ok: true as const,
      rideId: updated.id,
      viewCount: updated.viewCount,
    };
  }

  // ---------- Payments ----------

  async createPaymentIntent(
    userId: string,
    dto: CreatePaymentIntentDto,
    ip?: string,
  ) {
    const passenger = await this.requirePassenger(userId);
    const ride = await this.prisma.ride.findFirst({
      where: { id: dto.rideId, passengerId: passenger.id },
      include: { selectedOffer: true },
    });
    if (!ride) throw new NotFoundException('Ride not found');
    if (ride.status !== RideStatus.PAYMENT_PENDING) {
      throw new BadRequestException(
        `Ride is not awaiting payment (${ride.status})`,
      );
    }
    if (!ride.selectedOffer) {
      throw new BadRequestException('No selected offer');
    }
    if (ride.paymentExpiresAt && ride.paymentExpiresAt.getTime() < Date.now()) {
      throw new BadRequestException('Payment window expired');
    }

    const rawSnap = this.resolveOfferSnapshotForRide(ride, ride.selectedOffer);
    const snap = rawSnap
      ? {
          ...rawSnap,
          outboundPrice:
            rawSnap.outboundPrice ??
            (ride.selectedOffer.outboundPrice != null
              ? Number(ride.selectedOffer.outboundPrice)
              : undefined),
          returnPrice:
            rawSnap.returnPrice ??
            (ride.selectedOffer.returnPrice != null
              ? Number(ride.selectedOffer.returnPrice)
              : undefined),
        }
      : undefined;
    const breakdown = this.presentation?.priceBreakdown?.(snap);
    if (snap && (snap.enquiryDiscountPct ?? 0) > 0) {
      snap.enquiryDiscountApplied = true;
      snap.enquiryDiscountAmount =
        breakdown?.enquiryDiscountAmount ?? snap.enquiryDiscountAmount;
      snap.passengerTotal = breakdown?.total ?? snap.passengerTotal;
      snap.canRideGrossRevenue =
        breakdown?.canRideGrossRevenue ?? snap.canRideGrossRevenue;
      await this.prisma.offer
        ?.update?.({
          where: { id: ride.selectedOffer.id },
          data: { priceSnapshot: snap },
        })
        ?.catch?.(() => null);
      await this.prisma.ride
        ?.update?.({
          where: { id: ride.id },
          // The request can reopen if payment fails, so keep the class rates.
          data: {
            priceSnapshot: {
              ...snap,
              classRates: (ride.priceSnapshot as PriceSnapshot | null)
                ?.classRates,
            },
          },
        })
        ?.catch?.(() => null);
    }
    const totalAmount =
      breakdown?.total != null
        ? breakdown.total
        : snap?.passengerTotal != null
          ? Number(snap.passengerTotal)
          : null;
    if (totalAmount == null) {
      throw new BadRequestException('Frozen passenger total missing');
    }

    const paymentMode = dto.paymentMode ?? 'FULL';
    const partialCfg = this.presentation.partialPaymentConfig();
    if (paymentMode === 'PARTIAL' && !partialCfg.enabled) {
      throw new BadRequestException('Partial payment is not enabled');
    }

    const paymentQuote = this.presentation.computePaymentQuote({
      totalAmount: Number(totalAmount),
      currency: ride.currency,
      paymentMode,
    });
    const amount = paymentQuote.onlineAmount;

    const idem =
      dto.idempotencyKey ??
      `pay_${ride.id}_${ride.selectedOfferId}_${paymentMode}_${amount}`;

    const prior = await this.prisma.payment.findUnique({
      where: { idempotencyKey: idem },
    });
    if (prior && prior.status === 'succeeded') {
      return {
        payment: prior,
        paymentQuote,
        ride: await this.getRideForActor(userId, ride.id),
      };
    }

    const intent = await this.payments.createIntent({
      amount,
      currency: ride.currency,
      rideId: ride.id,
      idempotencyKey: idem,
      metadata: {
        offerId: ride.selectedOfferId!,
        paymentMode,
        onlineAmount: String(amount),
      },
    });

    const termsAcceptedAt = dto.termsAccepted === true ? new Date() : undefined;

    const payment = await this.prisma.payment.upsert({
      where: { idempotencyKey: idem },
      create: {
        rideId: ride.id,
        provider: intent.provider,
        providerRef: intent.intentId,
        amount,
        currency: ride.currency,
        status: intent.status,
        idempotencyKey: idem,
        paymentMode: paymentQuote.paymentMode,
        onlineAmount: paymentQuote.onlineAmount,
        cashAmount: paymentQuote.cashAmount,
        cashCurrency: paymentQuote.cashCurrency,
        paymentMethod: dto.paymentMethod ?? null,
        termsVersion: dto.termsVersion ?? null,
        policyVersion: dto.policyVersion ?? null,
        termsAcceptedAt: termsAcceptedAt ?? null,
      },
      update: {
        providerRef: intent.intentId,
        status: intent.status,
        amount,
        paymentMode: paymentQuote.paymentMode,
        onlineAmount: paymentQuote.onlineAmount,
        cashAmount: paymentQuote.cashAmount,
        cashCurrency: paymentQuote.cashCurrency,
        paymentMethod: dto.paymentMethod ?? undefined,
        termsVersion: dto.termsVersion ?? undefined,
        policyVersion: dto.policyVersion ?? undefined,
        ...(termsAcceptedAt ? { termsAcceptedAt } : {}),
      },
    });

    await this.recordRideFinancial(ride.id, {
      paymentId: payment.id,
      paymentRef: intent.intentId,
      priceSnapshot: snap as unknown as Record<string, unknown>,
    });

    // Never auto-book unpaid/dev intents. Real Stripe create returns
    // requires_payment; BOOKED only after PaymentSheet + confirm/webhook.
    if (intent.status === 'succeeded' && intent.provider !== 'dev') {
      await this.markBooked(ride.id, payment.id, userId);
    }

    await this.audit(userId, 'payment.intent', 'Payment', payment.id, ip);
    return {
      payment,
      paymentQuote,
      clientSecret: intent.clientSecret,
      ride: await this.getRideForActor(userId, ride.id),
      ...(await this.stripeClientConfig(ride.id)),
    };
  }

  /**
   * After client PaymentSheet / wallet confirms on Stripe, reconcile without
   * waiting for the webhook (webhook remains the backup path).
   * Also recovers rides reopened by payment TTL after Stripe already succeeded.
   */
  async confirmPayment(
    userId: string,
    dto: { rideId: string; paymentIntentId?: string },
    ip?: string,
  ) {
    const passenger = await this.requirePassenger(userId);
    const ride = await this.prisma.ride.findFirst({
      where: { id: dto.rideId, passengerId: passenger.id },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    if (ride.status === RideStatus.BOOKED) {
      return {
        ok: true as const,
        alreadyBooked: true,
        ride: await this.getRideForActor(userId, ride.id),
        paymentStatus: 'succeeded',
      };
    }

    const candidates = await this.prisma.payment.findMany({
      where: {
        rideId: ride.id,
        ...(dto.paymentIntentId ? { providerRef: dto.paymentIntentId } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: dto.paymentIntentId ? 1 : 10,
    });
    if (!candidates.length) {
      throw new NotFoundException('Payment not found for this ride');
    }

    let payment = candidates[0];
    let intent = payment.providerRef
      ? await this.payments.retrieveIntent(payment.providerRef, ride.id)
      : null;

    if (!dto.paymentIntentId && intent?.status !== 'succeeded') {
      for (const candidate of candidates.slice(1)) {
        if (!candidate.providerRef) continue;
        const probed = await this.payments.retrieveIntent(
          candidate.providerRef,
          ride.id,
        );
        if (probed.status === 'succeeded') {
          payment = candidate;
          intent = probed;
          break;
        }
      }
    }

    if (!payment.providerRef || !intent) {
      throw new NotFoundException('Payment not found for this ride');
    }

    if (intent.status === 'succeeded') {
      await this.restoreReservationAfterSucceededPayment({
        rideId: ride.id,
        paymentId: payment.id,
        offerId:
          intent.metadata?.offerId ??
          this.offerIdFromIdempotency(payment.idempotencyKey),
        userId,
      });
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'succeeded' },
      });
      await this.markBooked(ride.id, payment.id, userId);
      await this.audit(userId, 'payment.confirm', 'Payment', payment.id, ip);
      return {
        ok: true as const,
        booked: true,
        ride: await this.getRideForActor(userId, ride.id),
        paymentStatus: 'succeeded',
      };
    }

    if (ride.status !== RideStatus.PAYMENT_PENDING) {
      throw new BadRequestException(
        `Cannot confirm payment from ride status ${ride.status}`,
      );
    }

    if (intent.status === 'failed') {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'failed' },
      });
      await this.releasePaymentReservation(
        ride.id,
        'payment_failed',
        RideStatus.OFFER_SELECTION,
      );
      await this.audit(
        userId,
        'payment.confirm_failed',
        'Payment',
        payment.id,
        ip,
      );
      return {
        ok: true as const,
        booked: false,
        ride: await this.getRideForActor(userId, ride.id),
        paymentStatus: 'failed',
      };
    }

    return {
      ok: true as const,
      booked: false,
      pending: true,
      ride: await this.getRideForActor(userId, ride.id),
      paymentStatus: intent.status,
    };
  }

  /** Idempotency keys look like pay-{rideId}-{offerId}-{mode}_{amount} or pay-ride-offer-ts. */
  private offerIdFromIdempotency(
    key: string | null | undefined,
  ): string | undefined {
    if (!key) return undefined;
    const parts = key.split('-');
    // pay-<rideCuid>-<offerCuid>-...
    if (parts.length >= 3 && parts[0] === 'pay') {
      return parts[2] || undefined;
    }
    return undefined;
  }

  /**
   * If payment TTL reopened the ride after Stripe already captured funds,
   * re-attach the winning offer so markBooked can run.
   */
  private async restoreReservationAfterSucceededPayment(input: {
    rideId: string;
    paymentId: string;
    offerId?: string;
    userId?: string;
  }) {
    const ride = await this.prisma.ride.findUnique({
      where: { id: input.rideId },
      select: {
        id: true,
        status: true,
        selectedOfferId: true,
        passengerId: true,
      },
    });
    if (!ride) return;
    if (ride.status === RideStatus.BOOKED) return;
    if (ride.status === RideStatus.PAYMENT_PENDING && ride.selectedOfferId) {
      return;
    }

    const offerId = input.offerId ?? ride.selectedOfferId ?? undefined;
    if (!offerId) {
      throw new BadRequestException(
        'Cannot restore booking: missing offerId on succeeded payment',
      );
    }

    const offer = await this.prisma.offer.findFirst({
      where: { id: offerId, rideId: input.rideId },
    });
    if (!offer) {
      throw new NotFoundException('Offer not found for succeeded payment');
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.offer.updateMany({
        where: {
          id: offerId,
          rideId: input.rideId,
          status: { in: [OfferStatus.ACTIVE, OfferStatus.SELECTED] },
        },
        data: { status: OfferStatus.SELECTED, acceptedAt: now },
      });

      const fromStatus = ride.status;
      const rideLock = await tx.ride.updateMany({
        where: {
          id: input.rideId,
          status: {
            in: [
              RideStatus.OFFER_SELECTION,
              RideStatus.WAITING_FOR_OFFERS,
              RideStatus.PAYMENT_PENDING,
            ],
          },
        },
        data: {
          selectedOfferId: offerId,
          assignedDriverId: offer.driverId,
          priceSnapshot: offer.priceSnapshot as Prisma.InputJsonValue,
          status: RideStatus.PAYMENT_PENDING,
          paymentExpiresAt: new Date(Date.now() + this.payTtlMs),
        },
      });
      if (rideLock.count !== 1) {
        throw new BadRequestException(
          `Cannot restore reservation from ${fromStatus}`,
        );
      }

      if (fromStatus !== RideStatus.PAYMENT_PENDING) {
        await tx.rideEvent.create({
          data: {
            rideId: input.rideId,
            fromStatus,
            toStatus: RideStatus.PAYMENT_PENDING,
            actorType: input.userId ? 'passenger' : 'system',
            actorId: input.userId,
            payload: {
              offerId,
              action: 'restore_reservation_after_succeeded_payment',
              paymentId: input.paymentId,
            },
          },
        });
      }
    });
  }

  async addTipToRide(
    userId: string,
    rideId: string,
    dto: AddRideTipDto,
    ip?: string,
  ) {
    const passenger = await this.requirePassenger(userId);
    const ride = await this.prisma.ride.findFirst({
      where: { id: rideId, passengerId: passenger.id },
      include: {
        selectedOffer: { include: { driver: true } },
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');
    if (ride.status !== RideStatus.COMPLETED) {
      throw new BadRequestException(
        `Tip can only be added to completed rides (current status: ${ride.status})`,
      );
    }
    const driverId = ride.assignedDriverId ?? ride.selectedOffer?.driverId;
    if (!driverId) {
      throw new BadRequestException('No assigned driver for this ride');
    }

    const amount = Number(Number(dto.amount).toFixed(2));
    if (isNaN(amount) || amount < 0.5) {
      throw new BadRequestException('Tip amount must be at least CAD 0.50');
    }
    if (amount > 1000) {
      throw new BadRequestException(
        'Tip amount exceeds maximum allowed (CAD 1000.00)',
      );
    }

    const idem = dto.idempotencyKey ?? `tip_${ride.id}_${amount}`;
    const prior = await this.prisma.payment.findUnique({
      where: { idempotencyKey: idem },
    });
    if (prior && prior.status === 'succeeded') {
      return {
        success: true,
        payment: prior,
        tipAmount: Number(prior.amount),
        ride: await this.getRideForActor(userId, ride.id),
      };
    }

    const intent = await this.payments.createIntent({
      amount,
      currency: ride.currency || 'CAD',
      rideId: ride.id,
      idempotencyKey: idem,
      metadata: {
        type: 'TIP',
        rideId: ride.id,
        driverId,
        passengerId: passenger.id,
        onlineAmount: String(amount),
      },
    });

    const payment = await this.prisma.payment.upsert({
      where: { idempotencyKey: idem },
      create: {
        rideId: ride.id,
        provider: intent.provider,
        providerRef: intent.intentId,
        amount: new Prisma.Decimal(amount),
        currency: ride.currency || 'CAD',
        status: intent.status,
        idempotencyKey: idem,
        paymentMode: 'FULL',
        onlineAmount: new Prisma.Decimal(amount),
        paymentMethod: dto.paymentMethod ?? 'CARD',
        metaJson: {
          type: 'TIP',
          driverId,
          tipAmount: amount,
        },
      },
      update: {
        providerRef: intent.intentId,
        status: intent.status,
        amount: new Prisma.Decimal(amount),
        onlineAmount: new Prisma.Decimal(amount),
        paymentMethod: dto.paymentMethod ?? undefined,
      },
    });

    if (intent.status === 'succeeded') {
      await this.finalizeTipPayment(payment.id);
    }

    await this.audit(userId, 'ride.tip', 'Ride', ride.id, ip);

    return {
      success: true,
      ...(await this.stripeClientConfig(ride.id)),
      payment: {
        id: payment.id,
        provider: payment.provider,
        providerRef: payment.providerRef,
        amount: Number(payment.amount),
        currency: payment.currency,
        status: payment.status,
      },
      clientSecret: intent.clientSecret,
      tipAmount: amount,
      ride: await this.getRideForActor(userId, ride.id),
    };
  }

  async finalizeTipPayment(paymentId: string) {
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
        ride: {
          include: {
            selectedOffer: { include: { driver: true } },
          },
        },
      },
    });
    if (!payment || !payment.ride) return;
    const ride = payment.ride;
    const amount = Number(payment.amount);
    const driverId = ride.assignedDriverId ?? ride.selectedOffer?.driverId;
    if (!driverId) return;

    // 1. Update priceSnapshot on ride
    const currentSnap =
      ride.priceSnapshot && typeof ride.priceSnapshot === 'object'
        ? (ride.priceSnapshot as Record<string, unknown>)
        : {};
    const currentPassengerTotal = Number(currentSnap.passengerTotal ?? 0);
    const currentDriverEarning = Number(
      currentSnap.driverEarning ?? currentSnap.bidAmount ?? 0,
    );
    const newPassengerTotal =
      currentPassengerTotal > 0
        ? parseFloat((currentPassengerTotal + amount).toFixed(2))
        : currentPassengerTotal;
    const newDriverEarning =
      currentDriverEarning > 0
        ? parseFloat((currentDriverEarning + amount).toFixed(2))
        : currentDriverEarning;

    const updatedSnap = {
      ...currentSnap,
      tip: amount,
      tipAmount: amount,
      passengerTotal: newPassengerTotal > 0 ? newPassengerTotal : undefined,
      driverEarning: newDriverEarning > 0 ? newDriverEarning : undefined,
      tipPaymentId: payment.id,
      tipPaymentRef: payment.providerRef,
      tippedAt: new Date().toISOString(),
    };

    await this.prisma.ride.update({
      where: { id: ride.id },
      data: { priceSnapshot: updatedSnap },
    });

    // 2. Update RideFinancial
    await this.recordRideFinancial(ride.id, {
      paymentId: payment.id,
      paymentRef: payment.providerRef ?? undefined,
      priceSnapshot: updatedSnap,
    });

    // 3. Credit Driver Wallet
    let tipWalletEntryId: string | undefined;
    const existingTipEntry = await this.prisma.driverWalletEntry.findFirst({
      where: {
        driverId,
        type: WalletEntryType.ADJUSTMENT,
        direction: WalletDirection.CREDIT,
        description: { contains: 'Tip from passenger' },
        OR: [
          { rideId: ride.id },
          { description: { contains: shortIdFrom(ride.id) } },
        ],
      },
    });
    tipWalletEntryId = existingTipEntry?.id;
    if (!existingTipEntry) {
      const hasExistingRideAdjustment =
        await this.prisma.driverWalletEntry.findFirst({
          where: {
            driverId,
            rideId: ride.id,
            type: WalletEntryType.ADJUSTMENT,
          },
        });
      const createdTipEntry = await this.prisma.driverWalletEntry.create({
        data: {
          driverId,
          type: WalletEntryType.ADJUSTMENT,
          direction: WalletDirection.CREDIT,
          amount: new Prisma.Decimal(amount),
          currency: (ride.currency || 'CAD').toUpperCase(),
          status: WalletEntryStatus.POSTED,
          // If another adjustment already exists on this ride (e.g. Lost item fee), set rideId to null
          // to satisfy @@unique([driverId, rideId, type]), preserving ride link in metaJson.
          rideId: hasExistingRideAdjustment ? null : ride.id,
          availableAt: null,
          description: `Tip from passenger · Ride #${shortIdFrom(ride.id)} · ${ride.fromLabel}${ride.toLabel ? ` → ${ride.toLabel}` : ''}`,
          metaJson: {
            isTip: true,
            tipAmount: amount,
            rideId: ride.id,
            bookingRef: ride.id,
            fromLabel: ride.fromLabel,
            toLabel: ride.toLabel ?? null,
            tippedAt: new Date().toISOString(),
          },
        },
      });
      tipWalletEntryId = createdTipEntry?.id;
    }

    // 4. Stripe Connect Transfer (if driver has payouts enabled and connect is configured)
    const driver = ride.selectedOffer?.driver;
    if (
      driver?.stripeAccountId &&
      driver?.stripePayoutsEnabled &&
      this.stripeConnect?.isConfigured()
    ) {
      try {
        const tipTransfer = await this.stripeConnect.transferToDriver({
          amount,
          currency: ride.currency || 'CAD',
          destinationAccountId: driver.stripeAccountId,
          transferGroup: `group_${ride.id}`,
          rideId: ride.id,
          driverId: driver.id,
        });
        if (
          tipWalletEntryId &&
          (this.prisma.driverWalletEntry as any)?.update
        ) {
          await this.prisma.driverWalletEntry.update({
            where: { id: tipWalletEntryId },
            data: {
              metaJson: {
                isTip: true,
                tipAmount: amount,
                rideId: ride.id,
                bookingRef: ride.id,
                fromLabel: ride.fromLabel,
                toLabel: ride.toLabel ?? null,
                tippedAt: new Date().toISOString(),
                transferredDirect: true,
                stripeTransferId: tipTransfer?.transferId ?? null,
              },
            },
          });
        }
      } catch (err) {
        this.logger.warn(`Stripe Connect tip transfer failed: ${err}`);
      }
    }

    // 5. Notify Driver
    const driverUser = await this.prisma.user.findFirst({
      where: { driverProfile: { id: driverId } },
    });
    if (driverUser) {
      void this.notifications.sendToUser({
        userId: driverUser.id,
        title: 'You received a tip!',
        body: `Passenger tipped you CAD ${amount.toFixed(2)} for your trip.`,
        templateKey: 'driver.tip_received',
        targetRole: 'DRIVER',
        data: {
          rideId: ride.id,
          tipAmount: String(amount),
          type: 'TIP',
        },
      });
    }
    if (this.tracking) {
      this.tracking.broadcastToRide(ride.id, 'ride.tip', {
        rideId: ride.id,
        tipAmount: amount,
        currency: ride.currency || 'CAD',
      });
    }
  }

  async handlePaymentWebhook(
    provider: string,
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer | string,
  ) {
    if (provider !== this.payments.name && provider !== 'dev') {
      throw new BadRequestException(`Unknown payment provider ${provider}`);
    }
    const event = await this.payments.parseWebhook(headers, rawBody);
    if (event.testSigned && !(await this.isTestWebhookTarget(event))) {
      return { ok: true, ignored: true };
    }

    const existing = await this.prisma.webhookEvent.findUnique({
      where: {
        provider_eventId: { provider: event.provider, eventId: event.eventId },
      },
    });
    if (existing?.processedAt) {
      return { ok: true, duplicate: true };
    }

    await this.prisma.webhookEvent.upsert({
      where: {
        provider_eventId: { provider: event.provider, eventId: event.eventId },
      },
      create: {
        provider: event.provider,
        eventId: event.eventId,
        payload: event.raw as Prisma.InputJsonValue,
      },
      update: {},
    });

    if (event.type === 'account.updated') {
      const rawObj = (event.raw as any)?.data?.object;
      if (rawObj?.id) {
        const isComplete = isConnectAccountReady({
          chargesEnabled: rawObj.charges_enabled,
          payoutsEnabled: rawObj.payouts_enabled,
          transfersActive: rawObj.capabilities?.transfers === 'active',
        });
        const disabledReason = rawObj.requirements?.disabled_reason ?? null;
        const reqDue = [
          ...(rawObj.requirements?.currently_due ?? []),
          ...(rawObj.requirements?.past_due ?? []),
        ];
        const status = isComplete
          ? 'ACTIVE'
          : disabledReason
            ? 'RESTRICTED'
            : reqDue.length > 0
              ? 'REQUIREMENTS_DUE'
              : 'PENDING';
        await this.prisma.driverProfile.updateMany({
          where: { stripeAccountId: rawObj.id },
          data: {
            stripeAccountStatus: status,
            stripeChargesEnabled: Boolean(rawObj.charges_enabled),
            stripePayoutsEnabled: Boolean(rawObj.payouts_enabled),
          },
        });
      }
      await this.prisma.webhookEvent.update({
        where: {
          provider_eventId: {
            provider: event.provider,
            eventId: event.eventId,
          },
        },
        data: { processedAt: new Date() },
      });
      return { ok: true, handled: 'account.updated' };
    }

    // Handle Stripe Connect transfer & payout webhook events on the main webhook endpoint
    if (
      event.type === 'transfer.created' ||
      event.type === 'transfer.reversed' ||
      event.type === 'payout.paid' ||
      event.type === 'payout.failed'
    ) {
      const rawObj = (event.raw as any)?.data?.object ?? {};
      const objectId = rawObj.id ? String(rawObj.id) : undefined;
      const rideIdMeta = rawObj.metadata?.rideId
        ? String(rawObj.metadata.rideId)
        : undefined;
      if (event.type === 'transfer.reversed') {
        if (objectId && (this.prisma.rideFinancial as any)?.updateMany) {
          await this.prisma.rideFinancial.updateMany({
            where: {
              OR: [
                { stripeTransferId: objectId },
                ...(rideIdMeta ? [{ rideId: rideIdMeta }] : []),
              ],
            },
            data: { driverPayoutStatus: DriverPayoutStatus.REVERSED },
          });
        }
        if (objectId && (this.prisma.driverPayout as any)?.updateMany) {
          await this.prisma.driverPayout.updateMany({
            where: {
              OR: [
                { providerPayoutId: objectId },
                { providerBatchId: objectId },
              ],
            },
            data: {
              status: DriverPayoutStatus.REVERSED,
              providerStatus: 'reversed',
            },
          });
        }
      } else if (event.type === 'payout.failed') {
        if (objectId && (this.prisma.driverPayout as any)?.updateMany) {
          await this.prisma.driverPayout.updateMany({
            where: {
              OR: [
                { providerPayoutId: objectId },
                { providerBatchId: objectId },
              ],
            },
            data: {
              status: DriverPayoutStatus.FAILED,
              providerStatus: 'failed',
              failureReason: String(
                rawObj.failure_message ?? 'Stripe payout failed',
              ),
            },
          });
        }
      } else if (
        event.type === 'transfer.created' ||
        event.type === 'payout.paid'
      ) {
        if (objectId && (this.prisma.rideFinancial as any)?.updateMany) {
          await this.prisma.rideFinancial.updateMany({
            where: {
              OR: [
                { stripeTransferId: objectId },
                ...(rideIdMeta ? [{ rideId: rideIdMeta }] : []),
              ],
            },
            data: {
              driverPayoutStatus: DriverPayoutStatus.SUCCEEDED,
              stripeTransferId: objectId,
              payoutReleasedAt: new Date(),
            },
          });
        }
      }
      await this.prisma.webhookEvent.update({
        where: {
          provider_eventId: {
            provider: event.provider,
            eventId: event.eventId,
          },
        },
        data: { processedAt: new Date() },
      });
      return { ok: true, handled: event.type };
    }

    // Handle Stripe Dispute / Chargeback webhook events (Section 7 & 8)
    if (
      event.type === 'charge.dispute.created' ||
      event.type === 'charge.dispute.updated' ||
      event.type === 'charge.dispute.closed'
    ) {
      const rawObj = (event.raw as any)?.data?.object ?? {};
      const piId = rawObj.payment_intent
        ? String(rawObj.payment_intent)
        : event.paymentRef;
      const disputedPayment = piId
        ? await this.prisma.payment.findFirst({
            where: { providerRef: piId },
            include: { ride: true },
          })
        : null;

      if (disputedPayment) {
        const disputeStatusRaw = String(rawObj.status ?? '').toLowerCase();
        const isClosed = event.type === 'charge.dispute.closed';
        const isWon = isClosed && disputeStatusRaw === 'won';
        const isLost = isClosed && disputeStatusRaw === 'lost';

        await this.prisma.payment.update({
          where: { id: disputedPayment.id },
          data: {
            status: isWon ? 'succeeded' : isLost ? 'refunded' : 'disputed',
            rawWebhookLast: event.raw as Prisma.InputJsonValue,
          },
        });

        if ((this.prisma.rideFinancial as any)?.updateMany) {
          await this.prisma.rideFinancial.updateMany({
            where: { rideId: disputedPayment.rideId },
            data: {
              driverPayoutStatus: isWon
                ? DriverPayoutStatus.HELD
                : isLost
                  ? DriverPayoutStatus.REVERSED
                  : DriverPayoutStatus.HELD,
              ...(isLost
                ? {
                    refundAmount: disputedPayment.amount,
                    refundReason: `Chargeback lost (${rawObj.reason ?? 'dispute'})`,
                    refundedAt: new Date(),
                  }
                : {}),
            },
          });
        }

        // Hold or reverse driver wallet earning for this ride
        if ((this.prisma.driverWalletEntry as any)?.updateMany) {
          if (isLost) {
            await this.prisma.driverWalletEntry.updateMany({
              where: {
                rideId: disputedPayment.rideId,
                type: WalletEntryType.EARNING,
              },
              data: { status: WalletEntryStatus.REVERSED },
            });
            // If transfer was already sent, reverse transfer on Stripe
            if (
              this.stripeConnect?.isConfigured?.() &&
              (this.prisma.rideFinancial as any)?.findUnique
            ) {
              const rf = await this.prisma.rideFinancial.findUnique({
                where: { rideId: disputedPayment.rideId },
              });
              if (rf?.stripeTransferId) {
                await this.stripeConnect
                  .reverseTransfer({
                    transferId: rf.stripeTransferId,
                    rideId: disputedPayment.rideId,
                    reason: 'charge_dispute_lost',
                  })
                  .catch((err) =>
                    this.logger.warn(
                      `Failed reversing transfer on dispute loss: ${err}`,
                    ),
                  );
              }
            }
          } else if (isWon) {
            await this.prisma.driverWalletEntry.updateMany({
              where: {
                rideId: disputedPayment.rideId,
                type: WalletEntryType.EARNING,
              },
              data: {
                status: WalletEntryStatus.POSTED,
                availableAt: new Date(),
              },
            });
          } else {
            // Freeze payout while dispute is open
            await this.prisma.driverWalletEntry.updateMany({
              where: {
                rideId: disputedPayment.rideId,
                type: WalletEntryType.EARNING,
              },
              data: {
                status: WalletEntryStatus.PENDING,
                availableAt: new Date(Date.now() + 30 * 24 * 3600_000),
              },
            });
          }
        }

        // Open a Dispute SupportCase on charge.dispute.created
        if (
          event.type === 'charge.dispute.created' &&
          disputedPayment.ride &&
          ((this.prisma.supportCase as any)?.create ||
            (this.prisma as any).dispute?.create)
        ) {
          const ride = disputedPayment.ride;
          const passengerUser = await this.prisma.passengerProfile
            ?.findUnique?.({
              where: { id: ride.passengerId },
              select: { userId: true },
            })
            .catch(() => null);
          if (passengerUser?.userId) {
            await (this.prisma as any).dispute
              ?.create?.({
                data: {
                  rideId: ride.id,
                  openedById: passengerUser.userId,
                  reason: `Stripe Dispute: ${rawObj.reason ?? 'chargeback'} (${rawObj.id ?? ''})`,
                  status: 'OPEN',
                },
              })
              .catch(() => null);
            await this.prisma.supportCase
              ?.create?.({
                data: {
                  title: `Stripe Chargeback / Dispute (${rawObj.reason ?? 'dispute'})`,
                  type: SupportCaseType.DISPUTE,
                  status: SupportCaseStatus.OPEN,
                  createdById: passengerUser.userId,
                  passengerProfileId: ride.passengerId,
                  driverProfileId: ride.assignedDriverId ?? null,
                  rideId: ride.id,
                  paymentId: disputedPayment.id,
                  slaDueAt: new Date(Date.now() + 12 * 3600_000),
                },
              })
              .catch(() => null);
          }
        }
      }

      await this.prisma.webhookEvent.update({
        where: {
          provider_eventId: {
            provider: event.provider,
            eventId: event.eventId,
          },
        },
        data: { processedAt: new Date() },
      });
      return { ok: true, handled: event.type };
    }

    // Handle Stripe Refund webhook events (charge.refunded, refund.updated, refund.failed)
    if (
      event.type === 'charge.refunded' ||
      event.type === 'refund.updated' ||
      event.type === 'refund.failed'
    ) {
      const rawObj = (event.raw as any)?.data?.object ?? {};
      const piId = rawObj.payment_intent
        ? String(rawObj.payment_intent)
        : event.paymentRef;
      const refundedPayment = piId
        ? await this.prisma.payment.findFirst({ where: { providerRef: piId } })
        : null;
      if (refundedPayment) {
        if (event.type === 'refund.failed') {
          if (rawObj.id && (this.prisma.refund as any)?.updateMany) {
            await this.prisma.refund.updateMany({
              where: { gatewayRefundId: String(rawObj.id) },
              data: { status: 'failed' },
            });
          }
        } else {
          const amountRefundedCents = Number(
            rawObj.amount_refunded ?? rawObj.amount ?? 0,
          );
          const amountRefunded = round2(amountRefundedCents / 100);
          const totalAmount = Number(refundedPayment.amount);
          const isFull = amountRefunded >= totalAmount - 0.01;
          await this.prisma.payment.update({
            where: { id: refundedPayment.id },
            data: {
              status: isFull ? 'refunded' : 'partially_refunded',
              rawWebhookLast: event.raw as Prisma.InputJsonValue,
            },
          });
          if ((this.prisma.rideFinancial as any)?.updateMany) {
            await this.prisma.rideFinancial.updateMany({
              where: { rideId: refundedPayment.rideId },
              data: {
                refundAmount: amountRefunded,
                refundedAt: new Date(),
              },
            });
          }
        }
      }
      await this.prisma.webhookEvent.update({
        where: {
          provider_eventId: {
            provider: event.provider,
            eventId: event.eventId,
          },
        },
        data: { processedAt: new Date() },
      });
      return { ok: true, handled: event.type };
    }

    const paymentRef = event.paymentRef;
    if (!paymentRef) {
      throw new BadRequestException('paymentRef required');
    }
    const payment = await this.prisma.payment.findFirst({
      where: { providerRef: paymentRef },
    });
    if (!payment) throw new NotFoundException('Payment not found');

    // Non-terminal Stripe events (e.g. payment_intent.created) leave status
    // undefined — never default them to succeeded (that booked unpaid rides).
    if (event.status !== 'succeeded' && event.status !== 'failed') {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          rawWebhookLast: event.raw as Prisma.InputJsonValue,
        },
      });
      await this.prisma.webhookEvent.update({
        where: {
          provider_eventId: {
            provider: event.provider,
            eventId: event.eventId,
          },
        },
        data: { processedAt: new Date() },
      });
      return { ok: true, ignored: event.type ?? 'unknown' };
    }

    await this.prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: event.status,
        rawWebhookLast: event.raw as Prisma.InputJsonValue,
      },
    });

    const metaType = (payment.metaJson as Record<string, unknown> | null)?.type;
    const isTip = metaType === 'TIP';
    const isLostItemFee = metaType === 'LOST_ITEM_FEE';
    if (event.status === 'succeeded') {
      if (isTip) {
        await this.finalizeTipPayment(payment.id);
      } else if (isLostItemFee) {
        if ((this.prisma.driverWalletEntry as any)?.updateMany) {
          await this.prisma.driverWalletEntry.updateMany({
            where: {
              type: WalletEntryType.ADJUSTMENT,
              description: { contains: shortIdFrom(payment.rideId) },
              status: WalletEntryStatus.PENDING,
            },
            data: {
              status: WalletEntryStatus.POSTED,
              availableAt: null,
            },
          });
        }
      } else {
        const meta =
          (
            event.raw as {
              data?: { object?: { metadata?: Record<string, string> } };
            }
          )?.data?.object?.metadata ?? {};
        await this.restoreReservationAfterSucceededPayment({
          rideId: payment.rideId,
          paymentId: payment.id,
          offerId:
            meta.offerId ?? this.offerIdFromIdempotency(payment.idempotencyKey),
        });
        await this.markBooked(payment.rideId, payment.id, undefined);
      }
    } else if (event.status === 'failed' && !isTip && !isLostItemFee) {
      // Do not leave the ride stuck — release reservation so passenger can retry.
      await this.releasePaymentReservation(
        payment.rideId,
        'payment_failed',
        RideStatus.OFFER_SELECTION,
      );
    }

    await this.prisma.webhookEvent.update({
      where: {
        provider_eventId: { provider: event.provider, eventId: event.eventId },
      },
      data: { processedAt: new Date() },
    });

    return { ok: true };
  }

  async expireDueEntities() {
    // Offers expire independently — never propagates to ride.status
    const expiredOffers = await this.prisma.offer.updateMany({
      where: { status: OfferStatus.ACTIVE, expiresAt: { lt: new Date() } },
      data: { status: OfferStatus.EXPIRED, expiredAt: new Date() },
    });
    if (expiredOffers.count > 0) {
      // If a ride is in OFFER_SELECTION but all active offers have expired,
      // revert it back to WAITING_FOR_OFFERS so clients accurately reflect the state.
      const openSelectionRides = await this.prisma.ride.findMany({
        where: {
          status: RideStatus.OFFER_SELECTION,
        },
        select: {
          id: true,
          offers: {
            where: {
              status: { in: [OfferStatus.ACTIVE, OfferStatus.SELECTED] },
            },
            select: { id: true },
          },
        },
        take: 100,
      });
      for (const r of openSelectionRides) {
        if (r.offers.length === 0) {
          await this.lifecycle.transition({
            rideId: r.id,
            from: RideStatus.OFFER_SELECTION,
            to: RideStatus.WAITING_FOR_OFFERS,
            actorType: 'system',
            payload: { reason: 'all_offers_expired' },
          });
        }
      }
    }

    const expiredRequests = await this.lifecycle.expireUnfulfilledRequests();
    const pay = await this.lifecycle.handlePaymentWindowTimeouts();
    const overdueBookings =
      await this.lifecycle.detectAndNotifyOverdueBookings();
    const enquiryDiscountsActivated =
      (await this.lifecycle.processExpiringEnquiryDiscounts?.()) ?? 0;
    const scheduledRemindersSent =
      await this.notifyUpcomingScheduledRides().catch((err) => {
        this.logger.debug(
          `Scheduled ride notifications check failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return 0;
      });

    return {
      expiredOffers: expiredOffers.count,
      expiredRequests,
      expiredPayments: pay.expiredPayments,
      reopenedPayments: pay.reopenedPayments,
      overdueBookings,
      enquiryDiscountsActivated,
      scheduledRemindersSent,
    };
  }

  /**
   * Notifies drivers when their scheduled ride reaches its en-route activation window.
   * Uses event deduplication on NotificationsService to send only once per ride.
   */
  async notifyUpcomingScheduledRides(): Promise<number> {
    const now = new Date();
    // Scan BOOKED rides scheduled within the next 2 hours
    const windowEnd = new Date(now.getTime() + 120 * 60_000);
    const scheduledRides = await this.prisma.ride.findMany({
      where: {
        status: RideStatus.BOOKED,
        assignedDriverId: { not: null },
        pickupAt: {
          gte: new Date(now.getTime() - 15 * 60_000), // Up to 15m past due
          lte: windowEnd,
        },
      },
      include: {
        passenger: true,
      },
      take: 50,
    });

    let sent = 0;
    for (const ride of scheduledRides) {
      if (!ride.assignedDriverId) continue;
      const driver = await this.prisma.driverProfile.findUnique({
        where: { id: ride.assignedDriverId },
        include: { user: true },
      });
      if (!driver?.user) continue;

      try {
        let driverCoords: { lat: number; lng: number } | null = null;
        if (this.locationStore) {
          const cached = await this.locationStore.getRideDriver(ride.id);
          if (cached && cached.lat != null && cached.lng != null) {
            driverCoords = { lat: cached.lat, lng: cached.lng };
          }
        }

        const eligibility = await computeEnRouteEligibility(
          {
            pickupAt: ride.pickupAt,
            createdAt: ride.createdAt,
            fromLat: ride.fromLat,
            fromLng: ride.fromLng,
          },
          {
            now,
            driverCoords,
            maps: this.maps,
          },
        );

        if (eligibility.canGoEnRoute) {
          const pickupTime = formatTimeFriendly(ride.pickupAt);
          const passengerName = ride.passenger?.fullName || 'Passenger';
          const res = await this.notifications.sendToUser({
            userId: driver.user.id,
            targetRole: UserRole.DRIVER,
            title: 'Scheduled Ride Ready',
            body: `Time to head out! Your scheduled pickup for ${passengerName} is at ${pickupTime}. Tap to start en route.`,
            templateKey: 'driver_scheduled_enroute_ready',
            eventId: `driver_enroute_ready_${ride.id}`,
            data: {
              rideId: ride.id,
              type: 'scheduled_ride_ready',
            },
          });
          if (res?.sent) sent++;
        }
      } catch (err) {
        this.logger.debug(
          `Failed sending en-route reminder for ride ${ride.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return sent;
  }

  // ---------- helpers ----------

  private async markBooked(
    rideId: string,
    paymentId: string,
    actorId?: string,
  ) {
    const ride = await this.prisma.ride.findUnique({
      where: { id: rideId },
      include: {
        passenger: true,
        selectedOffer: { include: { driver: true } },
        offers: {
          where: { status: { in: [OfferStatus.ACTIVE, OfferStatus.SELECTED] } },
          select: { id: true, driverId: true, status: true },
        },
      },
    });
    if (!ride) return;
    if (ride.status === RideStatus.BOOKED) return;
    if (ride.status !== RideStatus.PAYMENT_PENDING) {
      throw new BadRequestException(
        `Cannot book from ${ride.status} for payment ${paymentId}`,
      );
    }
    if (!ride.selectedOfferId) {
      throw new BadRequestException('No selected offer to book');
    }

    const now = new Date();
    const booked = await this.prisma.$transaction(async (tx) => {
      const pinFallback =
        ride.startPin ?? String(Math.floor(1000 + Math.random() * 9000));
      const rideLock = await tx.ride.updateMany({
        where: { id: rideId, status: RideStatus.PAYMENT_PENDING },
        data: {
          status: RideStatus.BOOKED,
          paymentExpiresAt: null,
          startPin: pinFallback,
        },
      });
      if (rideLock.count !== 1) {
        return false;
      }

      // Winning offer stays SELECTED (accepted). Close all other open offers.
      await tx.offer.updateMany({
        where: {
          rideId,
          id: { not: ride.selectedOfferId! },
          status: {
            in: [OfferStatus.ACTIVE, OfferStatus.SELECTED],
          },
        },
        data: {
          status: OfferStatus.REJECTED,
          rejectedAt: now,
        },
      });

      await tx.rideEvent.create({
        data: {
          rideId,
          fromStatus: RideStatus.PAYMENT_PENDING,
          toStatus: RideStatus.BOOKED,
          actorType: actorId ? 'passenger' : 'system',
          actorId,
          payload: {
            paymentId,
            action: 'payment_succeeded',
            offerId: ride.selectedOfferId,
          },
        },
      });
      await tx.offerHistory.create({
        data: {
          offerId: ride.selectedOfferId!,
          rideId,
          driverId: ride.selectedOffer!.driverId,
          action: 'ACCEPTED',
          afterJson: { paymentId, status: 'BOOKED' },
          actorId: actorId ?? undefined,
        },
      });
      await this.recordRideFinancial(rideId, {
        tx,
        paymentId,
      });
      return true;
    });

    if (!booked) {
      const again = await this.prisma.ride.findUnique({
        where: { id: rideId },
        select: { status: true },
      });
      if (again?.status === RideStatus.BOOKED) return;
      throw new BadRequestException(
        `Cannot book from ${again?.status ?? 'unknown'} for payment ${paymentId}`,
      );
    }

    const bookingData = {
      bookingId: rideId,
      rideId,
      offerId: ride.selectedOfferId,
      type: 'ride.booked',
      deepLink: `/booking-confirmed/${rideId}`,
    };
    void this.notifications.notifyRideStatus({
      userIds: [ride.passenger.userId],
      rideId,
      status: RideStatus.BOOKED,
      title: 'Booking confirmed',
      body: `Your transfer from ${ride.fromLabel} is confirmed.`,
      targetRole: ['PASSENGER', 'PASSENGER_WEB'],
      data: bookingData,
    });

    const user = await this.prisma.user.findUnique({
      where: { id: ride.passenger.userId },
    });
    if (user?.email) {
      const financial = await this.prisma.rideFinancial.findUnique({
        where: { rideId },
      });
      const fare = financial
        ? `${financial.rideFare} ${financial.currency}`
        : 'TBD';
      const whenStr =
        ride.pickupAt instanceof Date
          ? ride.pickupAt.toISOString()
          : String(ride.pickupAt);
      void this.emailEvents?.sendRideScheduled(
        ride.passenger.userId,
        user.email,
        ride.id.slice(0, 8).toUpperCase(),
        whenStr,
        ride.fromLabel,
        ride.toLabel || '',
        fare,
      );
    }

    const driverUserId = ride.selectedOffer?.driver.userId;
    if (driverUserId) {
      const pickupLabel = ride.fromLabel;
      const when =
        ride.pickupAt instanceof Date
          ? ride.pickupAt.toISOString()
          : String(ride.pickupAt);
      void this.notifications.notifyRideStatus({
        userIds: [driverUserId],
        rideId,
        status: RideStatus.BOOKED,
        title: 'Your offer has been accepted',
        body: `Pickup at ${pickupLabel} · ${when}`,
        targetRole: 'DRIVER',
        data: bookingData,
      });
    }

    // Notify losing drivers only after payment confirms the booking.
    for (const o of ride.offers) {
      if (o.id === ride.selectedOfferId) continue;
      const d = await this.prisma.driverProfile.findUnique({
        where: { id: o.driverId },
        select: { userId: true },
      });
      if (d) {
        void this.notifications.notifyRideStatus({
          userIds: [d.userId],
          rideId,
          status: 'OFFER_NOT_SELECTED',
          title: 'Offer not selected',
          body: 'Another offer was booked for this request.',
          targetRole: 'DRIVER',
          data: { rideId, offerId: o.id, type: 'OFFER_NOT_SELECTED' },
        });
      }
    }

    this.tracking?.emitRideEvent(rideId, {
      type: 'ride.booked',
      rideId,
      offerId: ride.selectedOfferId,
      status: RideStatus.BOOKED,
      paymentId,
    });
    this.tracking?.emitToPassengers(
      [ride.passenger.userId],
      'ride.status.changed',
      {
        rideId,
        status: RideStatus.BOOKED,
        offerId: ride.selectedOfferId,
      },
    );
    if (driverUserId) {
      this.tracking?.emitToDrivers([driverUserId], 'ride.status.changed', {
        rideId,
        status: RideStatus.BOOKED,
        offerId: ride.selectedOfferId,
      });
    }
  }

  /**
   * Records or updates RideFinancial breakdown for marketplace rides.
   */
  async recordRideFinancial(
    rideId: string,
    opts?: {
      tx?: Prisma.TransactionClient;
      paymentId?: string;
      paymentRef?: string;
      priceSnapshot?: Record<string, unknown>;
    },
  ) {
    const client = opts?.tx || this.prisma;
    const ride = await client.ride.findUnique({
      where: { id: rideId },
    });
    if (!ride) return null;

    const driverOfferSnap =
      (ride as any).selectedOffer &&
      typeof (ride as any).selectedOffer.priceSnapshot === 'object'
        ? ((ride as any).selectedOffer.priceSnapshot as Record<string, unknown>)
        : null;
    const snap =
      opts?.priceSnapshot ??
      driverOfferSnap ??
      (ride.priceSnapshot && typeof ride.priceSnapshot === 'object'
        ? (ride.priceSnapshot as Record<string, unknown>)
        : {});

    const rawFare =
      snap.subtotal ??
      snap.bidAmount ??
      (snap.driverEarning != null && snap.driverCommission != null
        ? Number(snap.driverEarning) + Number(snap.driverCommission)
        : snap.driverEarning != null && snap.platformFee != null
          ? Number(snap.driverEarning) + Number(snap.platformFee)
          : (snap.driverEarning ?? 0));
    const rideFare =
      typeof rawFare === 'number'
        ? rawFare
        : parseFloat(String(rawFare) || '0');

    const rawFee =
      snap.platformFee ??
      snap.marketplaceFee ??
      parseFloat((rideFare * 0.2).toFixed(2));
    const marketplaceFee =
      typeof rawFee === 'number' ? rawFee : parseFloat(String(rawFee) || '0');

    const rawTax = snap.taxAmount ?? 0;
    const taxes =
      typeof rawTax === 'number' ? rawTax : parseFloat(String(rawTax) || '0');

    const rawTip = snap.tipAmount ?? snap.tip ?? 0;
    const tipAmount =
      typeof rawTip === 'number' ? rawTip : parseFloat(String(rawTip) || '0');

    const rawReturnPrice =
      snap.returnPrice ?? (ride as any).selectedOffer?.returnPrice ?? 0;
    const returnPrice =
      typeof rawReturnPrice === 'number'
        ? rawReturnPrice
        : parseFloat(String(rawReturnPrice) || '0');
    const rawReturnDiscount =
      snap.returnDiscountAmount ??
      (returnPrice > 0 ? parseFloat((returnPrice * 0.15).toFixed(2)) : 0);
    const returnDiscountAmount =
      typeof rawReturnDiscount === 'number'
        ? rawReturnDiscount
        : parseFloat(String(rawReturnDiscount) || '0');

    const rawEnquiryDiscount =
      snap.enquiryDiscountAmount ??
      (Number(snap.enquiryDiscountPct ?? 0) > 0
        ? parseFloat(
            (rideFare * (Number(snap.enquiryDiscountPct) / 100)).toFixed(2),
          )
        : 0);
    const enquiryDiscountAmount =
      typeof rawEnquiryDiscount === 'number'
        ? rawEnquiryDiscount
        : parseFloat(String(rawEnquiryDiscount) || '0');

    const totalDiscountAmount = parseFloat(
      (
        returnDiscountAmount +
        enquiryDiscountAmount +
        frozenPromoDiscount(snap)
      ).toFixed(2),
    );

    const expectedTotal = parseFloat(
      Math.max(
        0,
        rideFare + marketplaceFee + taxes + tipAmount - totalDiscountAmount,
      ).toFixed(2),
    );
    const rawTotal = snap.passengerTotal;
    const parsedRawTotal =
      typeof rawTotal === 'number'
        ? rawTotal
        : parseFloat(String(rawTotal) || '0');
    const passengerTotalCharged =
      totalDiscountAmount > 0
        ? expectedTotal
        : parsedRawTotal >= expectedTotal
          ? parsedRawTotal
          : expectedTotal;

    const driverCommission = frozenCommission(snap, rideFare);
    // Prefer the rule's exact rate; deriving it from rounded cents reads as 15.01%.
    const ruleRate = frozenRate(snap.platformCommissionPct);
    const commissionRate =
      Math.abs(rideFare * ruleRate - driverCommission) < 0.01
        ? ruleRate
        : rideFare > 0
          ? Number((driverCommission / rideFare).toFixed(4))
          : 0;
    const rawDriverEarning =
      snap.driverEarning ?? rideFare - driverCommission + tipAmount;
    const driverNetEarning =
      typeof rawDriverEarning === 'number'
        ? rawDriverEarning
        : parseFloat(String(rawDriverEarning) || '0');

    const canRideGrossRevenue = parseFloat(
      Math.max(
        0,
        marketplaceFee + driverCommission - totalDiscountAmount,
      ).toFixed(2),
    );

    let paymentRef = opts?.paymentRef || null;
    if (!paymentRef) {
      const p = await client.payment.findFirst({
        where: { rideId: ride.id },
        orderBy: { createdAt: 'desc' },
      });
      paymentRef = p?.providerRef || null;
    }
    const transferGroup = `group_${ride.id}`;

    return client.rideFinancial.upsert({
      where: { rideId: ride.id },
      create: {
        rideId: ride.id,
        rideFare: new Prisma.Decimal(rideFare),
        marketplaceFee: new Prisma.Decimal(marketplaceFee),
        passengerTotalCharged: new Prisma.Decimal(passengerTotalCharged),
        driverCommission: new Prisma.Decimal(driverCommission),
        driverCommissionRate: new Prisma.Decimal(commissionRate),
        driverNetEarning: new Prisma.Decimal(driverNetEarning),
        taxes: new Prisma.Decimal(taxes),
        tipAmount: new Prisma.Decimal(tipAmount),
        canRideGrossRevenue: new Prisma.Decimal(canRideGrossRevenue),
        canRideNetRevenue: new Prisma.Decimal(canRideGrossRevenue),
        currency: (ride.currency || 'CAD').toUpperCase(),
        driverPayoutStatus: DriverPayoutStatus.REQUESTED,
        stripeTransferGroup: transferGroup,
        stripePaymentIntentId: paymentRef,
      },
      update: {
        rideFare: new Prisma.Decimal(rideFare),
        marketplaceFee: new Prisma.Decimal(marketplaceFee),
        passengerTotalCharged: new Prisma.Decimal(passengerTotalCharged),
        driverCommission: new Prisma.Decimal(driverCommission),
        driverCommissionRate: new Prisma.Decimal(commissionRate),
        driverNetEarning: new Prisma.Decimal(driverNetEarning),
        taxes: new Prisma.Decimal(taxes),
        tipAmount: new Prisma.Decimal(tipAmount),
        canRideGrossRevenue: new Prisma.Decimal(canRideGrossRevenue),
        ...(paymentRef ? { stripePaymentIntentId: paymentRef } : {}),
      },
    });
  }

  /** Release a payment reservation so competing offers stay bookable. */
  private async releasePaymentReservation(
    rideId: string,
    reason: string,
    toStatus: RideStatus = RideStatus.OFFER_SELECTION,
  ) {
    const ride = await this.prisma.ride.findUnique({
      where: { id: rideId },
      select: {
        id: true,
        status: true,
        selectedOfferId: true,
        offers: {
          where: { status: OfferStatus.SELECTED },
          select: { id: true },
        },
      },
    });
    if (!ride || ride.status !== RideStatus.PAYMENT_PENDING) return false;

    const now = new Date();
    const result = await this.lifecycle.transition({
      rideId,
      from: RideStatus.PAYMENT_PENDING,
      to: toStatus,
      actorType: 'system',
      payload: { reason },
      extraRideData: {
        selectedOfferId: null,
        assignedDriverId: null,
        paymentExpiresAt: null,
      },
    });
    if (!result.ok) return false;

    if (ride.selectedOfferId) {
      await this.prisma.offer.updateMany({
        where: { id: ride.selectedOfferId, status: OfferStatus.SELECTED },
        data: {
          status: OfferStatus.ACTIVE,
          acceptedAt: null,
        },
      });
    } else {
      await this.prisma.offer.updateMany({
        where: { rideId, status: OfferStatus.SELECTED },
        data: {
          status: OfferStatus.ACTIVE,
          acceptedAt: null,
        },
      });
    }

    this.tracking?.emitRideEvent(rideId, {
      type: 'offer.reservation_released',
      rideId,
      reason,
      status: toStatus,
      at: now.toISOString(),
    });
    return true;
  }

  private async setStatus(
    rideId: string,
    from: RideStatus,
    to: RideStatus,
    actorType: string,
    actorId?: string,
    payload?: Record<string, unknown>,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.ride.update({ where: { id: rideId }, data: { status: to } });
      await tx.rideEvent.create({
        data: {
          rideId,
          fromStatus: from,
          toStatus: to,
          actorType,
          actorId,
          payload: (payload ?? {}) as Prisma.InputJsonValue,
        },
      });
    });
  }

  private async transition(
    rideId: string,
    from: RideStatus | null,
    to: RideStatus,
    actorType: string,
    actorId?: string,
    payload?: Record<string, unknown>,
  ) {
    await this.prisma.rideEvent.create({
      data: {
        rideId,
        fromStatus: from ?? undefined,
        toStatus: to,
        actorType,
        actorId,
        payload: (payload ?? {}) as Prisma.InputJsonValue,
      },
    });
  }

  private async requirePassenger(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { passengerProfile: true },
    });
    if (!user || !user.passengerProfile) {
      throw new ForbiddenException('Passenger account required');
    }
    if (user.isSuspended) throw new ForbiddenException('Account suspended');
    if (!user.phoneVerifiedAt) {
      throw new ForbiddenException('Phone verification required');
    }
    return user.passengerProfile;
  }

  private async isTestWebhookTarget(event: {
    paymentRef?: string;
    raw: unknown;
  }) {
    const object = (event.raw as { data?: { object?: { id?: string } } })?.data
      ?.object;
    if (object?.id?.startsWith('acct_')) {
      const driver = await this.prisma.driverProfile.findFirst({
        where: {
          stripeAccountId: object.id,
          user: { isTestAccount: true },
        },
        select: { id: true },
      });
      return Boolean(driver);
    }
    if (!event.paymentRef) return false;
    const payment = await this.prisma.payment.findFirst({
      where: { providerRef: event.paymentRef, ride: { isTest: true } },
      select: { id: true },
    });
    return Boolean(payment);
  }

  private async assertSameMode(userId: string, rideId: string) {
    const [user, ride] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { isTestAccount: true },
      }),
      this.prisma.ride.findUnique({
        where: { id: rideId },
        select: { isTest: true },
      }),
    ]);
    if ((user?.isTestAccount === true) !== (ride?.isTest === true)) {
      throw new NotFoundException('Request not available');
    }
  }

  private async requireActivatedDriver(
    userId: string,
    options?: { requirePayouts?: boolean },
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { driverProfile: true },
    });
    if (!user || !user.driverProfile) {
      throw new ForbiddenException('Driver account required');
    }
    if (user.isSuspended) throw new ForbiddenException('Account suspended');
    if (
      !user.driverProfile.isActivated ||
      user.driverProfile.approvalStatus !== DriverApprovalStatus.APPROVED
    ) {
      const isHold =
        user.driverProfile.approvalStatus === DriverApprovalStatus.IN_REVIEW ||
        user.driverProfile.approvalStatus === DriverApprovalStatus.PENDING_KYC;
      throw new ForbiddenException(
        isHold
          ? 'Your driver profile is currently on hold while your documents are under review. You cannot submit offers to passengers until verified.'
          : 'Driver not activated',
      );
    }
    const pendingDoc = await this.prisma.driverDocument.findFirst({
      where: {
        driverId: user.driverProfile.id,
        lifecycleStatus: DocumentLifecycleStatus.CURRENT,
        status: DocumentReviewStatus.PENDING,
      },
    });
    if (pendingDoc) {
      throw new ForbiddenException(
        `Your driver profile is currently on hold while your document (${pendingDoc.docType}) is under review. You cannot submit offers until it is approved.`,
      );
    }
    const actionRequiredDoc = await this.prisma.driverDocument.findFirst({
      where: {
        driverId: user.driverProfile.id,
        lifecycleStatus: DocumentLifecycleStatus.CURRENT,
        status: {
          in: [
            DocumentReviewStatus.NEEDS_RESUBMISSION,
            DocumentReviewStatus.REJECTED,
          ],
        },
      },
    });
    if (actionRequiredDoc) {
      throw new ForbiddenException(
        `Document review requested a new upload for ${actionRequiredDoc.docType}. Please re-upload the requested documents before submitting offers.`,
      );
    }
    const expiredDoc = await this.prisma.driverDocument.findFirst({
      where: {
        driverId: user.driverProfile.id,
        lifecycleStatus: DocumentLifecycleStatus.CURRENT,
        expiresAt: { lt: new Date() },
      },
    });
    if (expiredDoc) {
      throw new ForbiddenException(
        `Cannot accept rides or make offers: your ${expiredDoc.docType} has expired. Please upload an updated document for verification.`,
      );
    }
    const requirePayouts = options?.requirePayouts ?? true;
    if (requirePayouts) {
      if (
        this.stripeConnect?.isConfigured?.() ||
        user.driverProfile.stripeAccountId
      ) {
        if (
          !user.driverProfile.stripeAccountId ||
          !user.driverProfile.stripePayoutsEnabled ||
          user.driverProfile.stripeAccountStatus !== 'ACTIVE'
        ) {
          throw new ForbiddenException(
            'Complete your Stripe Connect payout verification before submitting ride offers or accepting bookings.',
          );
        }
      }
    }
    return user.driverProfile;
  }

  private async serializeRide(
    ride: Record<string, unknown>,
    opts?: {
      includeEvents?: boolean;
      enrichOffers?: boolean;
      showPin?: boolean;
      actorUserId?: string;
      isAdmin?: boolean;
      /** Class of the viewing driver's vehicle, to show that vehicle's limits. */
      driverVehicleClass?: string | null;
    },
  ) {
    const snap = ride.priceSnapshot
      ? guidanceForVehicle(
          ride.priceSnapshot as PriceSnapshot,
          opts?.driverVehicleClass,
        )
      : null;
    const status = ride.status as RideStatus;
    const offerRows = Array.isArray(ride.offers)
      ? (ride.offers as Array<Record<string, unknown>>)
      : [];
    // Passengers only see bookable offers — withdrawn/expired/superseded stay hidden.
    const preferredClasses = Array.isArray(ride.vehicleClassIds)
      ? (ride.vehicleClassIds as string[])
      : [];
    const visibleOfferRows = (
      opts?.enrichOffers
        ? offerRows.filter((o) => {
            const status = String(o.status ?? '');
            return (
              status === OfferStatus.ACTIVE || status === OfferStatus.SELECTED
            );
          })
        : offerRows
    ).map((o) => {
      const vehClass =
        (o.vehicle as { vehicleClass?: string } | null | undefined)
          ?.vehicleClass ??
        (o.priceSnapshot as { vehicleClass?: string } | null | undefined)
          ?.vehicleClass;
      return {
        ...o,
        matchesVehiclePreference: this.matchesVehiclePreference(
          vehClass,
          preferredClasses,
        ),
        priceSnapshot:
          this.resolveOfferSnapshotForRide(ride, o) ?? o.priceSnapshot,
      };
    });
    const offers = opts?.enrichOffers
      ? await Promise.all(
          visibleOfferRows.map((o) => this.serializeOfferForPassenger(o)),
        )
      : visibleOfferRows.map((o) => this.serializeOffer(o));
    const selectedOfferRaw = ride.selectedOffer
      ? {
          ...(ride.selectedOffer as Record<string, unknown>),
          priceSnapshot:
            this.resolveOfferSnapshotForRide(
              ride,
              ride.selectedOffer as Record<string, unknown>,
            ) ?? (ride.selectedOffer as Record<string, unknown>).priceSnapshot,
        }
      : null;
    const selectedOffer = selectedOfferRaw
      ? opts?.enrichOffers
        ? await this.serializeOfferForPassenger(selectedOfferRaw)
        : this.serializeOffer(selectedOfferRaw)
      : null;
    const isTerminal = (
      [
        RideStatus.COMPLETED,
        RideStatus.PASSENGER_CANCELLED,
        RideStatus.DRIVER_CANCELLED,
        RideStatus.ADMIN_CANCELLED,
        RideStatus.NO_SHOW,
        RideStatus.EXPIRED,
        RideStatus.PAYMENT_FAILED,
      ] as RideStatus[]
    ).includes(status);
    const isCompleted = status === RideStatus.COMPLETED;
    const offerObj = selectedOffer as Record<string, unknown> | null;
    const supportCases = Array.isArray(ride.supportCases)
      ? (ride.supportCases as Array<{
          id: string;
          title: string;
          status: string;
          createdById?: string | null;
          createdAt: Date;
          updatedAt?: Date;
          notes?: Array<{ id: string; body: string; createdAt: Date }>;
        }>)
      : [];
    const lostItemCase = supportCases.find(
      (c) => c.title === 'Lost item inquiry',
    );
    const hasLostItemRequest = !!lostItemCase;
    const isVisibleSupportCaseForActor = (c: { createdById?: string | null }) =>
      Boolean(
        opts?.isAdmin ||
        (opts?.actorUserId && c.createdById === opts.actorUserId),
      );
    const reportCase = supportCases.find(
      (c) =>
        isVisibleSupportCaseForActor(c) &&
        (c.title?.startsWith('Ride report') ||
          (c as unknown as { type?: string }).type ===
            SupportCaseType.DISPUTE ||
          (c as unknown as { type?: string }).type === SupportCaseType.SAFETY),
    );
    const hasReportedRide = !!reportCase;
    const activeSupportCase = supportCases.find(
      (c) =>
        isVisibleSupportCaseForActor(c) &&
        c.title !== 'Lost item inquiry' &&
        c.status !== SupportCaseStatus.RESOLVED,
    );
    const hasActiveSupport = !!activeSupportCase;
    const id = String(ride.id ?? '');
    const snapObj = snap as Record<string, unknown> | null | undefined;
    const computedPin =
      (ride.startPin as string | null | undefined) ??
      (snapObj?.startPin as string | undefined) ??
      (ride.selectedOfferId
        ? String(
            1000 +
              Math.abs(
                id
                  .split('')
                  .reduce(
                    (acc, char) => (acc << 5) - acc + char.charCodeAt(0),
                    0,
                  ) % 9000,
              ),
          )
        : null);
    const showPin = opts?.showPin ?? (opts?.enrichOffers ? true : false);
    const startPin = showPin ? computedPin : null;

    const base = {
      id: ride.id,
      shortId: shortIdFrom(id),
      status: ride.status,
      startPin,
      serviceType: ride.serviceType,
      fromLabel: ride.fromLabel,
      toLabel: ride.toLabel,
      fromLat: ride.fromLat,
      fromLng: ride.fromLng,
      toLat: ride.toLat,
      toLng: ride.toLng,
      pickupAt: ride.pickupAt,
      returnAt: ride.returnAt,
      isRoundTrip: Boolean(ride.isRoundTrip || ride.returnAt),
      pickupWaitMin: ride.pickupWaitMin,
      returnWaitMin: ride.returnWaitMin,
      vehicleClassIds: ride.vehicleClassIds,
      preferredVehicleClasses: ride.vehicleClassIds ?? [],
      adults: ride.adults,
      childSeatsJson: ride.childSeatsJson,
      flight: ride.flight,
      returnFlight: ride.returnFlight,
      signage: isTerminal ? null : ride.signage,
      comment: isTerminal ? null : ride.comment,
      requiredOptions: ride.requiredOptions ?? [],
      currency: ride.currency,
      priceSnapshot: snap,
      tipAmount: (snapObj?.tip ?? snapObj?.tipAmount ?? null) as number | null,
      pricingGuidance: snap
        ? {
            guidanceAmount: snap.guidanceAmount,
            minBid: snap.minBid,
            maxBid: snap.maxBid,
            platformCommissionPct: snap.platformCommissionPct,
            distanceKm: snap.distanceKm,
            durationMin: snap.durationMin,
            isRoundTrip:
              snap.isRoundTrip ??
              ride.isRoundTrip ??
              Boolean(ride.returnAt) ??
              false,
            legs: snap.legs ?? (ride.isRoundTrip || ride.returnAt ? 2 : 1),
            ...(opts?.driverVehicleClass && {
              byVehicleClass: limitsByVehicleClass(
                ride.priceSnapshot as PriceSnapshot,
              ),
            }),
          }
        : null,
      selectedOfferId: ride.selectedOfferId,
      assignedDriverId: ride.assignedDriverId,
      originalDriverId: (ride.originalDriverId as string | null) ?? null,
      originalDriver:
        ride.originalDriver && !isTerminal
          ? {
              id: (ride.originalDriver as Record<string, unknown>).id,
              fullName: (ride.originalDriver as Record<string, unknown>)
                .fullName,
              avatarStorageKey:
                (ride.originalDriver as Record<string, unknown>)
                  .avatarStorageKey ?? null,
              phoneE164:
                (
                  (ride.originalDriver as Record<string, unknown>).user as
                    { phoneE164?: string } | undefined
                )?.phoneE164 ?? null,
            }
          : null,
      requestExpiresAt: ride.requestExpiresAt,
      paymentExpiresAt: ride.paymentExpiresAt,
      viewCount: Number(ride.viewCount ?? 0),
      offerCount: visibleOfferRows.length,
      createdAt: ride.createdAt,
      updatedAt: ride.updatedAt,
      ...serializeLifecycleFlags({
        status,
        pickupAt: ride.pickupAt as Date,
        requestExpiresAt: ride.requestExpiresAt as Date | null | undefined,
        paymentExpiresAt: ride.paymentExpiresAt as Date | null | undefined,
      }),
      flags: {
        isWaitingForOffers: status === RideStatus.WAITING_FOR_OFFERS,
        isOfferSelection: status === RideStatus.OFFER_SELECTION,
        isPaymentPending: status === RideStatus.PAYMENT_PENDING,
        isBooked: status === RideStatus.BOOKED,
        isInProgress: (
          [
            RideStatus.DRIVER_EN_ROUTE,
            RideStatus.DRIVER_ARRIVED,
            RideStatus.TRIP_STARTED,
            RideStatus.IN_PROGRESS,
          ] as RideStatus[]
        ).includes(status),
        isCompleted: status === RideStatus.COMPLETED,
        isCancelled: (
          [
            RideStatus.PASSENGER_CANCELLED,
            RideStatus.DRIVER_CANCELLED,
            RideStatus.ADMIN_CANCELLED,
          ] as RideStatus[]
        ).includes(status),
        isExpired: status === RideStatus.EXPIRED,
        isOverdue: isOverdueBooking(
          { status, pickupAt: ride.pickupAt as Date },
          new Date(),
          this.lifecycle?.getConfig ? this.lifecycle.getConfig() : undefined,
        ),
      },

      isChatLocked: isTerminal,
      scheduledPickupAt: ride.pickupAt,
      offers,
      selectedOffer:
        isTerminal && offerObj
          ? {
              ...offerObj,
              driver: offerObj.driver
                ? {
                    ...(offerObj.driver as Record<string, unknown>),
                    fullName: null,
                  }
                : null,
              presentation: offerObj.presentation
                ? {
                    ...(offerObj.presentation as Record<string, unknown>),
                    driverName: null,
                  }
                : offerObj.presentation,
              vehicle: offerObj.vehicle
                ? {
                    ...(offerObj.vehicle as Record<string, unknown>),
                    licensePlate: null,
                    plate: null,
                  }
                : null,
              plate: null,
            }
          : selectedOffer,
      payments: ride.payments,
      passenger: isTerminal
        ? ride.passenger
          ? {
              ...(ride.passenger as Record<string, unknown>),
              fullName: null,
            }
          : null
        : ride.passenger,
      hasLostItemRequest,
      hasReportedRide,
      hasActiveSupport,
      lostItemCase: lostItemCase
        ? {
            id: lostItemCase.id,
            status: lostItemCase.status,
            createdAt: lostItemCase.createdAt,
          }
        : null,
      lostItem: this.extractLostItemDetails(supportCases),
    };
    if (opts?.includeEvents) {
      const rawEvents = Array.isArray(ride.events)
        ? (ride.events as Array<Record<string, unknown>>)
        : [];
      const visibleEvents = opts?.isAdmin
        ? rawEvents
        : rawEvents.filter((ev) => {
            const payload = ev.payload as
              Record<string, unknown> | null | undefined;
            const action = payload?.action;
            if (action === 'ride_reported') {
              return (
                opts?.actorUserId != null && ev.actorId === opts.actorUserId
              );
            }
            if (action === 'change_request') {
              const reqType = payload?.type;
              if (
                reqType === 'BILLING_HELP' ||
                reqType === 'REFUND_REQUEST' ||
                reqType === 'CURRENT_RIDE_HELP'
              ) {
                return (
                  opts?.actorUserId != null && ev.actorId === opts.actorUserId
                );
              }
            }
            return true;
          });
      return { ...base, events: visibleEvents };
    }
    return base;
  }

  private serializeOffer(offer: Record<string, unknown>) {
    const snap = offer.priceSnapshot as PriceSnapshot | undefined;
    return {
      id: offer.id,
      rideId: offer.rideId,
      driverId: offer.driverId,
      vehicleId: offer.vehicleId ?? null,
      vehicle: offer.vehicle ?? null,
      driver: offer.driver ?? null,
      outboundPrice:
        offer.outboundPrice != null
          ? Number(offer.outboundPrice)
          : Number(offer.bidAmount),
      returnPrice: offer.returnPrice != null ? Number(offer.returnPrice) : null,
      bidAmount: Number(offer.bidAmount),
      currency: offer.currency,
      selectedOptions: offer.selectedOptions ?? [],
      validForSeconds: offer.validForSeconds,
      status: offer.status,
      expiresAt: offer.expiresAt,
      version: offer.version ?? 1,
      supersedesOfferId: offer.supersedesOfferId ?? null,
      matchesVehiclePreference:
        typeof offer.matchesVehiclePreference === 'boolean'
          ? offer.matchesVehiclePreference
          : true,
      priceSnapshot: offer.priceSnapshot,
      commission: snap
        ? {
            platformCommissionPct: snap.platformCommissionPct,
            platformFee: snap.platformFee,
            driverEarning: snap.driverEarning,
            passengerTotal: snap.passengerTotal,
            originalPassengerTotal: snap.originalPassengerTotal,
            promoDiscount: snap.promoDiscount,
            returnDiscountPct: snap.returnDiscountPct,
            returnDiscountAmount: snap.returnDiscountAmount,
            discountedReturnPrice: snap.discountedReturnPrice,
            enquiryDiscountPct: snap.enquiryDiscountPct,
            enquiryDiscountAmount: snap.enquiryDiscountAmount,
            enquiryDiscountApplied: snap.enquiryDiscountApplied,
            canRideGrossRevenue: snap.canRideGrossRevenue,
            taxAmount: snap.taxAmount,
            priceBand: snap.priceBand,
          }
        : null,
      createdAt: offer.createdAt,
      updatedAt: offer.updatedAt,
      withdrawnAt: offer.withdrawnAt ?? null,
      acceptedAt: offer.acceptedAt ?? null,
      rejectedAt: offer.rejectedAt ?? null,
      expiredAt: offer.expiredAt ?? null,
    };
  }

  /**
   * Resolves the effective offer PriceSnapshot for a ride at time `now`,
   * applying the automatic 5% discount when an unconfirmed ride enquiry has
   * <= 12 hours remaining before expiration, and ensuring already-finalized
   * bookings (that were booked outside the window) or expired enquiries do not
   * receive the discount.
   */
  private resolveOfferSnapshotForRide(
    ride:
      | {
          status?: RideStatus | string | null;
          pickupAt?: Date | string | null;
          requestExpiresAt?: Date | string | null;
          priceSnapshot?: unknown;
        }
      | null
      | undefined,
    offer: Record<string, unknown>,
    now = new Date(),
  ): PriceSnapshot | undefined {
    const rawSnap =
      offer.priceSnapshot && typeof offer.priceSnapshot === 'object'
        ? { ...(offer.priceSnapshot as PriceSnapshot) }
        : undefined;
    if (!rawSnap) return undefined;
    if (!ride || !ride.status || (!ride.pickupAt && !ride.requestExpiresAt)) {
      return rawSnap;
    }

    const status = ride.status as RideStatus;
    const requestExpiresAt =
      ride.requestExpiresAt instanceof Date
        ? ride.requestExpiresAt
        : ride.requestExpiresAt
          ? new Date(ride.requestExpiresAt)
          : null;
    const pickupAt =
      ride.pickupAt instanceof Date
        ? ride.pickupAt
        : ride.pickupAt
          ? new Date(ride.pickupAt)
          : (requestExpiresAt ?? new Date());

    const state = computeEnquiryDiscountState(
      { status, pickupAt, requestExpiresAt },
      now,
      this.lifecycle?.getConfig ? this.lifecycle.getConfig() : undefined,
    );

    const rideSnap =
      ride.priceSnapshot && typeof ride.priceSnapshot === 'object'
        ? (ride.priceSnapshot as Record<string, unknown>)
        : {};
    const appliedAtBooking =
      Boolean(rawSnap.enquiryDiscountApplied) ||
      Boolean(rideSnap.enquiryDiscountApplied);
    const isUnconfirmed = UNCONFIRMED_ENQUIRY_STATUSES.includes(status);

    const ridePrice = round2(
      Number(rawSnap.bidAmount ?? rawSnap.subtotal ?? offer.bidAmount ?? 0),
    );
    const platformFee = round2(ridePrice * 0.2);
    const taxAmount = round2(Number(rawSnap.taxAmount ?? 0));
    const originalPassengerTotal = round2(ridePrice + platformFee + taxAmount);

    const returnPrice = Number(rawSnap.returnPrice ?? offer.returnPrice ?? 0);
    const returnDiscountAmount =
      rawSnap.returnDiscountAmount != null
        ? round2(Number(rawSnap.returnDiscountAmount))
        : returnPrice > 0
          ? round2(returnPrice * 0.15)
          : 0;

    const promoDiscount = frozenPromoDiscount(rawSnap);
    const commission = frozenCommission(rawSnap, ridePrice);

    // 1. Eligible right now (unconfirmed enquiry with <= 12h remaining before expiry)
    //    OR already finalized during the eligible window (appliedAtBooking === true)
    const shouldApplyDiscount =
      state.eligible ||
      (!isUnconfirmed && !state.isExpired && appliedAtBooking);

    if (shouldApplyDiscount && ridePrice > 0) {
      const enquiryDiscountPct = ENQUIRY_DISCOUNT_PCT;
      const enquiryDiscountAmount = round2(
        ridePrice * (enquiryDiscountPct / 100),
      );
      const totalDiscount = round2(
        returnDiscountAmount + enquiryDiscountAmount + promoDiscount,
      );
      return {
        ...rawSnap,
        originalPassengerTotal,
        enquiryDiscountPct,
        enquiryDiscountAmount,
        passengerTotal: round2(
          Math.max(0, originalPassengerTotal - totalDiscount),
        ),
        canRideGrossRevenue: round2(
          Math.max(0, platformFee + commission - totalDiscount),
        ),
      };
    }

    // 2. Otherwise (not yet in 12h window, expired enquiry, or finalized outside the window):
    //    ensure no unapplied 5% discount leaks onto the snapshot.
    if (
      !appliedAtBooking &&
      (rawSnap.enquiryDiscountPct || rawSnap.enquiryDiscountAmount)
    ) {
      return {
        ...rawSnap,
        originalPassengerTotal,
        enquiryDiscountPct: 0,
        enquiryDiscountAmount: 0,
        passengerTotal: round2(
          Math.max(
            0,
            originalPassengerTotal - returnDiscountAmount - promoDiscount,
          ),
        ),
        canRideGrossRevenue: round2(
          Math.max(
            0,
            platformFee + commission - returnDiscountAmount - promoDiscount,
          ),
        ),
      };
    }

    return rawSnap;
  }

  private async serializeOfferForPassenger(offer: Record<string, unknown>) {
    const base = this.serializeOffer(offer);
    try {
      const enriched = await this.presentation.enrichOffer(offer, {
        includeReviews: false,
      });
      return {
        ...base,
        ...enriched,
        vehicleImages: enriched.presentation.images,
        vehicleImageUrl: enriched.presentation.imageUrl,
      };
    } catch {
      return base;
    }
  }

  private serializeVehicle(v: {
    id: string;
    name: string;
    make?: string | null;
    model?: string | null;
    plate: string;
    vehicleClass: string;
    color?: string | null;
    year?: number | null;
    passengerSeats?: number | null;
    luggagePlaces?: number | null;
    amenitiesJson: unknown;
    autocancelBefore?: number;
    autocancelAfter?: number;
    inspectionStatus?: string;
    approvalStatus?: string;
    isActive: boolean;
    isDefault?: boolean;
    updatedAt?: Date;
  }) {
    return {
      id: v.id,
      name: v.name,
      make: v.make ?? null,
      model: v.model ?? null,
      plate: v.plate,
      vehicleClass: v.vehicleClass,
      color: v.color ?? '',
      year: v.year ?? null,
      passengerSeats: v.passengerSeats ?? null,
      luggagePlaces: v.luggagePlaces ?? null,
      amenities: v.amenitiesJson,
      autocancelBefore: v.autocancelBefore ?? 10,
      autocancelAfter: v.autocancelAfter ?? 10,
      inspectionStatus: v.inspectionStatus ?? 'APPROVED',
      approvalStatus: v.approvalStatus ?? 'APPROVED',
      isActive: v.isActive,
      isDefault: v.isDefault ?? false,
      updatedAt: v.updatedAt,
    };
  }

  private resolveRequiredOptions(dto: CreateRideDto): string[] {
    const set = new Set<string>(dto.requiredOptions ?? []);
    if (dto.signage && dto.signage.trim()) set.add('name_sign');
    const seats = dto.childSeatsJson ?? {};
    if (typeof seats === 'object' && seats) {
      const record = seats;
      const convertible = Number(record.convertible ?? record.child ?? 0);
      const infant = Number(record.infant ?? 0);
      const booster = Number(record.booster ?? 0);
      if (convertible > 0 || infant > 0) set.add('child_seat');
      if (booster > 0) set.add('booster_seat');
    }
    return [...set].filter((k) =>
      (OFFER_OPTION_KEYS as readonly string[]).includes(k),
    );
  }

  private resolveOfferPrices(
    ride: { isRoundTrip: boolean; currency: string },
    dto: {
      bidAmount?: number;
      outboundPrice?: number;
      returnPrice?: number | null;
    },
  ): {
    outboundPrice: number;
    returnPrice: number | null;
    bidAmount: number;
  } {
    let outbound = dto.outboundPrice;
    let ret = dto.returnPrice ?? null;
    if (outbound == null && dto.bidAmount != null) {
      if (ride.isRoundTrip) {
        outbound = round2(dto.bidAmount / 2);
        ret = round2(dto.bidAmount - outbound);
      } else {
        outbound = dto.bidAmount;
        ret = null;
      }
    }
    if (outbound == null || outbound <= 0) {
      throw new BadRequestException('outboundPrice (or bidAmount) is required');
    }
    if (ride.isRoundTrip) {
      if (ret == null || ret < 0) {
        throw new BadRequestException(
          'returnPrice is required for round-trip requests',
        );
      }
    } else {
      ret = null;
    }
    const bidAmount = round2(outbound + (ret ?? 0));
    if (bidAmount <= 0) {
      throw new BadRequestException('Offer total must be greater than zero');
    }
    return {
      outboundPrice: round2(outbound),
      returnPrice: ret != null ? round2(ret) : null,
      bidAmount,
    };
  }

  private resolveValiditySeconds(
    requested: number | undefined,
    requestExpiresAt: Date | null | undefined,
  ): number {
    const seconds = requested ?? DEFAULT_OFFER_VALIDITY_SECONDS;
    if (!isAllowedOfferValidity(seconds) && requested != null) {
      throw new BadRequestException('Invalid offer validity duration');
    }
    let effective = seconds;
    if (requestExpiresAt) {
      const maxSec = Math.max(
        60,
        Math.floor((requestExpiresAt.getTime() - Date.now()) / 1000),
      );
      effective = Math.min(effective, maxSec);
    }
    return effective;
  }

  /** Class of the vehicle a new bid uses unless the driver picks another. */
  private async defaultVehicleClass(driverId: string): Promise<string | null> {
    const vehicle = await this.prisma.vehicle.findFirst({
      where: {
        driverId,
        isActive: true,
        approvalStatus: 'APPROVED',
        inspectionStatus: 'APPROVED',
      },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
      select: { vehicleClass: true },
    });
    return vehicle?.vehicleClass ?? null;
  }

  /** An open bid keeps the limits of the vehicle it was made with. */
  private biddingClass(
    ownOffers: Array<{
      status: OfferStatus;
      vehicle?: { vehicleClass: string } | null;
    }>,
    defaultClass: string | null,
  ): string | null {
    const active = ownOffers.find((o) => o.status === OfferStatus.ACTIVE);
    return active?.vehicle?.vehicleClass ?? defaultClass;
  }

  private async requireEligibleVehicle(
    driverId: string,
    vehicleId: string | undefined,
    ride: { vehicleClassIds: string[]; adults?: number },
  ) {
    let vehicle;
    if (!vehicleId) {
      const fallback = await this.prisma.vehicle.findFirst({
        where: {
          driverId,
          isActive: true,
          approvalStatus: 'APPROVED',
          inspectionStatus: 'APPROVED',
        },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
      });
      if (!fallback) {
        throw new BadRequestException(
          'No approved and active vehicle available — your vehicle approval or inspection may be pending',
        );
      }
      vehicle = this.assertVehicleClass(fallback, ride);
    } else {
      let v = await this.prisma.vehicle.findFirst({
        where: { id: vehicleId, driverId },
      });
      if (!v) {
        v = await this.prisma.vehicle.findFirst({
          where: {
            driverId,
            isActive: true,
            approvalStatus: 'APPROVED',
            inspectionStatus: 'APPROVED',
          },
          orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
        });
        if (v) {
          this.logger.warn(
            `Requested vehicle ${vehicleId} not found for driver ${driverId}; fell back to active approved vehicle ${v.id}`,
          );
        }
      }
      if (!v) {
        throw new ForbiddenException('Vehicle not found for this driver');
      }
      if (!v.isActive) {
        throw new BadRequestException('Vehicle is not active');
      }
      if (v.approvalStatus?.toUpperCase() !== 'APPROVED') {
        throw new BadRequestException(
          'Selected vehicle is pending admin approval',
        );
      }
      if (v.inspectionStatus?.toUpperCase() !== 'APPROVED') {
        throw new BadRequestException(
          'Selected vehicle inspection is pending approval',
        );
      }
      vehicle = this.assertVehicleClass(v, ride);
    }

    const pendingVehDoc = await this.prisma.driverDocument.findFirst({
      where: {
        driverId,
        vehicleId: vehicle.id,
        lifecycleStatus: DocumentLifecycleStatus.CURRENT,
        status: {
          in: [
            DocumentReviewStatus.PENDING,
            DocumentReviewStatus.NEEDS_RESUBMISSION,
            DocumentReviewStatus.REJECTED,
          ],
        },
      },
    });
    if (pendingVehDoc) {
      throw new ForbiddenException(
        `Vehicle document (${pendingVehDoc.docType}) is under review or requires action. You cannot submit offers with this vehicle until verified.`,
      );
    }

    const expiredVehDoc = await this.prisma.driverDocument.findFirst({
      where: {
        driverId,
        vehicleId: vehicle.id,
        lifecycleStatus: DocumentLifecycleStatus.CURRENT,
        expiresAt: { lt: new Date() },
      },
    });
    if (expiredVehDoc) {
      throw new ForbiddenException(
        `Vehicle document (${expiredVehDoc.docType}) has expired. Please upload an updated document.`,
      );
    }

    const vehicleSeats = vehicle.passengerSeats ?? 4;
    const requestedPassengers = ride.adults ?? 1;
    if (vehicleSeats < requestedPassengers) {
      throw new BadRequestException(
        `Vehicle seating capacity (${vehicleSeats} seat${vehicleSeats === 1 ? '' : 's'}) is insufficient for the requested passenger count (${requestedPassengers} passenger${requestedPassengers === 1 ? '' : 's'})`,
      );
    }

    return vehicle;
  }

  /**
   * Passenger vehicle category selection is treated as a preference, NOT a
   * restriction on which eligible drivers can view the enquiry or submit offers.
   */
  private assertVehicleClass<T extends { vehicleClass: string; name: string }>(
    vehicle: T,
    _ride: { vehicleClassIds: string[] },
  ): T {
    return vehicle;
  }

  public matchesVehiclePreference(
    vehicleClass: string | null | undefined,
    preferredClassIds: string[] | null | undefined,
  ): boolean {
    if (!vehicleClass) return false;
    const classes = (preferredClassIds ?? [])
      .map((c) => c.toLowerCase().trim())
      .filter(Boolean);
    if (classes.length === 0) return true;
    if (classes.some((c) => c === '*' || c === 'any')) return true;
    const vc = vehicleClass.toLowerCase().trim();
    if (classes.includes(vc)) return true;
    const aliases: Record<string, string[]> = {
      economy: ['economy', 'sedan'],
      sedan: ['economy', 'sedan', 'comfort'],
      comfort: ['comfort', 'sedan'],
      premium: ['premium', 'luxury'],
      luxury: ['luxury', 'premium'],
      'luxury vehicle': ['luxury', 'premium'],
      suv: ['suv', 'black suv'],
      'black suv': ['suv', 'black suv'],
      suv_xl: ['suv_xl', 'suv (xl)'],
      van: ['van', 'minivan', '7-seater / minivan', 'minivan (xxl)'],
      minivan: ['van', 'minivan', '7-seater / minivan', 'minivan (xxl)'],
      '7-seater / minivan': ['van', 'minivan', '7-seater / minivan'],
      minibus: ['minibus', 'mini bus'],
    };
    return classes.some((requested) => {
      const group = aliases[requested] ?? [requested];
      return group.includes(vc) || (aliases[vc] ?? [vc]).includes(requested);
    });
  }

  private normalizeSelectedOptions(
    selected: string[] | undefined,
    amenitiesJson: unknown,
  ): string[] {
    const allowed = new Set(OFFER_OPTION_KEYS as readonly string[]);
    const vehicleAmenities =
      amenitiesJson && typeof amenitiesJson === 'object'
        ? (amenitiesJson as Record<string, unknown>)
        : {};
    const out: string[] = [];
    for (const raw of selected ?? []) {
      const key = raw.trim().toLowerCase().replace(/\s+/g, '_');
      const mapped =
        key === 'free_wi-fi' || key === 'free_wifi' || key === 'wi-fi'
          ? 'wifi'
          : key === 'disabled'
            ? 'wheelchair'
            : key === 'name_sign' || key === 'meeting_with_a_name_sign'
              ? 'name_sign'
              : key;
      if (!allowed.has(mapped)) continue;
      // If vehicle declares amenities map, require true for promised options.
      const amenityAliases: Record<string, string[]> = {
        wifi: ['wifi', 'Free Wi-Fi', 'free_wifi'],
        charger: ['charger', 'Charger'],
        water: ['water', 'Water'],
        wheelchair: ['wheelchair', 'Disabled', 'disabled'],
        air_conditioner: ['air_conditioner', 'Air conditioner'],
      };
      const keys = amenityAliases[mapped] ?? [mapped];
      const declared = keys.some((k) => vehicleAmenities[k] === true);
      const hasAmenityMap = Object.keys(vehicleAmenities).length > 0;
      if (
        hasAmenityMap &&
        !declared &&
        ['wifi', 'charger', 'water', 'wheelchair', 'air_conditioner'].includes(
          mapped,
        )
      ) {
        throw new BadRequestException(
          `Selected option "${mapped}" is not available on this vehicle`,
        );
      }
      if (!out.includes(mapped)) out.push(mapped);
    }
    return out;
  }

  private assertRequiredOptions(
    ride: { requiredOptions: unknown; signage: string | null },
    selected: string[],
  ) {
    const need = new Set(this.requiredOptionList(ride));
    for (const r of need) {
      if (!selected.includes(r)) {
        throw new BadRequestException(
          `Required option missing: ${r}. Passenger requires this for the trip.`,
        );
      }
    }
  }

  private requiredOptionList(ride: {
    requiredOptions: unknown;
    signage: string | null;
  }): string[] {
    const required = Array.isArray(ride.requiredOptions)
      ? (ride.requiredOptions as string[])
      : [];
    const need = new Set(required);
    if (ride.signage && ride.signage.trim()) need.add('name_sign');
    return [...need];
  }

  private offerValidityLabels() {
    return [
      { seconds: 30 * 60, label: '30 min' },
      { seconds: 60 * 60, label: '1 h' },
      { seconds: 2 * 60 * 60, label: '2 h' },
      { seconds: 8 * 60 * 60, label: '8 h' },
      { seconds: 12 * 60 * 60, label: '12 h' },
      { seconds: 24 * 60 * 60, label: '1 d' },
      { seconds: 2 * 24 * 60 * 60, label: '2 d' },
      { seconds: 4 * 24 * 60 * 60, label: '4 d' },
      { seconds: 6 * 24 * 60 * 60, label: '6 d' },
    ];
  }

  private offerAuditPayload(
    offer: Record<string, unknown>,
  ): Prisma.InputJsonValue {
    const payload: Prisma.InputJsonObject = {
      id: String(offer.id ?? ''),
      outboundPrice:
        offer.outboundPrice != null ? Number(offer.outboundPrice) : null,
      returnPrice: offer.returnPrice != null ? Number(offer.returnPrice) : null,
      bidAmount: Number(offer.bidAmount ?? 0),
      vehicleId: offer.vehicleId != null ? String(offer.vehicleId) : null,
      selectedOptions: Array.isArray(offer.selectedOptions)
        ? offer.selectedOptions.map((x) => String(x))
        : [],
      validForSeconds: Number(offer.validForSeconds ?? 0),
      status: String(offer.status ?? ''),
      version: Number(offer.version ?? 1),
      expiresAt:
        offer.expiresAt instanceof Date
          ? offer.expiresAt.toISOString()
          : offer.expiresAt != null
            ? String(offer.expiresAt)
            : null,
    };
    return payload;
  }

  private async loadOfferWithPresentation(offerId: string) {
    return this.prisma.offer.findUnique({
      where: { id: offerId },
      include: {
        vehicle: true,
        driver: {
          select: {
            id: true,
            fullName: true,
            userId: true,
            createdAt: true,
            languagesJson: true,
            isActivated: true,
            approvalStatus: true,
            stripeAccountId: true,
            stripeAccountStatus: true,
            stripeChargesEnabled: true,
            stripePayoutsEnabled: true,
            user: { select: { id: true, isSuspended: true } },
          },
        },
      },
    });
  }

  private async assertOfferBookableDriverVehicle(offer: {
    driverId?: string;
    vehicleId: string | null;
    vehicle?: { id: string; isActive: boolean } | null;
    driver: {
      id?: string;
      isActivated: boolean;
      approvalStatus: DriverApprovalStatus;
      stripeAccountId?: string | null;
      stripeAccountStatus?: string | null;
      stripePayoutsEnabled?: boolean | null;
      user: { isSuspended: boolean };
    };
  }) {
    if (
      !offer.driver.isActivated ||
      offer.driver.approvalStatus !== DriverApprovalStatus.APPROVED
    ) {
      throw new BadRequestException('Driver is not available');
    }
    if (offer.driver.user.isSuspended) {
      throw new BadRequestException('Driver account is suspended');
    }
    if (this.stripeConnect?.isConfigured?.() || offer.driver.stripeAccountId) {
      if (
        !offer.driver.stripeAccountId ||
        !offer.driver.stripePayoutsEnabled ||
        offer.driver.stripeAccountStatus !== 'ACTIVE'
      ) {
        throw new BadRequestException(
          'Driver payout verification is incomplete and cannot receive bookings',
        );
      }
    }
    const driverId = offer.driver.id ?? offer.driverId;
    if (driverId) {
      const expiredDoc = await this.prisma.driverDocument.findFirst({
        where: {
          driverId,
          lifecycleStatus: DocumentLifecycleStatus.CURRENT,
          expiresAt: { lt: new Date() },
        },
      });
      if (expiredDoc) {
        throw new BadRequestException(
          'Driver has expired documents and cannot take rides',
        );
      }
    }
    const vehicle =
      offer.vehicle ??
      (offer.vehicleId
        ? await this.prisma.vehicle.findUnique({
            where: { id: offer.vehicleId },
          })
        : null);
    if (!vehicle) {
      throw new BadRequestException('Vehicle not found');
    }
    if (!vehicle.isActive) {
      throw new BadRequestException('Vehicle is not active');
    }
  }

  private async notifyPassengerNewOffer(input: {
    passengerUserId: string;
    rideId: string;
    offerId: string;
    driverId: string;
    vehicleId?: string | null;
    currency: string;
    amount: number;
    vehicleName?: string | null;
  }) {
    try {
      let vehicleName = input.vehicleName ?? null;
      let imageUrl: string | null = null;
      try {
        if (!vehicleName && input.vehicleId) {
          const v = await this.prisma.vehicle.findUnique({
            where: { id: input.vehicleId },
            select: { name: true },
          });
          vehicleName = v?.name ?? null;
        }
        const enriched = await this.presentation.enrichOffer({
          id: input.offerId,
          rideId: input.rideId,
          driverId: input.driverId,
          vehicleId: input.vehicleId,
          bidAmount: input.amount,
          currency: input.currency,
        });
        imageUrl = enriched.presentation.imageUrl;
        if (!vehicleName) {
          vehicleName = enriched.presentation.vehicleDisplayName;
        }
      } catch {
        /* presentation enrichment is best-effort for push copy */
      }

      const money = formatMoney(input.amount, input.currency);
      const body = vehicleName
        ? `${money} — ${vehicleName}`
        : `${money} — new driver offer`;

      await this.notifications.notifyNewOffer({
        userId: input.passengerUserId,
        rideId: input.rideId,
        offerId: input.offerId,
        driverId: input.driverId,
        vehicleId: input.vehicleId,
        title: 'New offer available',
        body,
        imageUrl,
      });
    } catch {
      void this.notifications.notifyRideStatus({
        userIds: [input.passengerUserId],
        rideId: input.rideId,
        status: 'OFFER_RECEIVED',
        title: 'New offer available',
        body: 'A driver submitted an offer on your transfer request.',
        targetRole: ['PASSENGER', 'PASSENGER_WEB'],
      });
    }
  }

  extractLostItemDetails(supportCases: any[]): {
    caseId: string;
    status: 'REPORTED' | 'FOUND' | 'NOT_FOUND' | 'RETURNED';
    contactPhone?: string | null;
    itemDescription?: string | null;
    driverNote?: string | null;
    photoUrl?: string | null;
    handoverPhotoUrl?: string | null;
    pickupLocation?: string | null;
    returnFeeAmount: number;
    returnFeePaid: boolean;
    returnFeePaymentId?: string | null;
    reportedAt: Date | string;
    updatedAt?: Date | string;
  } | null {
    if (!Array.isArray(supportCases)) return null;
    const lostItemCase = supportCases.find(
      (c) => c.title === 'Lost item inquiry',
    );
    if (!lostItemCase) return null;

    const notes: Array<{ body?: string; createdAt?: Date }> = Array.isArray(
      lostItemCase.notes,
    )
      ? lostItemCase.notes
      : [];

    let contactPhone: string | null = null;
    let itemDescription: string | null = null;
    let driverNote: string | null = null;
    let photoUrl: string | null = null;
    let handoverPhotoUrl: string | null = null;
    let pickupLocation: string | null = null;
    let returnFeePaid = false;
    let returnFeePaymentId: string | null = null;
    const returnFeeAmount = 20.0;
    let status: 'REPORTED' | 'FOUND' | 'NOT_FOUND' | 'RETURNED' = 'REPORTED';

    for (const n of notes) {
      const body = typeof n.body === 'string' ? n.body : '';
      if (!contactPhone) {
        const phoneMatch = body.match(/Passenger contact phone:\s*([^\n\r]+)/i);
        if (phoneMatch) contactPhone = phoneMatch[1].trim();
      }
      if (!photoUrl) {
        const pMatch =
          body.match(/\[LOST_ITEM_PHOTO\]\s*([\s\S]+?)(?=\n\[|\nNote:|$)/i) ||
          body.match(/Item Photo:\s*([\s\S]+?)(?=\n\[|\nNote:|$)/i);
        if (pMatch) photoUrl = pMatch[1].trim();
      }
      if (!handoverPhotoUrl) {
        const hMatch =
          body.match(/\[HANDOVER_PHOTO\]\s*([\s\S]+?)(?=\n\[|\nNote:|$)/i) ||
          body.match(/Handover Photo:\s*([\s\S]+?)(?=\n\[|\nNote:|$)/i);
        if (hMatch) handoverPhotoUrl = hMatch[1].trim();
      }
      if (!pickupLocation) {
        const locMatch = body.match(
          /\[LOST_ITEM_PICKUP_LOCATION\](?:\s*Location:\s*)?([^\n\r]+)/i,
        );
        if (locMatch) pickupLocation = locMatch[1].trim();
      }
      if (body.includes('[LOST_ITEM_FEE_PAID]')) {
        returnFeePaid = true;
        const payIdMatch = body.match(/PaymentId:\s*([^\n\r]+)/i);
        if (payIdMatch) returnFeePaymentId = payIdMatch[1].trim();
      }
      if (!itemDescription) {
        const descMatch = body.match(
          /(?:^|\n)Note:\s*([\s\S]+?)(?=\n[A-Z_]+:|\n\[|$)/i,
        );
        if (
          descMatch &&
          !body.includes('[LOST_ITEM_') &&
          !body.includes('[HANDOVER_PHOTO]')
        ) {
          const candidate = descMatch[1].trim();
          if (
            candidate.length > 0 &&
            !candidate.startsWith('Type:') &&
            candidate !== 'LOST_ITEM'
          ) {
            itemDescription = candidate;
          }
        } else if (
          !body.startsWith('Type:') &&
          !body.startsWith('Passenger contact phone:') &&
          !body.includes('[LOST_ITEM_') &&
          !body.includes('[HANDOVER_PHOTO]') &&
          body.trim().length > 0 &&
          body.trim() !== 'Type: LOST_ITEM' &&
          body.trim() !== 'LOST_ITEM'
        ) {
          itemDescription = body.trim();
        }
      }
      if (body.includes('[LOST_ITEM_RETURNED]')) {
        status = 'RETURNED';
        const noteMatch = body.match(/(?:^|\n)Note:\s*([^\n\r]+)/i);
        const match =
          noteMatch ||
          body.match(/\[LOST_ITEM_RETURNED\](?:\s*Note:\s*)?(.*)/i);
        if (
          match &&
          match[1]?.trim() &&
          !match[1].startsWith('[HANDOVER_PHOTO]')
        ) {
          driverNote = match[1].trim();
        }
      } else if (body.includes('[LOST_ITEM_FOUND]') && status !== 'RETURNED') {
        status = 'FOUND';
        const noteMatch = body.match(/(?:^|\n)Note:\s*([^\n\r]+)/i);
        const match =
          noteMatch || body.match(/\[LOST_ITEM_FOUND\](?:\s*Note:\s*)?(.*)/i);
        if (
          match &&
          match[1]?.trim() &&
          !match[1].startsWith('[LOST_ITEM_PHOTO]')
        ) {
          driverNote = match[1].trim();
        }
      } else if (
        body.includes('[LOST_ITEM_NOT_FOUND]') &&
        status !== 'RETURNED'
      ) {
        status = 'NOT_FOUND';
        const noteMatch = body.match(/(?:^|\n)Note:\s*([^\n\r]+)/i);
        const match =
          noteMatch ||
          body.match(/\[LOST_ITEM_NOT_FOUND\](?:\s*Note:\s*)?(.*)/i);
        if (match && match[1]?.trim()) driverNote = match[1].trim();
      }
    }

    if (
      status === 'REPORTED' &&
      lostItemCase.status === SupportCaseStatus.RESOLVED
    ) {
      status = 'RETURNED';
    }

    if (
      itemDescription?.startsWith('Type:') ||
      itemDescription === 'LOST_ITEM' ||
      itemDescription?.trim() === ''
    ) {
      itemDescription = null;
    }

    return {
      caseId: lostItemCase.id,
      status,
      contactPhone,
      itemDescription,
      driverNote,
      photoUrl,
      handoverPhotoUrl,
      pickupLocation,
      returnFeeAmount,
      returnFeePaid,
      returnFeePaymentId,
      reportedAt: lostItemCase.createdAt,
      updatedAt: lostItemCase.updatedAt ?? lostItemCase.createdAt,
    };
  }

  async respondToLostItem(
    userId: string,
    rideId: string,
    dto: RespondLostItemDto,
    ip?: string,
  ) {
    const ride = await this.prisma.ride.findUnique({
      where: { id: rideId },
      include: {
        passenger: true,
        selectedOffer: { include: { driver: true } },
        supportCases: {
          where: { title: 'Lost item inquiry' },
          include: { notes: { orderBy: { createdAt: 'asc' } } },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const driverUserId = ride.selectedOffer?.driver.userId;
    let isAssignedDriver = driverUserId === userId;
    if (!isAssignedDriver && ride.assignedDriverId) {
      const dp = await this.prisma.driverProfile.findUnique({
        where: { id: ride.assignedDriverId },
        select: { userId: true },
      });
      if (dp?.userId === userId) isAssignedDriver = true;
    }
    if (!isAssignedDriver) {
      throw new ForbiddenException(
        'Only the assigned driver can respond to this lost item request',
      );
    }

    const isFound = dto.action === 'FOUND';
    let lostItemCase = ride.supportCases[0];
    if (!lostItemCase) {
      lostItemCase = await this.prisma.supportCase.create({
        data: {
          title: 'Lost item inquiry',
          type: SupportCaseType.GENERAL,
          status: isFound
            ? SupportCaseStatus.ASSIGNED
            : SupportCaseStatus.RESOLVED,
          createdById: userId,
          passengerProfileId: ride.passengerId,
          driverProfileId:
            ride.assignedDriverId ?? ride.selectedOffer?.driverId,
          rideId,
          slaDueAt: new Date(Date.now() + 24 * 3600_000),
        },
        include: { notes: { orderBy: { createdAt: 'asc' } } },
      });
    }

    const tag = isFound ? '[LOST_ITEM_FOUND]' : '[LOST_ITEM_NOT_FOUND]';
    const noteLines: string[] = [tag];
    if (dto.photoUrl?.trim()) {
      noteLines.push(`[LOST_ITEM_PHOTO] ${dto.photoUrl.trim()}`);
    }
    if (dto.note?.trim()) {
      noteLines.push(`Note: ${dto.note.trim()}`);
    }
    const noteBody = noteLines.join('\n');

    await this.prisma.supportCaseNote.create({
      data: {
        caseId: lostItemCase.id,
        authorId: userId,
        body: noteBody,
        internal: false,
      },
    });

    await this.prisma.supportCase.update({
      where: { id: lostItemCase.id },
      data: {
        status: isFound
          ? SupportCaseStatus.ASSIGNED
          : SupportCaseStatus.RESOLVED,
      },
    });

    await this.prisma.rideEvent.create({
      data: {
        rideId,
        fromStatus: ride.status,
        toStatus: ride.status,
        actorType: 'driver',
        actorId: userId,
        payload: {
          action: isFound ? 'lost_item_found' : 'lost_item_not_found',
          caseId: lostItemCase.id,
          note: dto.note?.trim() || null,
          photoUrl: dto.photoUrl?.trim() || null,
        },
      },
    });

    await this.audit(
      userId,
      `ride.lost_item_${dto.action.toLowerCase()}`,
      'SupportCase',
      lostItemCase.id,
      ip,
    );

    const passengerUserId = ride.passenger?.userId;
    if (passengerUserId) {
      const title = isFound ? 'Lost item found!' : 'Lost item update';
      const body = isFound
        ? `Great news! Your driver confirmed finding an item on ride #${shortIdFrom(ride.id)}.${dto.note?.trim() ? ` Driver: "${dto.note.trim()}"` : ' You can now coordinate pickup location and chat.'}`
        : `Your driver checked their vehicle for ride #${shortIdFrom(ride.id)} and did not locate any item.${dto.note?.trim() ? ` Note: "${dto.note.trim()}"` : ''}`;

      void this.notifications.notifyRideStatus({
        userIds: [passengerUserId],
        rideId,
        status: isFound ? 'LOST_ITEM_FOUND' : 'LOST_ITEM_NOT_FOUND',
        title,
        body,
        targetRole: 'PASSENGER',
        data: {
          rideId,
          caseId: lostItemCase.id,
          action: dto.action,
          deepLink: `/passenger/ride/${rideId}`,
        },
      });

      this.tracking?.emitToPassengers(
        [passengerUserId],
        'ride.status.changed',
        {
          rideId,
          status: ride.status,
          lostItemAction: dto.action,
        },
      );
    }

    this.tracking?.emitRideEvent(rideId, {
      event: `ride.lost_item.${dto.action.toLowerCase()}`,
      rideId,
      caseId: lostItemCase.id,
    });

    return {
      success: true,
      caseId: lostItemCase.id,
      status: isFound ? 'FOUND' : 'NOT_FOUND',
    };
  }

  async setLostItemPickupLocation(
    userId: string,
    rideId: string,
    dto: SetLostItemPickupLocationDto,
    ip?: string,
  ) {
    const ride = await this.prisma.ride.findUnique({
      where: { id: rideId },
      include: {
        passenger: true,
        selectedOffer: { include: { driver: true } },
        supportCases: {
          where: { title: 'Lost item inquiry' },
          include: { notes: { orderBy: { createdAt: 'asc' } } },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const isPassenger = ride.passenger?.userId === userId;
    const driverUserId = ride.selectedOffer?.driver.userId;
    let isDriver = driverUserId === userId;
    if (!isDriver && ride.assignedDriverId) {
      const dp = await this.prisma.driverProfile.findUnique({
        where: { id: ride.assignedDriverId },
        select: { userId: true },
      });
      if (dp?.userId === userId) isDriver = true;
    }
    if (!isPassenger && !isDriver) {
      throw new ForbiddenException(
        'Not authorized to update lost item pickup location',
      );
    }

    let lostItemCase = ride.supportCases[0];
    if (!lostItemCase) {
      lostItemCase = await this.prisma.supportCase.create({
        data: {
          title: 'Lost item inquiry',
          type: SupportCaseType.GENERAL,
          status: SupportCaseStatus.ASSIGNED,
          createdById: userId,
          passengerProfileId: ride.passengerId,
          driverProfileId:
            ride.assignedDriverId ?? ride.selectedOffer?.driverId,
          rideId,
          slaDueAt: new Date(Date.now() + 24 * 3600_000),
        },
        include: { notes: { orderBy: { createdAt: 'asc' } } },
      });
    }

    const noteBody = `[LOST_ITEM_PICKUP_LOCATION] Location: ${dto.location.trim()}`;
    await this.prisma.supportCaseNote.create({
      data: {
        caseId: lostItemCase.id,
        authorId: userId,
        body: noteBody,
        internal: false,
      },
    });

    const targetUserId = isPassenger ? driverUserId : ride.passenger?.userId;
    if (targetUserId) {
      void this.notifications.notifyRideStatus({
        userIds: [targetUserId],
        rideId,
        status: 'LOST_ITEM_PICKUP_LOCATION',
        title: 'Lost Item Pickup Location',
        body: `Customer provided return pickup location: "${dto.location.trim()}"`,
        targetRole: isPassenger ? 'DRIVER' : 'PASSENGER',
        data: {
          rideId,
          caseId: lostItemCase.id,
          location: dto.location.trim(),
        },
      });
      this.tracking?.emitToPassengers([targetUserId], 'ride.status.changed', {
        rideId,
        lostItemPickupLocation: dto.location.trim(),
      });
    }

    this.tracking?.emitRideEvent(rideId, {
      event: 'ride.lost_item.pickup_location',
      rideId,
      location: dto.location.trim(),
    });

    await this.audit(
      userId,
      'ride.lost_item_pickup_location',
      'SupportCase',
      lostItemCase.id,
      ip,
    );

    return {
      success: true,
      caseId: lostItemCase.id,
      location: dto.location.trim(),
    };
  }

  async payLostItemReturnFee(
    userId: string,
    rideId: string,
    dto: PayLostItemFeeDto,
    ip?: string,
  ) {
    const passenger = await this.requirePassenger(userId);
    const ride = await this.prisma.ride.findFirst({
      where: { id: rideId, passengerId: passenger.id },
      include: {
        selectedOffer: { include: { driver: true } },
        supportCases: {
          where: { title: 'Lost item inquiry' },
          include: { notes: { orderBy: { createdAt: 'asc' } } },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');
    const driverId = ride.assignedDriverId ?? ride.selectedOffer?.driverId;
    if (!driverId) {
      throw new BadRequestException('No assigned driver for this ride');
    }

    const lostItemCase = ride.supportCases[0];
    if (!lostItemCase) {
      throw new NotFoundException('No active lost item inquiry for this ride');
    }

    const amount = 20.0;
    const idem = dto.idempotencyKey ?? `lost_item_fee_${ride.id}`;

    const intent = await this.payments.createIntent({
      amount,
      currency: ride.currency || 'CAD',
      rideId: ride.id,
      idempotencyKey: idem,
      metadata: {
        type: 'LOST_ITEM_FEE',
        rideId: ride.id,
        driverId,
        passengerId: passenger.id,
        onlineAmount: String(amount),
      },
    });

    const payment = await this.prisma.payment.upsert({
      where: { idempotencyKey: idem },
      create: {
        rideId: ride.id,
        provider: intent.provider,
        providerRef: intent.intentId,
        amount: new Prisma.Decimal(amount),
        currency: ride.currency || 'CAD',
        status: intent.status,
        idempotencyKey: idem,
        paymentMode: 'FULL',
        onlineAmount: new Prisma.Decimal(amount),
        paymentMethod: dto.paymentMethod ?? 'CARD',
        metaJson: {
          type: 'LOST_ITEM_FEE',
          driverId,
          feeAmount: amount,
        },
      },
      update: {
        providerRef: intent.intentId,
        status: intent.status,
        amount: new Prisma.Decimal(amount),
        onlineAmount: new Prisma.Decimal(amount),
        paymentMethod: dto.paymentMethod ?? undefined,
      },
    });

    try {
      const existingWalletEntry = await this.prisma.driverWalletEntry.findFirst(
        {
          where: {
            driverId,
            type: WalletEntryType.ADJUSTMENT,
            OR: [
              {
                rideId: ride.id,
                description: { contains: 'Lost item return fee' },
              },
              { description: { contains: shortIdFrom(ride.id) } },
            ],
          },
        },
      );
      if (!existingWalletEntry) {
        const hasExistingRideAdjustment =
          await this.prisma.driverWalletEntry.findFirst({
            where: {
              driverId,
              rideId: ride.id,
              type: WalletEntryType.ADJUSTMENT,
            },
          });
        const isAlreadyPaid = intent.status === 'succeeded';
        await this.prisma.driverWalletEntry.create({
          data: {
            driverId,
            type: WalletEntryType.ADJUSTMENT,
            direction: WalletDirection.CREDIT,
            amount: new Prisma.Decimal(amount),
            currency: (ride.currency || 'CAD').toUpperCase(),
            status: isAlreadyPaid
              ? WalletEntryStatus.POSTED
              : WalletEntryStatus.PENDING,
            // If another adjustment already exists on this ride (e.g. Tip), set rideId to null
            // to satisfy @@unique([driverId, rideId, type]), preserving ride link in metaJson.
            rideId: hasExistingRideAdjustment ? null : ride.id,
            availableAt: isAlreadyPaid
              ? null
              : new Date(Date.now() + 365 * 24 * 3600_000),
            description: `Lost item return fee · Ride #${shortIdFrom(ride.id)}`,
            metaJson: {
              isLostItemFee: true,
              amount,
              rideId: ride.id,
              bookingRef: ride.id,
              paidAt: new Date().toISOString(),
            },
          },
        });
      }
    } catch (walletErr) {
      this.logger.warn(
        `Failed to credit driver wallet for return fee on ride ${ride.id}: ${walletErr}`,
      );
    }

    await this.prisma.supportCaseNote.create({
      data: {
        caseId: lostItemCase.id,
        authorId: userId,
        body: `[LOST_ITEM_FEE_PAID] Amount: CAD ${amount.toFixed(2)}\nPaymentId: ${payment.id}`,
        internal: false,
      },
    });

    const driverUserId = ride.selectedOffer?.driver.userId;
    if (driverUserId) {
      void this.notifications.notifyRideStatus({
        userIds: [driverUserId],
        rideId,
        status: 'LOST_ITEM_FEE_PAID',
        title: 'Lost Item Return Fee Paid',
        body: `Passenger paid the $${amount.toFixed(2)} return fee via Stripe. It has been credited to your wallet.`,
        targetRole: 'DRIVER',
        data: { rideId, caseId: lostItemCase.id, amount: String(amount) },
      });
    }

    await this.audit(
      userId,
      'ride.lost_item_fee_paid',
      'Payment',
      payment.id,
      ip,
    );

    return {
      success: true,
      amount,
      clientSecret: intent.clientSecret,
      payment: {
        id: payment.id,
        status: payment.status,
      },
    };
  }

  async markLostItemReturned(
    userId: string,
    rideId: string,
    dto: ResolveLostItemDto,
    ip?: string,
  ) {
    const ride = await this.prisma.ride.findUnique({
      where: { id: rideId },
      include: {
        passenger: true,
        selectedOffer: { include: { driver: true } },
        supportCases: {
          where: { title: 'Lost item inquiry' },
          include: { notes: { orderBy: { createdAt: 'asc' } } },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const driverUserId = ride.selectedOffer?.driver.userId;
    let isDriver = driverUserId === userId;
    if (!isDriver && ride.assignedDriverId) {
      const dp = await this.prisma.driverProfile.findUnique({
        where: { id: ride.assignedDriverId },
        select: { userId: true },
      });
      if (dp?.userId === userId) isDriver = true;
    }
    const isPassenger = ride.passenger?.userId === userId;

    if (!isDriver && !isPassenger) {
      throw new ForbiddenException(
        'Not authorized to resolve this lost item request',
      );
    }

    let lostItemCase = ride.supportCases[0];
    if (!lostItemCase) {
      lostItemCase = await this.prisma.supportCase.create({
        data: {
          title: 'Lost item inquiry',
          type: SupportCaseType.GENERAL,
          status: SupportCaseStatus.RESOLVED,
          createdById: userId,
          passengerProfileId: ride.passengerId,
          driverProfileId:
            ride.assignedDriverId ?? ride.selectedOffer?.driverId,
          rideId,
          slaDueAt: new Date(Date.now() + 24 * 3600_000),
        },
        include: { notes: { orderBy: { createdAt: 'asc' } } },
      });
    }

    const handoverPhoto = dto.handoverPhotoUrl?.trim() || dto.photoUrl?.trim();
    const noteLines = ['[LOST_ITEM_RETURNED]'];
    if (handoverPhoto) {
      noteLines.push(`[HANDOVER_PHOTO] ${handoverPhoto}`);
    }
    if (dto.note?.trim()) {
      noteLines.push(`Note: ${dto.note.trim()}`);
    }
    const noteBody = noteLines.join('\n');

    await this.prisma.supportCaseNote.create({
      data: {
        caseId: lostItemCase.id,
        authorId: userId,
        body: noteBody,
        internal: false,
      },
    });

    await this.prisma.supportCase.update({
      where: { id: lostItemCase.id },
      data: {
        status: SupportCaseStatus.RESOLVED,
      },
    });

    const driverId = ride.assignedDriverId ?? ride.selectedOffer?.driverId;
    if (driverId) {
      try {
        const existingWalletEntry =
          await this.prisma.driverWalletEntry.findFirst({
            where: {
              driverId,
              type: WalletEntryType.ADJUSTMENT,
              OR: [
                {
                  rideId: ride.id,
                  description: { contains: 'Lost item return fee' },
                },
                { description: { contains: shortIdFrom(ride.id) } },
              ],
            },
          });
        if (!existingWalletEntry) {
          const hasExistingRideAdjustment =
            await this.prisma.driverWalletEntry.findFirst({
              where: {
                driverId,
                rideId: ride.id,
                type: WalletEntryType.ADJUSTMENT,
              },
            });
          await this.prisma.driverWalletEntry.create({
            data: {
              driverId,
              type: WalletEntryType.ADJUSTMENT,
              direction: WalletDirection.CREDIT,
              amount: new Prisma.Decimal(20.0),
              currency: (ride.currency || 'CAD').toUpperCase(),
              status: WalletEntryStatus.POSTED,
              rideId: hasExistingRideAdjustment ? null : ride.id,
              availableAt: null,
              description: `Lost item return fee · Ride #${shortIdFrom(ride.id)}`,
              metaJson: {
                isLostItemFee: true,
                amount: 20.0,
                rideId: ride.id,
                bookingRef: ride.id,
                handoverPhoto: handoverPhoto || null,
                returnedAt: new Date().toISOString(),
              },
            },
          });
        }
      } catch (walletErr) {
        this.logger.warn(
          `Failed to record driver wallet adjustment in markLostItemReturned for ride ${ride.id}: ${walletErr}`,
        );
      }
    }

    await this.prisma.rideEvent.create({
      data: {
        rideId,
        fromStatus: ride.status,
        toStatus: ride.status,
        actorType: isDriver ? 'driver' : 'passenger',
        actorId: userId,
        payload: {
          action: 'lost_item_returned',
          caseId: lostItemCase.id,
          note: dto.note?.trim() || null,
          handoverPhoto: handoverPhoto || null,
          resolvedBy: isDriver ? 'driver' : 'passenger',
        },
      },
    });

    await this.audit(
      userId,
      'ride.lost_item_returned',
      'SupportCase',
      lostItemCase.id,
      ip,
    );

    const targetUserId = isDriver ? ride.passenger?.userId : driverUserId;
    if (targetUserId) {
      const title = isDriver ? 'Lost item returned' : 'Lost item received';
      const body = isDriver
        ? `Driver uploaded return proof and marked lost item on ride #${shortIdFrom(ride.id)} as returned.`
        : `Passenger confirmed receiving their lost item on ride #${shortIdFrom(ride.id)}.`;

      void this.notifications.notifyRideStatus({
        userIds: [targetUserId],
        rideId,
        status: 'LOST_ITEM_RETURNED',
        title,
        body,
        targetRole: isDriver ? 'PASSENGER' : 'DRIVER',
        data: {
          rideId,
          caseId: lostItemCase.id,
          deepLink: isDriver
            ? `/passenger/ride/${rideId}`
            : `/driver/trip/${rideId}`,
        },
      });
      if (isDriver) {
        this.tracking?.emitToPassengers([targetUserId], 'ride.status.changed', {
          rideId,
          status: ride.status,
          lostItemAction: 'RETURNED',
        });
      } else {
        this.tracking?.emitToDrivers([targetUserId], 'ride.status.changed', {
          rideId,
          status: ride.status,
          lostItemAction: 'RETURNED',
        });
      }
    }

    this.tracking?.emitRideEvent(rideId, {
      event: 'ride.lost_item.returned',
      rideId,
      caseId: lostItemCase.id,
    });

    return {
      success: true,
      caseId: lostItemCase.id,
      status: 'RETURNED',
    };
  }

  private async audit(
    actorId: string | undefined,
    action: string,
    resource?: string,
    resourceId?: string,
    ip?: string,
  ) {
    try {
      await this.prisma.auditLog.create({
        data: { actorId, action, resource, resourceId, ip },
      });
    } catch {
      /* non-fatal */
    }
  }
}

function shortIdFrom(id: string): string {
  const digits = id.replace(/\D/g, '');
  if (digits.length >= 8) return digits.slice(-8);
  return id.slice(-8);
}

function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: currency.toUpperCase(),
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}
