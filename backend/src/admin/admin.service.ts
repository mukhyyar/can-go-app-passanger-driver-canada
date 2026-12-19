import { DEFAULT_COMMISSION_PCT } from '../marketplace/commission.util';
import { realOnly } from './real-only';
import { OFFERED_SERVICE_TYPES } from '../marketplace/offered-services';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AdminCreateUserDto } from './admin.dto';
import {
  DriverApprovalStatus,
  Prisma,
  RideStatus,
  SupportCaseStatus,
  SupportCaseType,
  UserRole,
  WalletDirection,
  WalletEntryStatus,
  WalletEntryType,
} from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { PasswordService } from '../auth/password.service';
import { TokensService } from '../auth/tokens.service';
import { StorageService } from '../storage/storage.service';
import { PAYMENT_PROVIDER } from '../providers/payment/payment-provider.interface';
import type { PaymentProvider } from '../providers/payment/payment-provider.interface';
import { SMS_PROVIDER } from '../providers/sms/sms-provider.interface';
import type { SmsProvider } from '../providers/sms/sms-provider.interface';
import { NotificationsService } from '../notifications/notifications.service';
import { LaunchGateService } from '../providers/launch-gate.service';
import { FirebaseService } from '../firebase/firebase.service';
import {
  DEFAULT_VEHICLE_CATEGORIES,
  serializeVehicleCategoryRow,
} from '../marketplace/pricing.service';
import { DriverWalletService } from '../wallet/driver-wallet.service';
import {
  asNum,
  rangeStart,
  ridePublicCode,
  snapField,
  startOfUtcDay,
  writeAudit,
} from './admin.util';
import {
  isCapturedPaymentStatus,
  resolveRideEconomics,
} from './finance-math.util';

const ACTIVE_TRIP: RideStatus[] = [
  RideStatus.BOOKED,
  RideStatus.DRIVER_EN_ROUTE,
  RideStatus.DRIVER_ARRIVED,
  RideStatus.TRIP_STARTED,
  RideStatus.IN_PROGRESS,
];
const OPEN_REQ: RideStatus[] = [
  RideStatus.WAITING_FOR_OFFERS,
  RideStatus.OFFER_SELECTION,
];
const CANCELLED: RideStatus[] = [
  RideStatus.PASSENGER_CANCELLED,
  RideStatus.DRIVER_CANCELLED,
  RideStatus.ADMIN_CANCELLED,
];
const UNFULFILLED: RideStatus[] = [RideStatus.EXPIRED, RideStatus.NO_SHOW];
const CANCELLED_OR_UNFULFILLED: RideStatus[] = [...CANCELLED, ...UNFULFILLED];

/** City-center fallback so pending-KYC / unregistered vehicles still plot. */
function fallbackCoord(
  id: string,
  baseLat?: number | null,
  baseLng?: number | null,
) {
  if (typeof baseLat === 'number' && typeof baseLng === 'number') {
    return { lat: baseLat, lng: baseLng };
  }
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return {
    lat: 43.8341 + ((h % 180) - 90) / 380,
    lng: -79.5389 + (((h >> 8) % 180) - 90) / 380,
  };
}

export type ReportKind = 'rides' | 'finance' | 'drivers' | 'users';
export type ReportFieldDef = { key: string; label: string };
export type ReportDatasetMeta = {
  kind: ReportKind;
  label: string;
  description: string;
  fields: ReportFieldDef[];
};

const REPORT_DATASETS: readonly ReportDatasetMeta[] = [
  {
    kind: 'rides',
    label: 'Ride Reports',
    description: 'Booked, active, completed, and cancelled rides',
    fields: [
      { key: 'id', label: 'Ride ID' },
      { key: 'publicCode', label: 'Public Code' },
      { key: 'status', label: 'Status' },
      { key: 'serviceType', label: 'Service Type' },
      { key: 'from', label: 'Pickup Location' },
      { key: 'to', label: 'Drop-off Location' },
      { key: 'pickupAt', label: 'Pickup Time' },
      { key: 'currency', label: 'Currency' },
      { key: 'adults', label: 'Adults' },
      { key: 'isRoundTrip', label: 'Round Trip' },
      { key: 'promoCode', label: 'Promo Code' },
      { key: 'createdAt', label: 'Created At' },
    ],
  },
  {
    kind: 'finance',
    label: 'Financial Reports',
    description: 'Payments, fares, and payment gateway records',
    fields: [
      { key: 'id', label: 'Payment ID' },
      { key: 'rideId', label: 'Ride ID' },
      { key: 'rideCode', label: 'Ride Code' },
      { key: 'amount', label: 'Amount' },
      { key: 'currency', label: 'Currency' },
      { key: 'status', label: 'Status' },
      { key: 'provider', label: 'Provider' },
      { key: 'paymentMode', label: 'Payment Mode' },
      { key: 'paymentMethod', label: 'Payment Method' },
      { key: 'providerRef', label: 'Provider Ref' },
      { key: 'createdAt', label: 'Created At' },
    ],
  },
  {
    kind: 'drivers',
    label: 'Driver Reports',
    description: 'Driver profiles, KYC status, activation, and Stripe status',
    fields: [
      { key: 'id', label: 'Driver Profile ID' },
      { key: 'userId', label: 'User ID' },
      { key: 'fullName', label: 'Full Name' },
      { key: 'email', label: 'Email' },
      { key: 'phone', label: 'Phone' },
      { key: 'approvalStatus', label: 'KYC Status' },
      { key: 'isActivated', label: 'Activated' },
      { key: 'drivingEnabled', label: 'Driving Enabled' },
      { key: 'suspended', label: 'Suspended' },
      { key: 'city', label: 'City' },
      { key: 'province', label: 'Province' },
      { key: 'stripeAccountStatus', label: 'Stripe Status' },
      { key: 'createdAt', label: 'Created At' },
    ],
  },
  {
    kind: 'users',
    label: 'User Reports',
    description: 'Registered user accounts, roles, verification, and suspension status',
    fields: [
      { key: 'id', label: 'User ID' },
      { key: 'name', label: 'Full Name' },
      { key: 'email', label: 'Email' },
      { key: 'phone', label: 'Phone' },
      { key: 'phoneVerified', label: 'Phone Verified' },
      { key: 'role', label: 'Role' },
      { key: 'suspended', label: 'Suspended' },
      { key: 'createdAt', label: 'Created At' },
    ],
  },
];

function parseDateBound(raw: string, bound: 'start' | 'end'): Date {
  const trimmed = raw.trim();
  const d = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? new Date(`${trimmed}T${bound === 'start' ? '00:00:00.000' : '23:59:59.999'}Z`)
    : new Date(trimmed);
  if (Number.isNaN(d.getTime())) {
    throw new BadRequestException(`Invalid ${bound === 'start' ? 'from' : 'to'} date`);
  }
  return d;
}

@Injectable()
export class AdminOpsService {
  /** Totals and reports: leaves out test accounts and their rides. */
  private get reporting() {
    return (this.reportingClient ??= realOnly(this.prisma));
  }
  private reportingClient?: PrismaService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly notifications: NotificationsService,
    private readonly launchGate: LaunchGateService,
    private readonly firebase: FirebaseService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokensService,
    private readonly storage: StorageService,
    @Inject(PAYMENT_PROVIDER) private readonly payments: PaymentProvider,
    @Inject(SMS_PROVIDER) private readonly sms: SmsProvider,
    @Optional() private readonly wallet?: DriverWalletService,
  ) {}

  /** Authenticated avatar bytes for admin UI (never expose loopback MinIO URLs). */
  async getUserAvatarContent(userId: string): Promise<{
    body: Buffer;
    contentType: string;
    avatarVersion: string;
  }> {
    if (!this.storage.isReady()) {
      throw new ServiceUnavailableException('Object storage is not available');
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { passengerProfile: true, driverProfile: true },
    });
    if (!user) throw new NotFoundException('User not found');
    const key =
      user.passengerProfile?.avatarStorageKey ??
      user.driverProfile?.avatarStorageKey ??
      null;
    if (!key) throw new NotFoundException('No avatar');
    const object = await this.storage.getObjectBytes(key);
    return {
      body: object.body,
      contentType: object.contentType,
      avatarVersion: key,
    };
  }

  private async audit(
    actorId: string | undefined,
    action: string,
    resource?: string,
    resourceId?: string,
    extra?: {
      ip?: string;
      reason?: string;
      before?: unknown;
      after?: unknown;
      meta?: Record<string, unknown>;
      device?: string;
    },
  ) {
    await writeAudit(this.prisma, {
      actorId,
      action,
      resource,
      resourceId,
      ip: extra?.ip,
      reason: extra?.reason,
      before: extra?.before,
      after: extra?.after,
      meta: extra?.meta,
      device: extra?.device,
    });
  }

  // ---------- Dashboard ----------

  async dashboardKpis(range = '30d', from?: string, to?: string) {
    const { start, end } = rangeStart(range, from, to);
    const today = startOfUtcDay();
    const d7 = new Date(today);
    d7.setUTCDate(d7.getUTCDate() - 7);
    const d30 = new Date(today);
    d30.setUTCDate(d30.getUTCDate() - 30);
    const onlineSince = new Date(Date.now() - 5 * 60_000);

    const [
      totalUsers,
      newToday,
      new7,
      new30,
      passengers,
      drivers,
      onlineDrivers,
      suspended,
      pendingKyc,
      requestsToday,
      openRequests,
      bidsInRange,
      ridesInRange,
      completed,
      cancelled,
      adminCancelled,
      inProgress,
      accepted,
      failedPay,
      paymentsOk,
      refundSum,
    ] = await Promise.all([
      this.reporting.user.count(),
      this.reporting.user.count({ where: { createdAt: { gte: today } } }),
      this.reporting.user.count({ where: { createdAt: { gte: d7 } } }),
      this.reporting.user.count({ where: { createdAt: { gte: d30 } } }),
      this.reporting.user.count({ where: { role: UserRole.PASSENGER } }),
      this.reporting.user.count({ where: { role: UserRole.DRIVER } }),
      this.prisma.driverLocationCurrent.count({
        where: { recordedAt: { gte: onlineSince } },
      }),
      this.reporting.user.count({ where: { isSuspended: true } }),
      this.reporting.driverProfile.count({
        where: {
          approvalStatus: {
            in: [
              DriverApprovalStatus.PENDING_KYC,
              DriverApprovalStatus.IN_REVIEW,
              DriverApprovalStatus.ACTION_REQUIRED,
            ],
          },
        },
      }),
      this.reporting.ride.count({ where: { createdAt: { gte: today } } }),
      this.reporting.ride.count({ where: { status: { in: OPEN_REQ } } }),
      this.reporting.offer.count({
        where: { createdAt: { gte: start, lte: end } },
      }),
      this.reporting.ride.findMany({
        where: { createdAt: { gte: start, lte: end } },
        select: {
          id: true,
          status: true,
          createdAt: true,
          priceSnapshot: true,
          _count: { select: { offers: true } },
        },
      }),
      this.reporting.ride.count({
        where: {
          status: RideStatus.COMPLETED,
          updatedAt: { gte: start, lte: end },
        },
      }),
      this.reporting.ride.count({
        where: {
          status: { in: CANCELLED },
          updatedAt: { gte: start, lte: end },
        },
      }),
      this.reporting.ride.count({
        where: { status: RideStatus.ADMIN_CANCELLED },
      }),
      this.reporting.ride.count({ where: { status: { in: ACTIVE_TRIP } } }),
      this.reporting.ride.count({
        where: {
          selectedOfferId: { not: null },
          createdAt: { gte: start, lte: end },
        },
      }),
      this.reporting.payment.count({
        where: { status: { in: ['failed', 'FAILED'] } },
      }),
      this.reporting.payment.findMany({
        where: {
          status: { in: ['succeeded', 'SUCCEEDED', 'captured'] },
          createdAt: { gte: start, lte: end },
        },
        select: {
          amount: true,
          createdAt: true,
          rideId: true,
          ride: { select: { id: true, status: true, priceSnapshot: true } },
        },
      }),
      this.reporting.refund.aggregate({
        _sum: { amount: true },
        where: { status: 'succeeded', createdAt: { gte: start, lte: end } },
      }),
    ]);

    const gmv = paymentsOk.reduce((s, p) => s + asNum(p.amount), 0);
    // Deduplicate rides and only sum snapshot commission/tax/driverEarning once per COMPLETED ride
    const completedRideSnaps = new Map<string, unknown>();
    for (const r of ridesInRange) {
      if (r.status === RideStatus.COMPLETED) {
        completedRideSnaps.set(r.id, r.priceSnapshot);
      }
    }
    for (const p of paymentsOk) {
      if (p.ride?.id && p.ride.status === RideStatus.COMPLETED) {
        completedRideSnaps.set(p.ride.id, p.ride.priceSnapshot);
      }
    }
    let commission = 0;
    let tax = 0;
    let driverShare = 0;
    for (const snap of completedRideSnaps.values()) {
      const mktFee =
        snapField(snap, 'marketplaceFee') || snapField(snap, 'platformFee');
      // A stored 0 is a real commission, not a missing one.
      const drvComm =
        (snap as Record<string, unknown> | null)?.driverCommission != null
          ? snapField(snap, 'driverCommission')
          : snapField(snap, 'platformFee');
      const returnDisc =
        snapField(snap, 'returnDiscountAmount') ||
        (snapField(snap, 'returnPrice') > 0
          ? Math.round(snapField(snap, 'returnPrice') * 0.15 * 100) / 100
          : 0);
      const enquiryDisc = snapField(snap, 'enquiryDiscountAmount');
      const grossRev =
        snapField(snap, 'canRideGrossRevenue') ||
        Math.max(
          0,
          mktFee +
            drvComm -
            returnDisc -
            enquiryDisc -
            snapField(snap, 'promoDiscount'),
        );
      commission += grossRev;
      tax += snapField(snap, 'taxAmount') || snapField(snap, 'tax');
      driverShare += snapField(snap, 'driverEarning');
    }
    const refunds = asNum(refundSum._sum.amount);
    const avgBids =
      ridesInRange.length === 0
        ? 0
        : ridesInRange.reduce((s, r) => s + r._count.offers, 0) /
          ridesInRange.length;
    const denom = completed + cancelled || 1;

    const slaBreached = await this.prisma.supportCase.count({
      where: {
        status: { not: SupportCaseStatus.RESOLVED },
        slaDueAt: { lt: new Date() },
      },
    });
    const vipPending = await this.reporting.passengerProfile.count({
      where: { isVip: false, vipRequestedAt: { not: null } },
    });
    const ratingsReview = await this.reporting.rating.count({
      where: { moderationStatus: 'PENDING_REVIEW' },
    });

    return {
      range: { start, end },
      users: {
        total: totalUsers,
        newToday,
        new7d: new7,
        new30d: new30,
        activePassengers: passengers,
        activeDrivers: drivers,
        onlineDrivers,
        suspended,
        pendingKyc,
      },
      marketplace: {
        rideRequestsToday: requestsToday,
        openRequests,
        bidsReceived: bidsInRange,
        averageBidsPerRide: Math.round(avgBids * 100) / 100,
        acceptedRides: accepted,
        inProgress,
        completed,
        cancelled,
        adminCancelled,
        completionRate: Math.round((completed / denom) * 1000) / 10,
        cancellationRate: Math.round((cancelled / denom) * 1000) / 10,
      },
      revenue: {
        gmv: Math.round(gmv * 100) / 100,
        platformRevenue: Math.round(commission * 100) / 100,
        commissionRevenue: Math.round(commission * 100) / 100,
        taxes: Math.round(tax * 100) / 100,
        driverShare: Math.round(driverShare * 100) / 100,
        refunds: Math.round(refunds * 100) / 100,
        failedPayments: failedPay,
        averageRideValue:
          paymentsOk.length === 0
            ? 0
            : Math.round((gmv / paymentsOk.length) * 100) / 100,
        netRevenue: Math.round((commission - refunds) * 100) / 100,
      },
      live: {
        inProgress,
        openRequests,
        onlineDrivers,
        failedPayments: failedPay,
        pendingKyc,
        slaBreached,
        vipPending,
        ratingsReview,
      },
    };
  }

  async dashboardSeries(
    metric: string,
    range = '30d',
    from?: string,
    to?: string,
  ) {
    const { start, end } = rangeStart(range, from, to);
    const rides = await this.reporting.ride.findMany({
      where: { createdAt: { gte: start, lte: end } },
      select: {
        id: true,
        status: true,
        serviceType: true,
        createdAt: true,
        fromLat: true,
        fromLng: true,
        selectedOfferId: true,
        priceSnapshot: true,
        offers: { select: { createdAt: true, bidAmount: true, status: true } },
        payments: { select: { status: true, amount: true, createdAt: true } },
        events: { select: { toStatus: true, createdAt: true, payload: true } },
      },
    });
    const users = await this.reporting.user.findMany({
      where: { createdAt: { gte: start, lte: end } },
      select: { createdAt: true, role: true },
    });
    const docs = await this.prisma.driverDocument.findMany({
      where: { createdAt: { gte: start, lte: end } },
      select: { status: true },
    });

    const bucket = (d: Date) => d.toISOString().slice(0, 10);
    const days: Record<
      string,
      {
        rides: number;
        gmv: number;
        pax: number;
        drv: number;
        paid: number;
        fail: number;
      }
    > = {};
    const walk = new Date(start);
    while (walk <= end) {
      days[walk.toISOString().slice(0, 10)] = {
        rides: 0,
        gmv: 0,
        pax: 0,
        drv: 0,
        paid: 0,
        fail: 0,
      };
      walk.setUTCDate(walk.getUTCDate() + 1);
    }
    for (const r of rides) {
      const k = bucket(r.createdAt);
      if (!days[k]) continue;
      days[k].rides += 1;
      for (const p of r.payments) {
        if (/succeed|captur/i.test(p.status)) {
          days[k].gmv += asNum(p.amount);
          days[k].paid += 1;
        } else if (/fail/i.test(p.status)) days[k].fail += 1;
      }
    }
    for (const u of users) {
      const k = bucket(u.createdAt);
      if (!days[k]) continue;
      if (u.role === UserRole.PASSENGER) days[k].pax += 1;
      if (u.role === UserRole.DRIVER) days[k].drv += 1;
    }

    const funnel = {
      requested: rides.length,
      withBids: rides.filter((r) => r.offers.length > 0).length,
      accepted: rides.filter((r) => r.selectedOfferId).length,
      paid: rides.filter((r) =>
        r.payments.some((p) => /succeed|captur/i.test(p.status)),
      ).length,
      started: rides.filter((r) =>
        r.events.some(
          (e) =>
            e.toStatus === RideStatus.TRIP_STARTED ||
            e.toStatus === RideStatus.IN_PROGRESS,
        ),
      ).length,
      completed: rides.filter((r) => r.status === RideStatus.COMPLETED).length,
    };

    const serviceType: Record<string, number> = {};
    for (const r of rides) {
      serviceType[r.serviceType] = (serviceType[r.serviceType] ?? 0) + 1;
    }
    const cancelReasons: Record<string, number> = {};
    for (const r of rides) {
      if (!CANCELLED.includes(r.status)) continue;
      const ev = r.events.find((e) => CANCELLED.includes(e.toStatus));
      const payload = ev?.payload as Record<string, unknown> | null;
      const reason = String(payload?.reason ?? r.status ?? 'Unspecified');
      cancelReasons[reason] = (cancelReasons[reason] ?? 0) + 1;
    }

    let bidSum = 0;
    let bidN = 0;
    const ttfb: number[] = [];
    const ttab: number[] = [];
    for (const r of rides) {
      if (!r.offers.length) continue;
      const first = r.offers.reduce((a, b) =>
        a.createdAt < b.createdAt ? a : b,
      );
      ttfb.push(first.createdAt.getTime() - r.createdAt.getTime());
      for (const o of r.offers) {
        bidSum += asNum(o.bidAmount);
        bidN += 1;
      }
      const sel = r.offers.find((o) => o.status === 'SELECTED');
      if (sel) ttab.push(sel.createdAt.getTime() - r.createdAt.getTime());
    }

    const geo = rides.slice(0, 500).map((r) => ({
      lat: r.fromLat,
      lng: r.fromLng,
      status: r.status,
      serviceType: r.serviceType,
    }));

    const approved = docs.filter((d) => d.status === 'APPROVED').length;
    const kycRate = docs.length
      ? Math.round((approved / docs.length) * 1000) / 10
      : 0;

    const trend = Object.entries(days)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, v]) => ({ date, ...v }));

    return {
      metric,
      trend,
      funnel,
      serviceType,
      cancelReasons,
      avgBidAmount: bidN ? Math.round((bidSum / bidN) * 100) / 100 : 0,
      avgMsToFirstBid: ttfb.length
        ? Math.round(ttfb.reduce((a, b) => a + b, 0) / ttfb.length)
        : 0,
      avgMsToAcceptedBid: ttab.length
        ? Math.round(ttab.reduce((a, b) => a + b, 0) / ttab.length)
        : 0,
      kycApprovalRate: kycRate,
      geo,
    };
  }

  // ---------- Search ----------

  async search(q: string) {
    const query = q.trim();
    if (query.length < 2)
      return { users: [], rides: [], payments: [], vehicles: [], promos: [] };
    const contains = { contains: query, mode: 'insensitive' as const };
    const rideIdHint = query.replace(/^CG-RIDE-/i, '');

    const [users, rides, payments, vehicles, promos] = await Promise.all([
      this.prisma.user.findMany({
        where: {
          OR: [
            { id: query },
            { email: contains },
            { phoneE164: contains },
            { passengerProfile: { fullName: contains } },
            { driverProfile: { fullName: contains } },
          ],
        },
        take: 8,
        select: {
          id: true,
          email: true,
          phoneE164: true,
          role: true,
          isSuspended: true,
          passengerProfile: { select: { fullName: true } },
          driverProfile: { select: { fullName: true } },
        },
      }),
      this.prisma.ride.findMany({
        where: {
          OR: [
            { id: { contains: rideIdHint, mode: 'insensitive' } },
            { fromLabel: contains },
            { toLabel: contains },
          ],
        },
        take: 8,
        select: {
          id: true,
          status: true,
          fromLabel: true,
          toLabel: true,
          serviceType: true,
          createdAt: true,
        },
      }),
      this.prisma.payment.findMany({
        where: {
          OR: [{ id: query }, { providerRef: contains }],
        },
        take: 8,
        select: {
          id: true,
          amount: true,
          currency: true,
          status: true,
          providerRef: true,
          rideId: true,
        },
      }),
      this.prisma.vehicle.findMany({
        where: { OR: [{ plate: contains }, { name: contains }] },
        take: 8,
        select: {
          id: true,
          plate: true,
          name: true,
          vehicleClass: true,
          driverId: true,
          driver: { select: { fullName: true, userId: true } },
        },
      }),
      this.prisma.promoCode.findMany({
        where: { code: contains },
        take: 5,
      }),
    ]);

    return {
      users: users.map((u) => ({
        ...u,
        label:
          u.passengerProfile?.fullName ||
          u.driverProfile?.fullName ||
          u.email ||
          u.phoneE164,
      })),
      rides: rides.map((r) => ({ ...r, publicCode: ridePublicCode(r.id) })),
      payments,
      vehicles,
      promos,
    };
  }

  // ---------- Users / 360 ----------

  private buildUserWhere(params: {
    role?: string;
    q?: string;
    suspended?: string;
    status?: string;
    kyc?: string;
    phoneVerified?: string;
    watchlisted?: string;
    vip?: string;
    hasOpenCase?: string;
    registeredFrom?: string;
    registeredTo?: string;
    lastActiveFrom?: string;
    lastActiveTo?: string;
  }): Prisma.UserWhereInput {
    const where: Prisma.UserWhereInput = {};
    const and: Prisma.UserWhereInput[] = [];

    if (params.role) {
      const r = params.role.toUpperCase();
      if (r === 'DUAL') {
        and.push({
          passengerProfile: { isNot: null },
          driverProfile: { isNot: null },
        });
      } else if (r === 'DRIVER') {
        and.push({
          OR: [{ role: UserRole.DRIVER }, { driverProfile: { isNot: null } }],
        });
      } else if (r === 'PASSENGER') {
        and.push({
          OR: [
            { role: UserRole.PASSENGER },
            { passengerProfile: { isNot: null } },
          ],
        });
      } else if (Object.values(UserRole).includes(params.role as UserRole)) {
        where.role = params.role as UserRole;
      }
    }

    const status = (params.status || '').toLowerCase();
    if (status === 'archived') {
      where.archivedAt = { not: null };
    } else if (status === 'anonymized') {
      where.anonymizedAt = { not: null };
    } else if (status === 'suspended' || params.suspended === 'true') {
      where.isSuspended = true;
      where.archivedAt = null;
    } else if (status === 'active' || params.suspended === 'false') {
      where.isSuspended = false;
      where.archivedAt = null;
    } else {
      // Default directory hides archived accounts
      where.archivedAt = null;
    }

    if (params.phoneVerified === 'true') {
      where.phoneVerifiedAt = { not: null };
    } else if (params.phoneVerified === 'false') {
      where.phoneVerifiedAt = null;
    }

    if (params.kyc) {
      const kyc = params.kyc.toUpperCase();
      if (
        Object.values(DriverApprovalStatus).includes(
          kyc as DriverApprovalStatus,
        )
      ) {
        and.push({
          driverProfile: { approvalStatus: kyc as DriverApprovalStatus },
        });
      } else if (kyc === 'NOT_STARTED' || kyc === 'NONE') {
        and.push({
          role: UserRole.DRIVER,
          OR: [
            { driverProfile: null },
            {
              driverProfile: {
                approvalStatus: DriverApprovalStatus.PENDING_KYC,
                kycSubmittedAt: null,
              },
            },
          ],
        });
      }
    }

    if (params.watchlisted === 'true') {
      and.push({ watchlistEntries: { some: {} } });
    } else if (params.watchlisted === 'false') {
      and.push({ watchlistEntries: { none: {} } });
    }

    if (params.vip === 'true') {
      and.push({ passengerProfile: { isVip: true } });
    }

    if (params.hasOpenCase === 'true') {
      const openStatuses = [
        SupportCaseStatus.OPEN,
        SupportCaseStatus.PENDING,
        SupportCaseStatus.UNDER_REVIEW,
        SupportCaseStatus.ASSIGNED,
        SupportCaseStatus.ESCALATED,
        SupportCaseStatus.LEGAL_ISSUE,
      ];
      and.push({
        OR: [
          {
            passengerProfile: {
              supportCases: { some: { status: { in: openStatuses } } },
            },
          },
          {
            driverProfile: {
              supportCases: { some: { status: { in: openStatuses } } },
            },
          },
        ],
      });
    }

    if (params.registeredFrom || params.registeredTo) {
      where.createdAt = {};
      if (params.registeredFrom)
        where.createdAt.gte = new Date(params.registeredFrom);
      if (params.registeredTo)
        where.createdAt.lte = new Date(params.registeredTo);
    }

    if (params.lastActiveFrom || params.lastActiveTo) {
      const lastSeen: Prisma.DateTimeFilter = {};
      if (params.lastActiveFrom) lastSeen.gte = new Date(params.lastActiveFrom);
      if (params.lastActiveTo) lastSeen.lte = new Date(params.lastActiveTo);
      and.push({
        sessions: { some: { revokedAt: null, lastSeenAt: lastSeen } },
      });
    }

    if (params.q?.trim()) {
      const q = params.q.trim();
      const contains = { contains: q, mode: 'insensitive' as const };
      and.push({
        OR: [
          { id: q },
          { email: contains },
          { phoneE164: contains },
          { passengerProfile: { id: q } },
          { passengerProfile: { fullName: contains } },
          { driverProfile: { id: q } },
          { driverProfile: { fullName: contains } },
          { driverProfile: { vehicles: { some: { plate: contains } } } },
          {
            passengerProfile: {
              rides: {
                some: { OR: [{ id: { contains: q, mode: 'insensitive' } }] },
              },
            },
          },
          {
            driverProfile: {
              offers: {
                some: {
                  ride: { id: { contains: q, mode: 'insensitive' } },
                },
              },
            },
          },
        ],
      });
    }

    if (and.length) where.AND = and;
    return where;
  }

  async userStats() {
    const startToday = startOfUtcDay(new Date());
    const startWeek = new Date(startToday);
    startWeek.setUTCDate(startWeek.getUTCDate() - 7);

    const [
      total,
      passengers,
      drivers,
      admins,
      active,
      suspended,
      phoneUnverified,
      kycPending,
      kycInReview,
      kycActionRequired,
      watchlisted,
      newToday,
      newThisWeek,
      openCasesUsers,
      dualRole,
    ] = await Promise.all([
      this.reporting.user.count(),
      this.reporting.user.count({
        where: {
          OR: [
            { role: UserRole.PASSENGER },
            { passengerProfile: { isNot: null } },
          ],
        },
      }),
      this.reporting.user.count({
        where: {
          OR: [{ role: UserRole.DRIVER }, { driverProfile: { isNot: null } }],
        },
      }),
      this.reporting.user.count({
        where: { role: { in: [UserRole.ADMIN, UserRole.SUPER_ADMIN] } },
      }),
      this.reporting.user.count({ where: { isSuspended: false } }),
      this.reporting.user.count({ where: { isSuspended: true } }),
      this.reporting.user.count({ where: { phoneVerifiedAt: null } }),
      this.reporting.driverProfile.count({
        where: { approvalStatus: DriverApprovalStatus.PENDING_KYC },
      }),
      this.reporting.driverProfile.count({
        where: { approvalStatus: DriverApprovalStatus.IN_REVIEW },
      }),
      this.reporting.driverProfile.count({
        where: { approvalStatus: DriverApprovalStatus.ACTION_REQUIRED },
      }),
      this.prisma.watchlistEntry.count(),
      this.reporting.user.count({ where: { createdAt: { gte: startToday } } }),
      this.reporting.user.count({ where: { createdAt: { gte: startWeek } } }),
      this.prisma.supportCase.count({
        where: {
          status: {
            in: [
              SupportCaseStatus.OPEN,
              SupportCaseStatus.PENDING,
              SupportCaseStatus.UNDER_REVIEW,
              SupportCaseStatus.ASSIGNED,
              SupportCaseStatus.ESCALATED,
              SupportCaseStatus.LEGAL_ISSUE,
            ],
          },
        },
      }),
      this.reporting.user.count({
        where: {
          passengerProfile: { isNot: null },
          driverProfile: { isNot: null },
        },
      }),
    ]);

    return {
      total,
      passengers,
      drivers,
      dualRole,
      admins,
      active,
      suspended,
      pendingVerification: phoneUnverified,
      kycPending: kycPending + kycInReview + kycActionRequired,
      kycAwaiting: kycPending,
      kycInReview,
      kycActionRequired,
      watchlisted,
      blocked: 0,
      newToday,
      newThisWeek,
      openCases: openCasesUsers,
    };
  }

  async listUsers(params: {
    role?: string;
    q?: string;
    suspended?: string;
    status?: string;
    kyc?: string;
    phoneVerified?: string;
    watchlisted?: string;
    vip?: string;
    hasOpenCase?: string;
    registeredFrom?: string;
    registeredTo?: string;
    lastActiveFrom?: string;
    lastActiveTo?: string;
    page?: number;
    pageSize?: number;
    take?: number;
    sort?: string;
    order?: string;
  }) {
    const where = this.buildUserWhere(params);
    const paginated = params.page != null || params.pageSize != null;
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(
      Math.max(params.pageSize ?? params.take ?? 25, 1),
      100,
    );
    const skip = paginated ? (page - 1) * pageSize : 0;
    const take = paginated ? pageSize : Math.min(params.take ?? 80, 200);

    const sortKey = (params.sort || 'createdAt').toLowerCase();
    const order = params.order?.toLowerCase() === 'asc' ? 'asc' : 'desc';
    const orderBy: Prisma.UserOrderByWithRelationInput =
      sortKey === 'email'
        ? { email: order }
        : sortKey === 'role'
          ? { role: order }
          : { createdAt: order };

    const select = {
      id: true,
      email: true,
      phoneE164: true,
      phoneVerifiedAt: true,
      role: true,
      isSuspended: true,
      archivedAt: true,
      anonymizedAt: true,
      createdAt: true,
      updatedAt: true,
      passengerProfile: {
        select: {
          id: true,
          fullName: true,
          isVip: true,
          vipRequestedAt: true,
          language: true,
          avatarStorageKey: true,
          _count: { select: { rides: true } },
        },
      },
      driverProfile: {
        select: {
          id: true,
          fullName: true,
          approvalStatus: true,
          isActivated: true,
          baseLocation: true,
          kycSubmittedAt: true,
          avatarStorageKey: true,
          vehicles: { take: 1, select: { plate: true, vehicleClass: true } },
        },
      },
      sessions: {
        where: { revokedAt: null },
        orderBy: { lastSeenAt: 'desc' as const },
        take: 1,
        select: { lastSeenAt: true, ip: true, userAgent: true, deviceId: true },
      },
      watchlistEntries: { select: { id: true, reason: true }, take: 1 },
      riskFlags: {
        where: { open: true },
        select: { id: true, severity: true },
        take: 5,
      },
      _count: {
        select: {
          sessions: true,
          riskFlags: true,
        },
      },
    } satisfies Prisma.UserSelect;

    const [total, rows] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        skip,
        take,
        orderBy,
        select,
      }),
    ]);

    const items = rows.map((u) => {
      const name =
        u.passengerProfile?.fullName ||
        u.driverProfile?.fullName ||
        u.email ||
        u.phoneE164 ||
        '—';
      const openRisk = u.riskFlags.length;
      const watchlisted = u.watchlistEntries.length > 0;
      let riskBand: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' = 'LOW';
      if (u.isSuspended || openRisk >= 3) riskBand = 'CRITICAL';
      else if (openRisk >= 2 || watchlisted) riskBand = 'HIGH';
      else if (openRisk === 1) riskBand = 'MEDIUM';

      const avatarStorageKey =
        u.passengerProfile?.avatarStorageKey ??
        u.driverProfile?.avatarStorageKey ??
        null;

      const hasPassengerProfile = Boolean(u.passengerProfile);
      const hasDriverProfile = Boolean(u.driverProfile);
      const isDualRole = hasPassengerProfile && hasDriverProfile;
      const roles: string[] = [];
      if (u.role === UserRole.SUPER_ADMIN) roles.push('SUPER_ADMIN');
      else if (u.role === UserRole.ADMIN) roles.push('ADMIN');
      else {
        if (hasDriverProfile || u.role === UserRole.DRIVER)
          roles.push('DRIVER');
        if (hasPassengerProfile || u.role === UserRole.PASSENGER)
          roles.push('PASSENGER');
      }

      return {
        ...u,
        isDualRole,
        hasPassengerProfile,
        hasDriverProfile,
        roles,
        displayName: name,
        accountStatus: u.archivedAt
          ? 'ARCHIVED'
          : u.anonymizedAt
            ? 'ANONYMIZED'
            : u.isSuspended
              ? 'SUSPENDED'
              : 'ACTIVE',
        kycStatus: u.driverProfile?.approvalStatus ?? null,
        rideCount: u.passengerProfile?._count.rides ?? null,
        lastActiveAt: u.sessions[0]?.lastSeenAt ?? null,
        location: u.driverProfile?.baseLocation || null,
        plate: u.driverProfile?.vehicles[0]?.plate ?? null,
        watchlisted,
        riskBand,
        riskOpen: openRisk,
        avatarStorageKey,
        hasAvatar: Boolean(avatarStorageKey),
        /** Same-origin admin proxy — fetch with Bearer; do not use MinIO signed URLs. */
        avatarPath: avatarStorageKey ? `/admin/users/${u.id}/avatar` : null,
      };
    });

    if (!paginated) return items;

    return {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async bulkSetSuspended(
    adminId: string,
    userIds: string[],
    isSuspended: boolean,
    reason: string,
    ip?: string,
  ) {
    if (!userIds.length) throw new BadRequestException('No users selected');
    if (!reason || reason.trim().length < 4) {
      throw new BadRequestException('Reason required (min 4 characters)');
    }
    const unique = [...new Set(userIds)].slice(0, 100);
    const results: Array<{ id: string; ok: boolean; error?: string }> = [];
    for (const id of unique) {
      try {
        await this.setSuspended(adminId, id, isSuspended, reason.trim(), ip);
        results.push({ id, ok: true });
      } catch (e) {
        results.push({
          id,
          ok: false,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    return {
      processed: results.length,
      succeeded: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    };
  }

  async user360(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        passengerProfile: true,
        driverProfile: {
          include: {
            vehicles: true,
            documents: { orderBy: { createdAt: 'desc' }, take: 12 },
            locationCurrent: true,
            operatingZones: { orderBy: { updatedAt: 'desc' } },
          },
        },
        sessions: { orderBy: { lastSeenAt: 'desc' }, take: 20 },
        riskFlags: { where: { open: true } },
        watchlistEntries: true,
      },
    });
    if (!user) throw new NotFoundException('User not found');

    const driverRidesWhere: Prisma.RideWhereInput[] = user.driverProfile
      ? [
          { assignedDriverId: user.driverProfile.id },
          { originalDriverId: user.driverProfile.id },
          { selectedOffer: { driverId: user.driverProfile.id } },
          { offers: { some: { driverId: user.driverProfile.id } } },
        ]
      : [];

    const passengerRidesWhere: Prisma.RideWhereInput[] = user.passengerProfile
      ? [{ passengerId: user.passengerProfile.id }]
      : [];

    const rideWhere: Prisma.RideWhereInput =
      driverRidesWhere.length && passengerRidesWhere.length
        ? {
            OR: [...passengerRidesWhere, ...driverRidesWhere],
          }
        : passengerRidesWhere.length
          ? passengerRidesWhere[0]
          : driverRidesWhere.length
            ? { OR: driverRidesWhere }
            : { id: '__none__' };

    const rides = await this.prisma.ride.findMany({
      where: rideWhere,
      orderBy: { createdAt: 'desc' },
      take: 40,
      include: { payments: true, ratings: true, offers: true },
    });
    const payments = rides.flatMap((r) => r.payments);
    const refunds = await this.prisma.refund.findMany({
      where: { paymentId: { in: payments.map((p) => p.id) } },
    });
    const ratings = await this.prisma.rating.findMany({
      where: { OR: [{ fromUserId: userId }, { toUserId: userId }] },
      take: 20,
      orderBy: { createdAt: 'desc' },
    });
    const flagged = await this.prisma.chatMessage.findMany({
      where: { senderId: userId, flagged: true },
      take: 20,
    });
    const cases = await this.prisma.supportCase.findMany({
      where: {
        OR: [
          { passengerProfileId: user.passengerProfile?.id },
          { driverProfileId: user.driverProfile?.id },
          { createdById: userId },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    const audits = await this.prisma.auditLog.findMany({
      where: { OR: [{ actorId: userId }, { resourceId: userId }] },
      orderBy: { createdAt: 'desc' },
      take: 40,
    });
    const notes = await this.prisma.userInternalNote.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 30,
      include: { author: { select: { id: true, email: true } } },
    });
    const tags = await this.prisma.userTagAssignment.findMany({
      where: { userId },
      include: { tag: true },
    });

    // Uncapped status counts across all rides for this user
    const rideStatusGroups = await this.prisma.ride.groupBy({
      by: ['status'],
      where: rideWhere,
      _count: { _all: true },
    });
    const totalRidesCount = rideStatusGroups.reduce(
      (s, g) => s + g._count._all,
      0,
    );
    const completed = rideStatusGroups
      .filter((g) => g.status === RideStatus.COMPLETED)
      .reduce((s, g) => s + g._count._all, 0);
    const cancelled = rideStatusGroups
      .filter((g) => CANCELLED.includes(g.status))
      .reduce((s, g) => s + g._count._all, 0);
    const unfulfilled = rideStatusGroups
      .filter((g) => UNFULFILLED.includes(g.status))
      .reduce((s, g) => s + g._count._all, 0);

    // Passenger spend: strictly succeeded payments (minus succeeded refunds) on rides where this user is the PASSENGER
    let spend = 0;
    if (user.passengerProfile) {
      const [paxPayAgg, paxRefundAgg] = await Promise.all([
        this.prisma.payment.aggregate({
          where: {
            ride: { passengerId: user.passengerProfile.id },
            status: { in: ['succeeded', 'SUCCEEDED', 'captured', 'CAPTURED'] },
          },
          _sum: { amount: true },
        }),
        this.prisma.refund.aggregate({
          where: {
            payment: { ride: { passengerId: user.passengerProfile.id } },
            status: 'succeeded',
          },
          _sum: { amount: true },
        }),
      ]);
      spend = Math.max(
        0,
        asNum(paxPayAgg._sum.amount) - asNum(paxRefundAgg._sum.amount),
      );
    }

    // Driver earnings: strictly synchronized with Driver Wallet (completed driver rides + wallet adjustments),
    // never including cancelled rides or rides where this user was the passenger.
    let earnings = 0;
    if (user.driverProfile) {
      const driverId = user.driverProfile.id;
      const walletCurrency = (
        process.env.WALLET_CURRENCY ?? 'CAD'
      ).toUpperCase();
      if (this.wallet) {
        await this.wallet.reconcileDriverCompletedRides(driverId);
        const balances = await this.wallet.computeBalances(
          driverId,
          walletCurrency,
        );
        earnings = asNum(balances.lifetimeEarned.toFixed(2));
      } else {
        const driverCompletedRides = await this.prisma.ride.findMany({
          where: { assignedDriverId: driverId, status: RideStatus.COMPLETED },
          select: { priceSnapshot: true },
        });
        earnings = driverCompletedRides.reduce(
          (s, r) => s + snapField(r.priceSnapshot, 'driverEarning'),
          0,
        );
      }
    }
    const avgRating =
      ratings.length === 0
        ? null
        : Math.round(
            (ratings.reduce((s, r) => s + r.stars, 0) / ratings.length) * 10,
          ) / 10;

    const timeline: Array<{ at: string; kind: string; label: string }> = [
      {
        at: user.createdAt.toISOString(),
        kind: 'registered',
        label: 'Registered',
      },
    ];
    if (user.phoneVerifiedAt) {
      timeline.push({
        at: user.phoneVerifiedAt.toISOString(),
        kind: 'verified',
        label: 'Verified phone',
      });
    }
    for (const d of user.driverProfile?.documents ?? []) {
      timeline.push({
        at: d.createdAt.toISOString(),
        kind: 'kyc',
        label: `KYC ${d.docType} ${d.status}`,
      });
    }
    for (const r of rides.slice(0, 15)) {
      timeline.push({
        at: r.createdAt.toISOString(),
        kind: 'ride',
        label: `Ride ${ridePublicCode(r.id)} ${r.status}`,
      });
    }
    for (const a of audits.slice(0, 15)) {
      timeline.push({
        at: a.createdAt.toISOString(),
        kind: 'admin',
        label: a.action,
      });
    }
    timeline.sort((a, b) => a.at.localeCompare(b.at));

    const score = this.riskScoreFromSignals({
      cancelled,
      completed,
      failedPay: payments.filter((p) => /fail/i.test(p.status)).length,
      flagged: flagged.length,
      refunds: refunds.length,
      suspended: user.isSuspended,
    });

    const { passwordHash: _ph, adminTotpSecret: _totp, ...safe } = user;
    const avatarStorageKey =
      user.passengerProfile?.avatarStorageKey ??
      user.driverProfile?.avatarStorageKey ??
      null;
    const hasPassengerProfile = Boolean(user.passengerProfile);
    const hasDriverProfile = Boolean(user.driverProfile);
    const isDualRole = hasPassengerProfile && hasDriverProfile;
    const roles: string[] = [];
    if (user.role === UserRole.SUPER_ADMIN) roles.push('SUPER_ADMIN');
    else if (user.role === UserRole.ADMIN) roles.push('ADMIN');
    else {
      if (hasDriverProfile || user.role === UserRole.DRIVER)
        roles.push('DRIVER');
      if (hasPassengerProfile || user.role === UserRole.PASSENGER)
        roles.push('PASSENGER');
    }

    return {
      user: safe,
      isDualRole,
      hasPassengerProfile,
      hasDriverProfile,
      roles,
      avatarStorageKey,
      hasAvatar: Boolean(avatarStorageKey),
      avatarPath: avatarStorageKey ? `/admin/users/${user.id}/avatar` : null,
      marketplace: {
        rides: totalRidesCount,
        completed,
        cancelled,
        unfulfilled,
        spend: Math.round(spend * 100) / 100,
        earnings: Math.round(earnings * 100) / 100,
        avgRating,
      },
      rides: rides.slice(0, 40).map((r) => ({
        id: r.id,
        publicCode: ridePublicCode(r.id),
        status: r.status,
        serviceType: r.serviceType,
        fromLabel: r.fromLabel,
        toLabel: r.toLabel,
        createdAt: r.createdAt,
        pickupAt: r.pickupAt,
        assignedDriverId: r.assignedDriverId,
        offerCount: r.offers?.length ?? 0,
        fare:
          snapField(r.priceSnapshot, 'total') ||
          snapField(r.priceSnapshot, 'passengerTotal'),
        currency:
          (r.priceSnapshot as { currency?: string } | null)?.currency ?? 'CAD',
      })),
      payments: payments.slice(0, 30),
      refunds,
      ratings,
      flaggedChats: flagged,
      cases,
      notes,
      tags,
      timeline,
      risk: score,
    };
  }

  private riskScoreFromSignals(s: {
    cancelled: number;
    completed: number;
    failedPay: number;
    flagged: number;
    refunds: number;
    suspended: boolean;
  }) {
    let pts = 0;
    if (s.suspended) pts += 40;
    if (s.cancelled > 3) pts += 15;
    if (s.completed > 0 && s.cancelled / (s.completed + s.cancelled) > 0.4)
      pts += 20;
    pts += Math.min(20, s.failedPay * 5);
    pts += Math.min(15, s.flagged * 5);
    pts += Math.min(20, s.refunds * 8);
    const band =
      pts >= 70
        ? 'CRITICAL'
        : pts >= 45
          ? 'HIGH'
          : pts >= 20
            ? 'MEDIUM'
            : 'LOW';
    return { score: pts, band };
  }

  async setSuspended(
    adminId: string,
    userId: string,
    isSuspended: boolean,
    reason: string,
    ip?: string,
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (user.role === UserRole.SUPER_ADMIN && isSuspended) {
      throw new ForbiddenException('Cannot suspend Super Admin');
    }
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { isSuspended },
    });
    if (isSuspended) {
      await this.prisma.userSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    await this.audit(
      adminId,
      isSuspended ? 'USER_SUSPEND' : 'USER_UNSUSPEND',
      'User',
      userId,
      {
        ip,
        reason,
        before: { isSuspended: user.isSuspended },
        after: { isSuspended },
      },
    );
    return { id: updated.id, isSuspended: updated.isSuspended };
  }

  async createUser(adminId: string, dto: AdminCreateUserDto, ip?: string) {
    if (dto.role !== UserRole.PASSENGER && dto.role !== UserRole.DRIVER) {
      throw new BadRequestException('Role must be PASSENGER or DRIVER');
    }

    const enteredName = (dto.fullName ?? '').trim();
    if (!enteredName) {
      throw new BadRequestException('Full name is required');
    }
    // The prefix marks the account on every screen that shows a name.
    const fullName = dto.isTestAccount ? `TEST ${enteredName}` : enteredName;

    const phoneE164 = (dto.phoneE164 ?? '').trim();
    if (!phoneE164 || !/^\+[1-9]\d{7,14}$/.test(phoneE164)) {
      throw new BadRequestException(
        'Phone number must be in E.164 format (e.g. +14165551234)',
      );
    }

    const email = dto.email?.trim().toLowerCase() || null;

    // Check email uniqueness and cross-app role separation
    if (email) {
      const existingByEmail = await this.prisma.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
        include: { passengerProfile: true, driverProfile: true },
      });
      if (existingByEmail) {
        if (
          existingByEmail.role === UserRole.DRIVER ||
          existingByEmail.driverProfile
        ) {
          throw new ConflictException(
            'This email address is already registered with a Driver account and cannot be used for a Passenger account.',
          );
        }
        if (
          existingByEmail.role === UserRole.PASSENGER ||
          existingByEmail.passengerProfile
        ) {
          throw new ConflictException(
            'This email address is already registered with a Passenger account and cannot be used for a Driver account.',
          );
        }
        throw new ConflictException('This email is already in use.');
      }
    }

    // Check phone uniqueness and cross-app role separation
    const existingByPhone = await this.prisma.user.findFirst({
      where: { phoneE164 },
      include: { passengerProfile: true, driverProfile: true },
    });
    if (existingByPhone) {
      if (
        existingByPhone.role === UserRole.DRIVER ||
        existingByPhone.driverProfile
      ) {
        throw new ConflictException(
          'This phone number is already registered with a Driver account.',
        );
      }
      if (
        existingByPhone.role === UserRole.PASSENGER ||
        existingByPhone.passengerProfile
      ) {
        throw new ConflictException(
          'This phone number is already registered with a Passenger account.',
        );
      }
      throw new ConflictException('This phone number is already in use.');
    }

    // Password handling
    let rawPassword = (dto.password ?? '').trim();
    if (rawPassword) {
      if (rawPassword.length < 8) {
        throw new BadRequestException('Password must be at least 8 characters');
      }
    } else {
      rawPassword = `CR-${randomBytes(6).toString('hex')}`;
    }

    const passwordHash = await this.passwords.hash(rawPassword);
    const phoneVerifiedAt = dto.phoneVerified !== false ? new Date() : null;
    const isTestAccount = dto.isTestAccount === true;
    if (isTestAccount) {
      const actor = await this.prisma.user.findUnique({
        where: { id: adminId },
        select: { adminRole: { select: { slug: true } } },
      });
      if (actor?.adminRole?.slug !== 'super-admin') {
        throw new ForbiddenException(
          'Only a Super Admin can create test accounts',
        );
      }
    }

    let user;
    if (dto.role === UserRole.PASSENGER) {
      user = await this.prisma.user.create({
        data: {
          email,
          phoneE164,
          passwordHash,
          role: UserRole.PASSENGER,
          phoneVerifiedAt,
          isTestAccount,
          passengerProfile: {
            create: {
              fullName,
              isVip: Boolean(dto.isVip),
            },
          },
        },
        include: {
          passengerProfile: true,
        },
      });
    } else {
      const approvalStatus =
        dto.approvalStatus ?? DriverApprovalStatus.APPROVED;
      const isActivated =
        dto.isActivated !== undefined
          ? dto.isActivated
          : approvalStatus === DriverApprovalStatus.APPROVED;

      const vehiclePlate = dto.vehiclePlate?.trim().toUpperCase();
      user = await this.prisma.user.create({
        data: {
          email,
          phoneE164,
          passwordHash,
          role: UserRole.DRIVER,
          phoneVerifiedAt,
          isTestAccount,
          driverProfile: {
            create: {
              fullName,
              legalName: fullName,
              approvalStatus,
              isActivated,
              drivingEnabled: isActivated,
              baseLocation: dto.baseLocation?.trim() ?? '',
              ...(vehiclePlate
                ? {
                    vehicles: {
                      create: {
                        name:
                          `${dto.vehicleMake ?? ''} ${dto.vehicleModel ?? ''}`.trim() ||
                          'Primary Vehicle',
                        make: dto.vehicleMake?.trim() ?? null,
                        model: dto.vehicleModel?.trim() ?? null,
                        year: dto.vehicleYear ? Number(dto.vehicleYear) : null,
                        color: dto.vehicleColor?.trim() ?? '',
                        plate: vehiclePlate,
                        vehicleClass:
                          dto.vehicleClass?.trim().toLowerCase() || 'sedan',
                        isDefault: true,
                        isActive: true,
                        approvalStatus:
                          approvalStatus === DriverApprovalStatus.APPROVED
                            ? 'APPROVED'
                            : 'PENDING',
                        // A test driver can bid without an inspection review.
                        ...(isTestAccount &&
                        approvalStatus === DriverApprovalStatus.APPROVED
                          ? { inspectionStatus: 'APPROVED' }
                          : {}),
                      },
                    },
                  }
                : {}),
            },
          },
        },
        include: {
          driverProfile: {
            include: {
              vehicles: true,
            },
          },
        },
      });
    }

    await this.audit(adminId, 'USER_CREATE', 'User', user.id, {
      ip,
      meta: {
        role: user.role,
        fullName,
        phoneE164,
        email,
        phoneVerified: Boolean(phoneVerifiedAt),
        approvalStatus: dto.approvalStatus,
        isTestAccount,
      },
    });

    return {
      id: user.id,
      role: user.role,
      fullName,
      email: user.email,
      phoneE164: user.phoneE164,
      temporaryPassword: rawPassword,
      phoneVerified: Boolean(user.phoneVerifiedAt),
      createdAt: user.createdAt,
      passengerProfile: (user as any).passengerProfile ?? null,
      driverProfile: (user as any).driverProfile ?? null,
    };
  }

  async resetUserPassword(
    adminId: string,
    userId: string,
    dto: { newPassword?: string; reason: string; revokeSessions?: boolean },
    ip?: string,
  ) {
    const [admin, user] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: adminId } }),
      this.prisma.user.findUnique({ where: { id: userId } }),
    ]);
    if (!user) throw new NotFoundException('User not found');
    if (user.anonymizedAt) {
      throw new BadRequestException(
        'Cannot reset password for an anonymized account',
      );
    }
    if (user.role === UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Cannot reset Super Admin password');
    }
    if (user.role === UserRole.ADMIN && admin?.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException(
        'Only Super Admin can reset an admin password',
      );
    }

    const generated = !dto.newPassword?.trim();
    const plain =
      dto.newPassword?.trim() || `Cg-${randomBytes(9).toString('base64url')}`;
    if (plain.length < 8) {
      throw new BadRequestException('Password must be at least 8 characters');
    }

    const passwordHash = await this.passwords.hash(plain);
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash },
    });

    const revokeSessions = dto.revokeSessions !== false;
    if (revokeSessions) {
      await this.tokens.revokeAllForUser(userId);
    }

    await this.audit(adminId, 'USER_PASSWORD_RESET', 'User', userId, {
      ip,
      reason: dto.reason,
      meta: { generated, sessionsRevoked: revokeSessions },
    });

    return {
      ok: true as const,
      sessionsRevoked: revokeSessions,
      ...(generated ? { temporaryPassword: plain } : {}),
    };
  }

  private async userLifecycleImpact(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        passengerProfile: { select: { id: true, fullName: true } },
        driverProfile: {
          select: { id: true, fullName: true, isActivated: true },
        },
      },
    });
    if (!user) throw new NotFoundException('User not found');

    const passengerId = user.passengerProfile?.id;
    const driverId = user.driverProfile?.id;

    const paymentWhere: Prisma.PaymentWhereInput[] = [];
    if (passengerId) paymentWhere.push({ ride: { passengerId } });
    if (driverId) paymentWhere.push({ ride: { assignedDriverId: driverId } });

    const [
      passengerRides,
      activePassengerRides,
      driverAssigned,
      activeDriverRides,
      payments,
      refunds,
      openCases,
      walletEntries,
      walletPayouts,
    ] = await Promise.all([
      passengerId
        ? this.prisma.ride.count({ where: { passengerId } })
        : Promise.resolve(0),
      passengerId
        ? this.prisma.ride.count({
            where: { passengerId, status: { in: ACTIVE_TRIP } },
          })
        : Promise.resolve(0),
      driverId
        ? this.prisma.ride.count({ where: { assignedDriverId: driverId } })
        : Promise.resolve(0),
      driverId
        ? this.prisma.ride.count({
            where: { assignedDriverId: driverId, status: { in: ACTIVE_TRIP } },
          })
        : Promise.resolve(0),
      paymentWhere.length
        ? this.prisma.payment.count({ where: { OR: paymentWhere } })
        : Promise.resolve(0),
      this.prisma.refund.count({
        where: { requestedById: userId },
      }),
      this.prisma.supportCase.count({
        where: {
          OR: [
            ...(passengerId ? [{ passengerProfileId: passengerId }] : []),
            ...(driverId ? [{ driverProfileId: driverId }] : []),
            { createdById: userId },
          ],
        },
      }),
      driverId
        ? this.prisma.driverWalletEntry.count({ where: { driverId } })
        : Promise.resolve(0),
      driverId
        ? this.prisma.driverPayout.count({ where: { driverId } })
        : Promise.resolve(0),
    ]);

    const hasMarketplaceHistory =
      passengerRides +
        driverAssigned +
        payments +
        refunds +
        walletEntries +
        walletPayouts >
      0;
    const hasActiveTrip = activePassengerRides + activeDriverRides > 0;
    const canHardDelete =
      !hasMarketplaceHistory &&
      user.role !== UserRole.SUPER_ADMIN &&
      user.role !== UserRole.ADMIN;

    return {
      user: {
        id: user.id,
        role: user.role,
        email: user.email,
        phoneE164: user.phoneE164,
        isSuspended: user.isSuspended,
        archivedAt: user.archivedAt,
        anonymizedAt: user.anonymizedAt,
        displayName:
          user.passengerProfile?.fullName ||
          user.driverProfile?.fullName ||
          user.email ||
          user.id,
      },
      counts: {
        passengerRides,
        driverAssignedRides: driverAssigned,
        activeTrips: activePassengerRides + activeDriverRides,
        payments,
        refunds,
        openCases,
        walletEntries,
        walletPayouts,
      },
      warnings: [
        hasActiveTrip
          ? 'User has an active trip — resolve or cancel it before destructive actions.'
          : null,
        hasMarketplaceHistory
          ? 'Financial / ride history exists — permanent delete is blocked; use anonymize to remove PII.'
          : null,
        user.role === UserRole.SUPER_ADMIN || user.role === UserRole.ADMIN
          ? 'Admin accounts cannot be permanently deleted from this console.'
          : null,
      ].filter(Boolean) as string[],
      canHardDelete,
      hasMarketplaceHistory,
      hasActiveTrip,
    };
  }

  async getUserLifecycleImpact(userId: string) {
    return this.userLifecycleImpact(userId);
  }

  async archiveUser(
    adminId: string,
    userId: string,
    dto: { reason: string; unarchive?: boolean },
    ip?: string,
  ) {
    if (!dto.reason || dto.reason.trim().length < 4) {
      throw new BadRequestException('Reason required (min 4 characters)');
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (adminId === userId) {
      throw new ForbiddenException('Cannot archive your own account');
    }
    if (user.role === UserRole.SUPER_ADMIN && !dto.unarchive) {
      throw new ForbiddenException('Cannot archive Super Admin');
    }

    const impact = await this.userLifecycleImpact(userId);
    if (!dto.unarchive && impact.hasActiveTrip) {
      throw new BadRequestException(
        'Cannot archive while user has an active trip. Resolve the trip first.',
      );
    }

    const archivedAt = dto.unarchive ? null : new Date();
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        archivedAt,
        isSuspended: dto.unarchive ? user.isSuspended : true,
      },
    });

    if (!dto.unarchive) {
      await this.prisma.userSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }

    await this.audit(
      adminId,
      dto.unarchive ? 'USER_UNARCHIVED' : 'USER_ARCHIVED',
      'User',
      userId,
      {
        ip,
        reason: dto.reason.trim(),
        before: { archivedAt: user.archivedAt, isSuspended: user.isSuspended },
        after: {
          archivedAt: updated.archivedAt,
          isSuspended: updated.isSuspended,
        },
        meta: { impact: impact.counts },
      },
    );

    return {
      id: updated.id,
      archivedAt: updated.archivedAt,
      isSuspended: updated.isSuspended,
      status: updated.archivedAt
        ? 'ARCHIVED'
        : updated.isSuspended
          ? 'SUSPENDED'
          : 'ACTIVE',
    };
  }

  async anonymizeUser(
    adminId: string,
    userId: string,
    dto: { reason: string; confirmName: string },
    ip?: string,
  ) {
    if (!dto.reason || dto.reason.trim().length < 4) {
      throw new BadRequestException('Reason required (min 4 characters)');
    }
    const impact = await this.userLifecycleImpact(userId);
    const expected = `ANONYMIZE ${impact.user.displayName}`.toUpperCase();
    if ((dto.confirmName || '').trim().toUpperCase() !== expected) {
      throw new BadRequestException(`Type exactly: ${expected}`);
    }
    if (adminId === userId) {
      throw new ForbiddenException('Cannot anonymize your own account');
    }
    if (
      impact.user.role === UserRole.SUPER_ADMIN ||
      impact.user.role === UserRole.ADMIN
    ) {
      throw new ForbiddenException('Cannot anonymize admin accounts');
    }
    if (impact.hasActiveTrip) {
      throw new BadRequestException(
        'Cannot anonymize while user has an active trip. Resolve the trip first.',
      );
    }
    if (impact.user.anonymizedAt) {
      throw new BadRequestException('User is already anonymized');
    }

    const stamp = Date.now().toString(36);
    const anonEmail = `deleted+${userId.slice(0, 8)}.${stamp}@anonymized.invalid`;

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          email: anonEmail,
          phoneE164: null,
          phoneVerifiedAt: null,
          passwordHash: null,
          adminTotpSecret: null,
          adminTotpEnabled: false,
          isSuspended: true,
          archivedAt: new Date(),
          anonymizedAt: new Date(),
        },
      });

      if (impact.user.displayName) {
        await tx.passengerProfile.updateMany({
          where: { userId },
          data: {
            fullName: 'Deleted User',
            isVip: false,
            vipRequestedAt: null,
            referralCode: null,
          },
        });
        await tx.driverProfile.updateMany({
          where: { userId },
          data: {
            fullName: 'Deleted User',
            legalName: 'Deleted User',
            isActivated: false,
            baseLocation: '',
            baseLatitude: null,
            baseLongitude: null,
            referredByCode: null,
            approvalStatus: DriverApprovalStatus.SUSPENDED,
            kycCustomerMessage: null,
            kycDecisionNote: null,
          },
        });
      }

      await tx.oAuthAccount.deleteMany({ where: { userId } });
      await tx.deviceToken.deleteMany({ where: { userId } });
      await tx.userSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.userLoginLink.updateMany({
        where: { targetUserId: userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.impersonationSession.updateMany({
        where: { targetUserId: userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.watchlistEntry.deleteMany({ where: { userId } });
    });

    await this.audit(adminId, 'USER_ANONYMIZED', 'User', userId, {
      ip,
      reason: dto.reason.trim(),
      before: {
        email: impact.user.email,
        phoneE164: impact.user.phoneE164,
        displayName: impact.user.displayName,
      },
      after: { anonymized: true },
      meta: {
        impact: impact.counts,
        retained: 'rides/payments/audit preserved',
      },
    });

    return {
      id: userId,
      status: 'ANONYMIZED',
      retained: impact.counts,
      message: 'Personal data removed. Financial and audit records retained.',
    };
  }

  async permanentlyDeleteUser(
    adminId: string,
    userId: string,
    dto: { reason: string; confirmName: string },
    ip?: string,
  ) {
    if (!dto.reason || dto.reason.trim().length < 4) {
      throw new BadRequestException('Reason required (min 4 characters)');
    }
    if (adminId === userId) {
      throw new ForbiddenException('Cannot delete your own account');
    }

    const impact = await this.userLifecycleImpact(userId);
    const expected = `DELETE ${impact.user.displayName}`.toUpperCase();
    if ((dto.confirmName || '').trim().toUpperCase() !== expected) {
      throw new BadRequestException(`Type exactly: ${expected}`);
    }

    if (impact.user.role === UserRole.SUPER_ADMIN) {
      const remaining = await this.prisma.user.count({
        where: {
          role: UserRole.SUPER_ADMIN,
          id: { not: userId },
          archivedAt: null,
        },
      });
      if (remaining < 1) {
        throw new ForbiddenException('Cannot delete the last Super Admin');
      }
      throw new ForbiddenException(
        'Super Admin accounts cannot be permanently deleted',
      );
    }
    if (impact.user.role === UserRole.ADMIN) {
      throw new ForbiddenException(
        'Admin accounts cannot be permanently deleted',
      );
    }
    if (impact.hasActiveTrip) {
      throw new BadRequestException(
        'Cannot delete while user has an active trip',
      );
    }
    if (!impact.canHardDelete) {
      throw new BadRequestException(
        'Permanent delete blocked because ride/payment history exists. Use Anonymize instead to remove personal data while retaining legal/financial records.',
      );
    }

    // Soft-clear actor refs that would block delete
    await this.prisma.auditLog.updateMany({
      where: { actorId: userId },
      data: { actorId: null },
    });

    const authoredNotes = await this.prisma.kycReviewNote.count({
      where: { authorId: userId },
    });
    const authoredUserNotes = await this.prisma.userInternalNote.count({
      where: { authorId: userId },
    });
    if (authoredNotes + authoredUserNotes > 0) {
      throw new BadRequestException(
        'User authored review/ops notes. Use Anonymize instead so historical notes remain attributable.',
      );
    }

    // Snapshot for audit before delete
    await this.audit(adminId, 'USER_DELETED', 'User', userId, {
      ip,
      reason: dto.reason.trim(),
      before: {
        email: impact.user.email,
        phoneE164: impact.user.phoneE164,
        displayName: impact.user.displayName,
        role: impact.user.role,
      },
      meta: { impact: impact.counts, mode: 'hard_delete' },
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.refreshToken.deleteMany({ where: { userId } });
      await tx.userSession.deleteMany({ where: { userId } });
      await tx.deviceToken.deleteMany({ where: { userId } });
      await tx.oAuthAccount.deleteMany({ where: { userId } });
      await tx.otpChallenge.deleteMany({ where: { userId } });
      await tx.watchlistEntry.deleteMany({ where: { userId } });
      await tx.riskFlag.deleteMany({ where: { userId } });
      await tx.userTagAssignment.deleteMany({ where: { userId } });
      await tx.userInternalNote.deleteMany({ where: { userId } });
      await tx.userLoginLink.deleteMany({
        where: { OR: [{ targetUserId: userId }, { adminId: userId }] },
      });
      await tx.impersonationSession.deleteMany({
        where: { OR: [{ targetUserId: userId }, { adminId: userId }] },
      });
      await tx.notificationDelivery.deleteMany({ where: { userId } });
      await tx.rating.deleteMany({
        where: { OR: [{ fromUserId: userId }, { toUserId: userId }] },
      });
      await tx.supportCase.updateMany({
        where: { createdById: userId },
        data: { createdById: adminId },
      });
      await tx.supportCase.updateMany({
        where: { assigneeId: userId },
        data: { assigneeId: null },
      });
      await tx.refund.updateMany({
        where: { requestedById: userId },
        data: { requestedById: adminId },
      });

      await tx.user.delete({ where: { id: userId } });
    });

    return {
      id: userId,
      status: 'DELETED',
      message:
        'Account permanently deleted. No marketplace history was present.',
    };
  }

  async issueImpersonation(
    adminId: string,
    targetUserId: string,
    dto: {
      reason: string;
      readOnly?: boolean;
      asRole?: 'PASSENGER' | 'DRIVER';
      ttlMinutes?: number;
    },
    meta?: { ip?: string; userAgent?: string; adminRole?: string },
  ) {
    if (!dto.reason || dto.reason.trim().length < 8) {
      throw new BadRequestException('Reason required (min 8 characters)');
    }
    const readOnly = dto.readOnly !== false;
    if (!readOnly && meta?.adminRole !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException(
        'Write-mode impersonation is restricted to Super Admins',
      );
    }

    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      include: { passengerProfile: true, driverProfile: true },
    });
    if (!target) throw new NotFoundException('User not found');
    if (
      target.role === UserRole.ADMIN ||
      target.role === UserRole.SUPER_ADMIN
    ) {
      throw new ForbiddenException('Cannot impersonate an admin');
    }
    if (target.isSuspended) {
      throw new ForbiddenException('Target is suspended');
    }

    let effectiveRole: UserRole = target.role;
    if (dto.asRole === 'DRIVER') {
      if (target.role !== UserRole.DRIVER && !target.driverProfile) {
        throw new BadRequestException('User does not have a driver profile');
      }
      effectiveRole = UserRole.DRIVER;
    } else if (dto.asRole === 'PASSENGER') {
      if (target.role !== UserRole.PASSENGER && !target.passengerProfile) {
        throw new BadRequestException('User does not have a passenger profile');
      }
      effectiveRole = UserRole.PASSENGER;
    }

    const raw = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(raw).digest('hex');
    const defaultMinutes =
      this.config.get<number>('admin.impersonationTtlMinutes') ?? 15;
    const requestedMinutes = dto.ttlMinutes ?? defaultMinutes;
    const minutes = Math.min(60, Math.max(5, Number(requestedMinutes) || 15));
    const expiresAt = new Date(Date.now() + minutes * 60_000);

    const session = await this.prisma.impersonationSession.create({
      data: {
        adminId,
        targetUserId,
        reason: dto.reason.trim(),
        readOnly,
        tokenHash,
        expiresAt,
        ip: meta?.ip,
        userAgent: meta?.userAgent,
      },
    });

    const passengerBase = (
      this.config.get<string>('admin.passengerWebBase') ??
      'http://127.0.0.1:3002'
    ).replace(/\/+$/, '');
    const adminBase = (
      this.config.get<string>('admin.adminWebBase') ?? 'http://127.0.0.1:3001'
    ).replace(/\/+$/, '');
    const loginUrl =
      effectiveRole === UserRole.DRIVER
        ? `${adminBase}/preview/driver?t=${raw}&as=driver`
        : `${passengerBase}/impersonate?t=${raw}&as=passenger`;

    await this.audit(adminId, 'USER_IMPERSONATE_ISSUE', 'User', targetUserId, {
      ip: meta?.ip,
      reason: dto.reason.trim(),
      meta: {
        readOnly,
        sessionId: session.id,
        targetRole: target.role,
        effectiveRole,
      },
    });

    const displayName =
      target.passengerProfile?.fullName ||
      target.driverProfile?.fullName ||
      target.email ||
      target.id;

    return {
      sessionId: session.id,
      expiresAt: expiresAt.toISOString(),
      readOnly,
      loginUrl,
      copyUrl: loginUrl,
      target: {
        id: target.id,
        role: target.role,
        effectiveRole,
        displayName,
      },
    };
  }

  async listImpersonations(targetUserId: string) {
    const rows = await this.prisma.impersonationSession.findMany({
      where: { targetUserId },
      orderBy: { createdAt: 'desc' },
      take: 25,
      include: {
        admin: { select: { id: true, email: true } },
      },
    });
    const now = Date.now();
    return rows.map((r) => {
      const expired = r.expiresAt.getTime() < now;
      const status = r.revokedAt
        ? 'REVOKED'
        : expired
          ? 'EXPIRED'
          : r.consumedAt
            ? 'ACTIVE'
            : 'PENDING';
      return {
        id: r.id,
        adminId: r.adminId,
        adminEmail: r.admin?.email ?? null,
        reason: r.reason,
        readOnly: r.readOnly,
        createdAt: r.createdAt.toISOString(),
        consumedAt: r.consumedAt?.toISOString() ?? null,
        expiresAt: r.expiresAt.toISOString(),
        revokedAt: r.revokedAt?.toISOString() ?? null,
        status,
      };
    });
  }

  async revokeImpersonation(adminId: string, sessionId: string, ip?: string) {
    const existing = await this.prisma.impersonationSession.findUnique({
      where: { id: sessionId },
    });
    if (!existing) throw new NotFoundException('Impersonation session not found');
    const now = new Date();
    if (!existing.revokedAt) {
      await this.prisma.impersonationSession.update({
        where: { id: sessionId },
        data: { revokedAt: now },
      });
    }
    await this.prisma.userSession.updateMany({
      where: { deviceId: `imp:${sessionId}`, revokedAt: null },
      data: { revokedAt: now },
    });
    await this.audit(
      adminId,
      'USER_IMPERSONATE_REVOKE',
      'User',
      existing.targetUserId,
      {
        ip,
        meta: { sessionId },
      },
    );
    return { id: sessionId, status: 'REVOKED' };
  }

  async listUserNotes(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('User not found');
    return this.prisma.userInternalNote.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        author: { select: { id: true, email: true, role: true } },
      },
    });
  }

  async addUserNote(
    adminId: string,
    userId: string,
    dto: { body: string; category?: string; priority?: string },
    ip?: string,
  ) {
    if (!dto.body?.trim()) throw new BadRequestException('Note body required');
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('User not found');
    const note = await this.prisma.userInternalNote.create({
      data: {
        userId,
        authorId: adminId,
        body: dto.body.trim(),
        category: dto.category?.trim() || 'General',
        priority: dto.priority?.trim() || 'normal',
      },
      include: { author: { select: { id: true, email: true, role: true } } },
    });
    await this.audit(adminId, 'INTERNAL_NOTE_CREATED', 'User', userId, {
      ip,
      reason: dto.category || 'General',
      meta: { noteId: note.id, priority: note.priority },
    });
    return note;
  }

  async listUserTags(userId: string) {
    return this.prisma.userTagAssignment.findMany({
      where: { userId },
      include: { tag: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async assignUserTag(
    adminId: string,
    userId: string,
    dto: { label: string },
    ip?: string,
  ) {
    const label = dto.label?.trim();
    if (!label) throw new BadRequestException('Tag label required');
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!user) throw new NotFoundException('User not found');
    const slug = label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48);
    const tag = await this.prisma.userTag.upsert({
      where: { slug },
      create: { slug, label },
      update: { label },
    });
    const assignment = await this.prisma.userTagAssignment.upsert({
      where: { userId_tagId: { userId, tagId: tag.id } },
      create: { userId, tagId: tag.id, createdById: adminId },
      update: {},
      include: { tag: true },
    });
    await this.audit(adminId, 'USER_TAG_ADDED', 'User', userId, {
      ip,
      meta: { tag: tag.slug },
    });
    return assignment;
  }

  async removeUserTag(
    adminId: string,
    userId: string,
    tagId: string,
    ip?: string,
  ) {
    await this.prisma.userTagAssignment.deleteMany({
      where: { userId, tagId },
    });
    await this.audit(adminId, 'USER_TAG_REMOVED', 'User', userId, {
      ip,
      meta: { tagId },
    });
    return { ok: true };
  }

  async issueLoginLink(
    adminId: string,
    targetUserId: string,
    dto: { reason?: string; expiresInMinutes?: number; singleUse?: boolean },
    meta?: { ip?: string },
  ) {
    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      include: { passengerProfile: true, driverProfile: true },
    });
    if (!target) throw new NotFoundException('User not found');
    if (
      target.role === UserRole.ADMIN ||
      target.role === UserRole.SUPER_ADMIN
    ) {
      throw new ForbiddenException('Cannot issue login link for an admin');
    }
    if (target.isSuspended) {
      throw new ForbiddenException('Target is suspended');
    }

    const allowed = [5, 15, 30, 60];
    const minutes = allowed.includes(Number(dto.expiresInMinutes))
      ? Number(dto.expiresInMinutes)
      : 15;
    const raw = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(raw).digest('hex');
    const expiresAt = new Date(Date.now() + minutes * 60_000);
    const singleUse = dto.singleUse !== false;
    const reason = (dto.reason || 'Temporary secure login link').trim();

    const link = await this.prisma.userLoginLink.create({
      data: {
        adminId,
        targetUserId,
        tokenHash,
        reason,
        singleUse,
        expiresAt,
      },
    });

    // Reuse impersonation consume path for short-lived access (hashed separately).
    const impersonation = await this.prisma.impersonationSession.create({
      data: {
        adminId,
        targetUserId,
        reason: `LOGIN_LINK:${reason}`,
        readOnly: true,
        tokenHash,
        expiresAt,
        ip: meta?.ip,
      },
    });

    const passengerBase = (
      this.config.get<string>('admin.passengerWebBase') ??
      'http://127.0.0.1:3002'
    ).replace(/\/+$/, '');
    const adminBase = (
      this.config.get<string>('admin.adminWebBase') ?? 'http://127.0.0.1:3001'
    ).replace(/\/+$/, '');
    const loginUrl =
      target.role === UserRole.DRIVER
        ? `${adminBase}/preview/driver?t=${raw}&as=driver`
        : `${passengerBase}/impersonate?t=${raw}&as=passenger`;

    await this.audit(adminId, 'LOGIN_LINK_CREATED', 'User', targetUserId, {
      ip: meta?.ip,
      reason,
      meta: {
        linkId: link.id,
        impersonationId: impersonation.id,
        expiresAt: expiresAt.toISOString(),
        singleUse,
        minutes,
      },
    });

    return {
      id: link.id,
      loginUrl,
      expiresAt: expiresAt.toISOString(),
      singleUse,
      status: 'ACTIVE',
      createdBy: adminId,
    };
  }

  async revokeLoginLink(adminId: string, linkId: string, ip?: string) {
    const link = await this.prisma.userLoginLink.findUnique({
      where: { id: linkId },
    });
    if (!link) throw new NotFoundException('Login link not found');
    if (link.revokedAt) return { id: link.id, status: 'REVOKED' };
    const updated = await this.prisma.userLoginLink.update({
      where: { id: linkId },
      data: { revokedAt: new Date() },
    });
    await this.prisma.impersonationSession.updateMany({
      where: { tokenHash: link.tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.audit(adminId, 'LOGIN_LINK_REVOKED', 'User', link.targetUserId, {
      ip,
      meta: { linkId },
    });
    return { id: updated.id, status: 'REVOKED' };
  }

  async listLoginLinks(userId: string) {
    const links = await this.prisma.userLoginLink.findMany({
      where: { targetUserId: userId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: { admin: { select: { id: true, email: true } } },
    });
    const now = Date.now();
    return links.map((l) => {
      let status = 'ACTIVE';
      if (l.revokedAt) status = 'REVOKED';
      else if (l.usedAt) status = 'USED';
      else if (l.expiresAt.getTime() < now) status = 'EXPIRED';
      return {
        id: l.id,
        status,
        singleUse: l.singleUse,
        reason: l.reason,
        expiresAt: l.expiresAt.toISOString(),
        usedAt: l.usedAt?.toISOString() ?? null,
        revokedAt: l.revokedAt?.toISOString() ?? null,
        createdAt: l.createdAt.toISOString(),
        createdBy: l.admin.email ?? l.adminId,
      };
    });
  }

  async listDrivers() {
    const onlineSince = new Date(Date.now() - 5 * 60_000);
    const drivers = await this.prisma.driverProfile.findMany({
      include: {
        user: {
          select: {
            id: true,
            email: true,
            phoneE164: true,
            isSuspended: true,
            createdAt: true,
          },
        },
        vehicles: true,
        locationCurrent: true,
        _count: { select: { offers: true, documents: true } },
      },
      orderBy: { updatedAt: 'desc' },
      take: 150,
    });
    const driverIds = drivers.map((d) => d.id);
    const rides = await this.prisma.ride.groupBy({
      by: ['assignedDriverId', 'status'],
      where: { assignedDriverId: { in: driverIds } },
      _count: true,
    });
    const counts = new Map<
      string,
      { completed: number; cancelled: number; active: number }
    >();
    for (const row of rides) {
      if (!row.assignedDriverId) continue;
      const cur = counts.get(row.assignedDriverId) ?? {
        completed: 0,
        cancelled: 0,
        active: 0,
      };
      if (row.status === RideStatus.COMPLETED) cur.completed += row._count;
      else if (CANCELLED.includes(row.status)) cur.cancelled += row._count;
      else if (ACTIVE_TRIP.includes(row.status)) cur.active += row._count;
      counts.set(row.assignedDriverId, cur);
    }

    return drivers.map((d) => {
      const loc = d.locationCurrent;
      const online = !!loc && loc.recordedAt >= onlineSince;
      const stats = counts.get(d.id) ?? {
        completed: 0,
        cancelled: 0,
        active: 0,
      };
      const presence = d.user.isSuspended
        ? 'SUSPENDED'
        : d.approvalStatus === DriverApprovalStatus.PENDING_KYC
          ? 'PENDING_KYC'
          : stats.active > 0
            ? 'ON_TRIP'
            : online &&
                ((d as { drivingEnabled?: boolean }).drivingEnabled ?? false)
              ? 'ONLINE'
              : 'OFFLINE';
      return {
        ...d,
        presence,
        stats,
      };
    });
  }

  async listPassengers() {
    return this.prisma.passengerProfile.findMany({
      include: {
        user: {
          select: {
            id: true,
            email: true,
            phoneE164: true,
            isSuspended: true,
            createdAt: true,
            phoneVerifiedAt: true,
          },
        },
        _count: { select: { rides: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 150,
    });
  }

  async listVehicles() {
    const vehicles = await this.prisma.vehicle.findMany({
      include: {
        driver: {
          select: {
            id: true,
            fullName: true,
            userId: true,
            approvalStatus: true,
            documents: {
              where: {
                lifecycleStatus: 'CURRENT',
                docType: {
                  in: [
                    'vehicle_registration',
                    'vehicle_photo',
                    'insurance',
                    'inspection_certificate',
                  ],
                },
              },
              select: {
                id: true,
                vehicleId: true,
                docType: true,
                status: true,
                originalFilename: true,
                expiresAt: true,
              },
            },
          },
        },
        documents: {
          where: { lifecycleStatus: 'CURRENT' },
          select: {
            id: true,
            docType: true,
            status: true,
            originalFilename: true,
            expiresAt: true,
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });

    for (const v of vehicles) {
      const driverDocs = v.driver?.documents ?? [];
      const matchingDocs = driverDocs.filter(
        (d) => !d.vehicleId || d.vehicleId === v.id,
      );
      const regApproved = matchingDocs.some(
        (d) => d.docType === 'vehicle_registration' && d.status === 'APPROVED',
      );
      const photoApproved = matchingDocs.some(
        (d) => d.docType === 'vehicle_photo' && d.status === 'APPROVED',
      );
      const hasPendingOrRejected = matchingDocs.some(
        (d) =>
          (d.docType === 'vehicle_registration' ||
            d.docType === 'vehicle_photo' ||
            d.docType === 'insurance') &&
          (d.status === 'PENDING' ||
            d.status === 'REJECTED' ||
            d.status === 'NEEDS_RESUBMISSION'),
      );
      const shouldApprove =
        !hasPendingOrRejected &&
        ((regApproved && photoApproved) ||
          v.driver?.approvalStatus === 'APPROVED');

      if (
        shouldApprove &&
        (v.approvalStatus !== 'APPROVED' || v.inspectionStatus !== 'APPROVED')
      ) {
        v.approvalStatus = 'APPROVED';
        v.inspectionStatus = 'APPROVED';
        await this.prisma.vehicle.update({
          where: { id: v.id },
          data: {
            approvalStatus: 'APPROVED',
            inspectionStatus: 'APPROVED',
          },
        });
      }
      if (v.documents.length === 0 && matchingDocs.length > 0) {
        v.documents = matchingDocs;
      }
    }

    return vehicles;
  }

  async updateVehicleStatus(
    adminId: string,
    vehicleId: string,
    body: {
      approvalStatus?: string;
      inspectionStatus?: string;
      isActive?: boolean;
    },
    ip?: string,
  ) {
    const existing = await this.prisma.vehicle.findUnique({
      where: { id: vehicleId },
    });
    if (!existing) throw new NotFoundException('Vehicle not found');

    const nextApproval = body.approvalStatus
      ? body.approvalStatus.trim().toUpperCase()
      : existing.approvalStatus;
    const nextInspection = body.inspectionStatus
      ? body.inspectionStatus.trim().toUpperCase()
      : body.approvalStatus?.trim().toUpperCase() === 'APPROVED'
        ? 'APPROVED'
        : existing.inspectionStatus;

    const updated = await this.prisma.vehicle.update({
      where: { id: vehicleId },
      data: {
        approvalStatus: nextApproval,
        inspectionStatus: nextInspection,
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      },
    });

    if (nextApproval === 'APPROVED') {
      await this.prisma.driverDocument.updateMany({
        where: {
          driverId: existing.driverId,
          lifecycleStatus: 'CURRENT',
          OR: [{ vehicleId }, { vehicleId: null }],
          docType: {
            in: [
              'vehicle_registration',
              'vehicle_photo',
              'insurance',
              ...(nextInspection === 'APPROVED'
                ? ['inspection_certificate']
                : []),
            ],
          },
          status: { in: ['PENDING', 'NEEDS_RESUBMISSION'] },
        },
        data: {
          status: 'APPROVED',
          reviewedAt: new Date(),
          reviewedById: adminId,
        },
      });
    }

    await this.audit(adminId, 'VEHICLE_STATUS_CHANGED', 'Vehicle', vehicleId, {
      ip,
      meta: { driverId: existing.driverId },
      before: {
        approvalStatus: existing.approvalStatus,
        inspectionStatus: existing.inspectionStatus,
        isActive: existing.isActive,
      },
      after: {
        approvalStatus: updated.approvalStatus,
        inspectionStatus: updated.inspectionStatus,
        isActive: updated.isActive,
      },
    });

    return updated;
  }

  async listVipRequests() {
    return this.prisma.passengerProfile.findMany({
      where: { isVip: false, vipRequestedAt: { not: null } },
      include: {
        user: { select: { id: true, email: true, phoneE164: true } },
      },
      orderBy: { vipRequestedAt: 'asc' },
    });
  }

  // ---------- Rides / map / offers ----------

  async listRides(params: {
    status?: string;
    bucket?: string;
    serviceType?: string;
    q?: string;
  }) {
    const where: Prisma.RideWhereInput = {};
    if (params.bucket === 'requests') where.status = { in: OPEN_REQ };
    else if (params.bucket === 'active') where.status = { in: ACTIVE_TRIP };
    else if (params.bucket === 'completed') where.status = RideStatus.COMPLETED;
    else if (params.bucket === 'cancelled') where.status = { in: CANCELLED };
    else if (params.bucket === 'expired' || params.bucket === 'unfulfilled')
      where.status = { in: UNFULFILLED };
    else if (
      params.status &&
      Object.values(RideStatus).includes(params.status as RideStatus)
    ) {
      where.status = params.status as RideStatus;
    }
    if (params.serviceType) where.serviceType = params.serviceType;
    if (params.q) {
      const q = params.q.replace(/^CG-RIDE-/i, '').trim();
      where.OR = [
        { id: { contains: q, mode: 'insensitive' } },
        { fromLabel: { contains: params.q, mode: 'insensitive' } },
        { toLabel: { contains: params.q, mode: 'insensitive' } },
        { passenger: { userId: params.q } },
        {
          passenger: { fullName: { contains: params.q, mode: 'insensitive' } },
        },
        {
          passenger: {
            user: { email: { contains: params.q, mode: 'insensitive' } },
          },
        },
        { passenger: { user: { phoneE164: { contains: params.q } } } },
        { assignedDriverId: params.q },
        { originalDriverId: params.q },
        { originalDriver: { userId: params.q } },
        { selectedOffer: { driver: { userId: params.q } } },
        { offers: { some: { driver: { userId: params.q } } } },
        {
          offers: {
            some: {
              driver: { fullName: { contains: params.q, mode: 'insensitive' } },
            },
          },
        },
        {
          offers: {
            some: {
              driver: {
                user: { email: { contains: params.q, mode: 'insensitive' } },
              },
            },
          },
        },
        {
          offers: {
            some: { driver: { user: { phoneE164: { contains: params.q } } } },
          },
        },
      ];
    }
    const rides = await this.prisma.ride.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        passenger: { select: { id: true, fullName: true, userId: true } },
        offers: { select: { id: true, bidAmount: true, status: true } },
        payments: { select: { id: true, status: true, amount: true } },
      },
    });
    return rides.map((r) => ({ ...r, publicCode: ridePublicCode(r.id) }));
  }

  async getRide(id: string) {
    const ride = await this.prisma.ride.findUnique({
      where: { id },
      include: {
        passenger: {
          select: { id: true, fullName: true, userId: true, isVip: true },
        },
        offers: {
          include: {
            driver: { select: { id: true, fullName: true, userId: true } },
          },
        },
        events: { orderBy: { createdAt: 'asc' } },
        payments: { include: { refunds: true } },
        ratings: true,
        chatThread: {
          include: { messages: { orderBy: { createdAt: 'asc' } } },
        },
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');
    let driver = null;
    if (ride.assignedDriverId) {
      driver = await this.prisma.driverProfile.findUnique({
        where: { id: ride.assignedDriverId },
        select: {
          id: true,
          fullName: true,
          userId: true,
          locationCurrent: true,
        },
      });
    }
    return {
      ...ride,
      publicCode: ridePublicCode(ride.id),
      assignedDriver: driver,
    };
  }

  async listOffers() {
    return this.prisma.offer.findMany({
      orderBy: { createdAt: 'desc' },
      take: 150,
      include: {
        driver: { select: { id: true, fullName: true, userId: true } },
        ride: {
          select: {
            id: true,
            status: true,
            fromLabel: true,
            toLabel: true,
            serviceType: true,
          },
        },
      },
    });
  }

  async opsMap() {
    const onlineSince = new Date(Date.now() - 10 * 60_000);
    const driverSelect = {
      id: true,
      fullName: true,
      userId: true,
      isActivated: true,
      approvalStatus: true,
      baseLatitude: true,
      baseLongitude: true,
      vehicles: { select: { plate: true, name: true }, take: 1 },
    } as const;
    const [pings, trips, waiting, pendingDrivers] = await Promise.all([
      this.prisma.driverLocationCurrent.findMany({
        include: { driver: { select: driverSelect } },
        orderBy: { recordedAt: 'desc' },
        take: 400,
      }),
      this.prisma.ride.findMany({
        where: { status: { in: ACTIVE_TRIP } },
        select: {
          id: true,
          status: true,
          serviceType: true,
          fromLat: true,
          fromLng: true,
          toLat: true,
          toLng: true,
          fromLabel: true,
          toLabel: true,
          assignedDriverId: true,
        },
        take: 200,
      }),
      this.prisma.ride.findMany({
        where: { status: { in: OPEN_REQ } },
        select: {
          id: true,
          status: true,
          serviceType: true,
          fromLat: true,
          fromLng: true,
          fromLabel: true,
        },
        take: 200,
      }),
      this.prisma.driverProfile.findMany({
        where: {
          OR: [
            { isActivated: false },
            { approvalStatus: DriverApprovalStatus.PENDING_KYC },
          ],
        },
        select: driverSelect,
        take: 200,
      }),
    ]);
    const pingIds = new Set(pings.map((p) => p.driverId));
    const mapped = pings.map((d) => ({
      lat: d.lat,
      lng: d.lng,
      live: d.recordedAt >= onlineSince,
      hasGps: true,
      unregistered:
        !d.driver.isActivated ||
        d.driver.approvalStatus === DriverApprovalStatus.PENDING_KYC,
      driver: {
        id: d.driver.id,
        fullName: d.driver.fullName,
        isActivated: d.driver.isActivated,
        approvalStatus: d.driver.approvalStatus,
        plate: d.driver.vehicles[0]?.plate,
      },
    }));
    for (const drv of pendingDrivers) {
      if (pingIds.has(drv.id)) continue;
      const { lat, lng } = fallbackCoord(
        drv.id,
        drv.baseLatitude,
        drv.baseLongitude,
      );
      mapped.push({
        lat,
        lng,
        live: false,
        hasGps: false,
        unregistered: true,
        driver: {
          id: drv.id,
          fullName: drv.fullName,
          isActivated: drv.isActivated,
          approvalStatus: drv.approvalStatus,
          plate: drv.vehicles[0]?.plate,
        },
      });
    }
    return { drivers: mapped, trips, waiting };
  }

  // ---------- Finance ----------

  async financeOverview(range = 'all') {
    const { start, end } = rangeStart(range);
    const createdFilter =
      range === 'all' ? undefined : { gte: start, lte: end };
    const [payments, completedRidesInRange] = await Promise.all([
      this.reporting.payment.findMany({
        where: createdFilter ? { createdAt: createdFilter } : undefined,
        include: {
          ride: {
            select: {
              id: true,
              status: true,
              priceSnapshot: true,
              financial: true,
            },
          },
          refunds: true,
        },
      }),
      this.reporting.ride.findMany({
        where: {
          status: RideStatus.COMPLETED,
          ...(createdFilter ? { createdAt: createdFilter } : {}),
        },
        select: {
          id: true,
          priceSnapshot: true,
          financial: true,
        },
      }),
    ]);

    const captured = payments.filter((p) => isCapturedPaymentStatus(p.status));
    const grossBookingValue = round2(
      captured.reduce((s, p) => s + asNum(p.amount), 0),
    );
    const refunds = round2(
      payments.reduce(
        (s, p) =>
          s +
          p.refunds
            .filter((r) => r.status === 'succeeded')
            .reduce((a, r) => a + asNum(r.amount), 0),
        0,
      ),
    );
    const netCollected = round2(Math.max(0, grossBookingValue - refunds));

    // Deduplicate completed rides and evaluate each once via canonical economics
    const completedRideMap = new Map<
      string,
      {
        priceSnapshot: unknown;
        financial: Record<string, unknown> | null;
      }
    >();
    for (const r of completedRidesInRange) {
      completedRideMap.set(r.id, {
        priceSnapshot: r.priceSnapshot,
        financial: (r.financial as Record<string, unknown> | null) ?? null,
      });
    }
    for (const p of captured) {
      if (p.ride?.id && p.ride.status === RideStatus.COMPLETED) {
        completedRideMap.set(p.ride.id, {
          priceSnapshot: p.ride.priceSnapshot,
          financial:
            (p.ride.financial as Record<string, unknown> | null) ?? null,
        });
      }
    }

    let grossRideFares = 0;
    let driverShare = 0;
    let passengerMarketplaceFee = 0;
    let driverCommission = 0;
    let discounts = 0;
    let tax = 0;
    let gatewayFee = 0;
    let canRideGrossRevenue = 0;
    let canRideNetRevenue = 0;

    for (const r of completedRideMap.values()) {
      const eco = resolveRideEconomics(r);
      grossRideFares += eco.grossFare;
      driverShare += eco.driverNetTotal;
      passengerMarketplaceFee += eco.marketplaceFee;
      driverCommission += eco.driverCommission;
      discounts += eco.discounts;
      tax += eco.taxes;
      gatewayFee += eco.gatewayFee;
      canRideGrossRevenue += eco.canRideGrossRevenue;
      canRideNetRevenue += eco.canRideNetRevenue;
    }

    return {
      range: { key: range, start, end },
      waterfall: {
        grossBookingValue: round2(grossBookingValue),
        refunds: round2(refunds),
        netCollected: round2(netCollected),
        grossRideFares: round2(grossRideFares),
        driverShare: round2(driverShare),
        passengerMarketplaceFee: round2(passengerMarketplaceFee),
        driverCommission: round2(driverCommission),
        discounts: round2(discounts),
        canRideGrossRevenue: round2(canRideGrossRevenue),
        gatewayFee: round2(gatewayFee),
        tax: round2(tax),
        netRevenue: round2(canRideNetRevenue - refunds),
      },
      counts: {
        attempts: payments.length,
        succeeded: captured.length,
        refunded: payments.filter((p) => /refund/i.test(p.status)).length,
        failed: payments.filter((p) => /fail/i.test(p.status)).length,
        completedRides: completedRideMap.size,
      },
    };
  }

  async financeCommission(range = 'all') {
    const { start, end } = rangeStart(range);
    const createdFilter =
      range === 'all' ? undefined : { gte: start, lte: end };
    const [rides, rules] = await Promise.all([
      this.reporting.ride.findMany({
        where: {
          status: RideStatus.COMPLETED,
          ...(createdFilter ? { createdAt: createdFilter } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 500,
        select: {
          id: true,
          createdAt: true,
          serviceType: true,
          currency: true,
          assignedDriverId: true,
          priceSnapshot: true,
          financial: true,
        },
      }),
      this.prisma.fareRule.findMany({
        where: {
          isActive: true,
          serviceType: { in: OFFERED_SERVICE_TYPES },
          currency: 'CAD',
        },
        orderBy: [{ serviceType: 'asc' }, { vehicleClass: 'asc' }],
      }),
    ]);

    const driverIds = [
      ...new Set(
        rides.map((r) => r.assignedDriverId).filter(Boolean) as string[],
      ),
    ];
    const drivers = driverIds.length
      ? await this.reporting.driverProfile.findMany({
          where: { id: { in: driverIds } },
          select: { id: true, fullName: true },
        })
      : [];
    const driverNameMap = new Map(drivers.map((d) => [d.id, d.fullName]));

    let totalGrossFares = 0;
    let passengerMarketplaceFees = 0;
    let driverCommissions = 0;
    let totalDiscounts = 0;
    let canRideGrossRevenue = 0;

    const items = rides.map((r) => {
      const eco = resolveRideEconomics({
        priceSnapshot: r.priceSnapshot,
        financial: (r.financial as Record<string, unknown> | null) ?? null,
      });
      totalGrossFares += eco.grossFare;
      passengerMarketplaceFees += eco.marketplaceFee;
      driverCommissions += eco.driverCommission;
      totalDiscounts += eco.discounts;
      canRideGrossRevenue += eco.canRideGrossRevenue;

      return {
        rideId: r.id,
        publicCode: ridePublicCode(r.id),
        createdAt: r.createdAt,
        driverId: r.assignedDriverId,
        driverName:
          (r.assignedDriverId && driverNameMap.get(r.assignedDriverId)) || '—',
        serviceType: r.serviceType,
        currency: (r.currency || 'CAD').toUpperCase(),
        grossFare: eco.grossFare,
        marketplaceFee: eco.marketplaceFee,
        driverCommission: eco.driverCommission,
        driverCommissionRate: eco.driverCommissionRate,
        discounts: eco.discounts,
        driverNetTotal: eco.driverNetTotal,
        canRideGrossRevenue: eco.canRideGrossRevenue,
        source: eco.source,
        model: eco.model,
      };
    });

    const totalFaresRounded = round2(totalGrossFares);
    const totalRevRounded = round2(canRideGrossRevenue);
    const effectiveTakeRatePct =
      totalFaresRounded > 0
        ? round2((totalRevRounded / totalFaresRounded) * 100)
        : 0;

    return {
      range: { key: range, start, end },
      summary: {
        completedTrips: items.length,
        totalGrossFares: totalFaresRounded,
        passengerMarketplaceFees: round2(passengerMarketplaceFees),
        driverCommissions: round2(driverCommissions),
        totalDiscounts: round2(totalDiscounts),
        canRideGrossRevenue: totalRevRounded,
        effectiveTakeRatePct,
      },
      rules: rules.map((rule) => ({
        id: rule.id,
        serviceType: rule.serviceType,
        vehicleClass: rule.vehicleClass,
        currency: rule.currency,
        platformCommissionPct: asNum(rule.platformCommissionPct),
        taxPct: asNum(rule.taxPct),
      })),
      items,
    };
  }

  async financeReconciliation(range = 'all') {
    const { start, end } = rangeStart(range);
    const createdFilter =
      range === 'all' ? undefined : { gte: start, lte: end };
    const walletCurrency = (process.env.WALLET_CURRENCY ?? 'CAD').toUpperCase();

    const [payments, completedRides, walletEntries] = await Promise.all([
      this.reporting.payment.findMany({
        where: createdFilter ? { createdAt: createdFilter } : undefined,
        include: {
          refunds: true,
          ride: {
            select: {
              id: true,
              status: true,
              assignedDriverId: true,
              priceSnapshot: true,
              financial: true,
            },
          },
        },
      }),
      this.reporting.ride.findMany({
        where: {
          status: RideStatus.COMPLETED,
          ...(createdFilter ? { createdAt: createdFilter } : {}),
        },
        select: {
          id: true,
          assignedDriverId: true,
          currency: true,
          createdAt: true,
          priceSnapshot: true,
          financial: true,
        },
      }),
      this.prisma.driverWalletEntry.findMany({
        where: {
          currency: walletCurrency,
          type: WalletEntryType.EARNING,
          direction: WalletDirection.CREDIT,
          status: { in: [WalletEntryStatus.PENDING, WalletEntryStatus.POSTED] },
        },
        select: {
          id: true,
          driverId: true,
          rideId: true,
          amount: true,
          status: true,
        },
      }),
    ]);

    const driverIds = [
      ...new Set(
        [
          ...completedRides.map((r) => r.assignedDriverId),
          ...walletEntries.map((w) => w.driverId),
          ...payments.map((p) => p.ride?.assignedDriverId),
        ].filter(Boolean) as string[],
      ),
    ];
    const drivers = driverIds.length
      ? await this.reporting.driverProfile.findMany({
          where: { id: { in: driverIds } },
          select: { id: true, fullName: true },
        })
      : [];
    const driverNameMap = new Map(drivers.map((d) => [d.id, d.fullName]));

    const capturedPayments = payments.filter((p) =>
      isCapturedPaymentStatus(p.status),
    );
    const discrepancies: Array<{
      id: string;
      category:
        | 'WALLET_SYNC'
        | 'PAYMENT_CHARGE'
        | 'REFUND_SYNC'
        | 'FINANCIAL_RECORD';
      entityType: 'RIDE' | 'PAYMENT';
      entityId: string;
      publicCode: string;
      driverId: string | null;
      driverName: string;
      expected: number;
      actual: number;
      variance: number;
      reason: string;
    }> = [];

    // Check 1: Captured Payments Net Collected vs Expected Ride Passenger Charges
    let totalNetCollected = 0;
    let totalExpectedPassengerCharges = 0;
    const rideCollectedMap = new Map<
      string,
      { netCollected: number; refundedTotal: number; paymentId: string }
    >();

    for (const p of capturedPayments) {
      const refunded = p.refunds
        .filter((r) => r.status === 'succeeded')
        .reduce((s, r) => s + asNum(r.amount), 0);
      const net = round2(Math.max(0, asNum(p.amount) - refunded));
      totalNetCollected += net;
      if (p.rideId) {
        const cur = rideCollectedMap.get(p.rideId) ?? {
          netCollected: 0,
          refundedTotal: 0,
          paymentId: p.id,
        };
        cur.netCollected = round2(cur.netCollected + net);
        cur.refundedTotal = round2(cur.refundedTotal + refunded);
        rideCollectedMap.set(p.rideId, cur);
      }
    }

    const seenPaidRides = new Set<string>();
    for (const p of capturedPayments) {
      if (!p.ride || seenPaidRides.has(p.ride.id)) continue;
      seenPaidRides.add(p.ride.id);
      const col = rideCollectedMap.get(p.ride.id);
      if (!col || col.netCollected <= 0) continue;
      const eco = resolveRideEconomics({
        priceSnapshot: p.ride.priceSnapshot,
        financial: (p.ride.financial as Record<string, unknown> | null) ?? null,
      });
      totalExpectedPassengerCharges += eco.passengerTotal;
      const variance = round2(col.netCollected - eco.passengerTotal);
      if (Math.abs(variance) > 0.05) {
        const drvId = p.ride.assignedDriverId ?? null;
        discrepancies.push({
          id: `pay-${p.ride.id}`,
          category: 'PAYMENT_CHARGE',
          entityType: 'PAYMENT',
          entityId: col.paymentId,
          publicCode: ridePublicCode(p.ride.id),
          driverId: drvId,
          driverName: (drvId && driverNameMap.get(drvId)) || '—',
          expected: eco.passengerTotal,
          actual: col.netCollected,
          variance,
          reason: `Collected CA$${col.netCollected.toFixed(2)} vs expected ride charge CA$${eco.passengerTotal.toFixed(2)}`,
        });
      }
    }

    // Check 2: Completed Rides Net Driver Fare vs DriverWalletEntry Credits
    const walletByRideId = new Map<string, number>();
    for (const w of walletEntries) {
      if (!w.rideId) continue;
      walletByRideId.set(
        w.rideId,
        round2((walletByRideId.get(w.rideId) ?? 0) + asNum(w.amount)),
      );
    }

    let expectedDriverWalletTotal = 0;
    let actualDriverWalletTotal = 0;
    let ridesWithFinancialCount = 0;

    for (const r of completedRides) {
      const eco = resolveRideEconomics({
        priceSnapshot: r.priceSnapshot,
        financial: (r.financial as Record<string, unknown> | null) ?? null,
      });
      if (r.financial) ridesWithFinancialCount += 1;
      if (!r.assignedDriverId) continue;

      expectedDriverWalletTotal += eco.driverNetFare;
      const credited = walletByRideId.get(r.id) ?? 0;
      actualDriverWalletTotal += credited;

      const variance = round2(credited - eco.driverNetFare);
      if (Math.abs(variance) > 0.05) {
        discrepancies.push({
          id: `wallet-${r.id}`,
          category: 'WALLET_SYNC',
          entityType: 'RIDE',
          entityId: r.id,
          publicCode: ridePublicCode(r.id),
          driverId: r.assignedDriverId,
          driverName: driverNameMap.get(r.assignedDriverId) || '—',
          expected: eco.driverNetFare,
          actual: credited,
          variance,
          reason:
            credited === 0
              ? 'Completed ride missing driver wallet EARNING entry'
              : `Wallet credit CA$${credited.toFixed(2)} differs from net driver fare CA$${eco.driverNetFare.toFixed(2)}`,
        });
      }
    }

    // Check 4: Payment Refund Totals vs RideFinancial.refundAmount
    let paymentRefundSum = 0;
    let financialRefundSum = 0;
    const seenRefundRides = new Set<string>();
    for (const p of payments) {
      if (!p.ride?.financial || seenRefundRides.has(p.ride.id)) continue;
      seenRefundRides.add(p.ride.id);
      const col = rideCollectedMap.get(p.ride.id);
      const payRef = col?.refundedTotal ?? 0;
      const rfRef = round2(asNum(p.ride.financial.refundAmount));
      paymentRefundSum += payRef;
      financialRefundSum += rfRef;
      const variance = round2(payRef - rfRef);
      if (Math.abs(variance) > 0.01) {
        const drvId = p.ride.assignedDriverId ?? null;
        discrepancies.push({
          id: `refund-${p.ride.id}`,
          category: 'REFUND_SYNC',
          entityType: 'PAYMENT',
          entityId: p.id,
          publicCode: ridePublicCode(p.ride.id),
          driverId: drvId,
          driverName: (drvId && driverNameMap.get(drvId)) || '—',
          expected: payRef,
          actual: rfRef,
          variance,
          reason: `Payment refunds CA$${payRef.toFixed(2)} vs RideFinancial.refundAmount CA$${rfRef.toFixed(2)}`,
        });
      }
    }

    const paymentVariance = round2(
      totalNetCollected - totalExpectedPassengerCharges,
    );
    const walletVariance = round2(
      actualDriverWalletTotal - expectedDriverWalletTotal,
    );
    const financialMissingCount = Math.max(
      0,
      completedRides.length - ridesWithFinancialCount,
    );
    const refundVariance = round2(paymentRefundSum - financialRefundSum);

    const checks = [
      {
        id: 'payments_vs_charges',
        title: 'Payments vs Ride Charges',
        expected: round2(totalExpectedPassengerCharges),
        actual: round2(totalNetCollected),
        variance: paymentVariance,
        status: Math.abs(paymentVariance) <= 1 ? 'OK' : 'WARN',
        detail: `${capturedPayments.length} captured payments (${seenPaidRides.size} rides)`,
      },
      {
        id: 'rides_vs_wallets',
        title: 'Completed Rides vs Driver Wallets',
        expected: round2(expectedDriverWalletTotal),
        actual: round2(actualDriverWalletTotal),
        variance: walletVariance,
        status: Math.abs(walletVariance) <= 0.05 ? 'OK' : 'WARN',
        detail: `${completedRides.length} completed trips matched against driver wallet EARNING ledger`,
      },
      {
        id: 'ride_financial_coverage',
        title: 'RideFinancial Ledger Coverage',
        expected: completedRides.length,
        actual: ridesWithFinancialCount,
        variance: -financialMissingCount,
        status: financialMissingCount === 0 ? 'OK' : 'WARN',
        detail: `${ridesWithFinancialCount} of ${completedRides.length} completed rides have persisted RideFinancial records`,
      },
      {
        id: 'refund_ledger_sync',
        title: 'Refund Ledger Sync',
        expected: round2(paymentRefundSum),
        actual: round2(financialRefundSum),
        variance: refundVariance,
        status: Math.abs(refundVariance) <= 0.01 ? 'OK' : 'WARN',
        detail: `${seenRefundRides.size} rides with RideFinancial checked against succeeded refunds`,
      },
    ];

    const passedChecks = checks.filter((c) => c.status === 'OK').length;
    return {
      range: { key: range, start, end },
      summary: {
        totalChecks: checks.length,
        passedChecks,
        warningChecks: checks.length - passedChecks,
        discrepancyCount: discrepancies.length,
      },
      checks,
      discrepancies,
    };
  }

  async reconcileAllWallets(adminId: string, ip?: string) {
    const completedByDriver = await this.prisma.ride.findMany({
      where: {
        status: RideStatus.COMPLETED,
        assignedDriverId: { not: null },
      },
      distinct: ['assignedDriverId'],
      select: { assignedDriverId: true },
    });
    const driverIds = completedByDriver
      .map((r) => r.assignedDriverId)
      .filter(Boolean) as string[];

    if (!this.wallet || driverIds.length === 0) {
      return { driversChecked: driverIds.length, entriesCreated: 0 };
    }

    const beforeCount = await this.prisma.driverWalletEntry.count({
      where: {
        driverId: { in: driverIds },
        type: WalletEntryType.EARNING,
      },
    });
    for (const driverId of driverIds) {
      await this.wallet.reconcileDriverCompletedRides(driverId);
    }
    const afterCount = await this.prisma.driverWalletEntry.count({
      where: {
        driverId: { in: driverIds },
        type: WalletEntryType.EARNING,
      },
    });
    const entriesCreated = Math.max(0, afterCount - beforeCount);

    await this.audit(
      adminId,
      'FINANCE_WALLETS_RECONCILED',
      'DriverWalletEntry',
      undefined,
      {
        ip,
        after: { driversChecked: driverIds.length, entriesCreated },
      },
    );
    return { driversChecked: driverIds.length, entriesCreated };
  }

  async listPayments(status?: string) {
    const rows = await this.prisma.payment.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 150,
      include: {
        ride: {
          select: {
            id: true,
            status: true,
            fromLabel: true,
            toLabel: true,
            priceSnapshot: true,
            financial: true,
          },
        },
        refunds: true,
      },
    });
    return rows.map((p) => {
      const refundedTotal = round2(
        p.refunds
          .filter((r) => r.status === 'succeeded')
          .reduce((s, r) => s + asNum(r.amount), 0),
      );
      const amount = asNum(p.amount);
      const refundableRemaining = round2(Math.max(0, amount - refundedTotal));
      const captured = isCapturedPaymentStatus(p.status);
      const eco = p.ride
        ? resolveRideEconomics({
            priceSnapshot: p.ride.priceSnapshot,
            financial:
              (p.ride.financial as Record<string, unknown> | null) ?? null,
          })
        : null;
      const driverNetEarning =
        captured && refundableRemaining > 0 && eco ? eco.driverNetTotal : 0;
      const driverCommission =
        captured && refundableRemaining > 0 && eco ? eco.driverCommission : 0;
      const canRideRevenue =
        captured && eco
          ? round2(Math.max(0, eco.canRideNetRevenue - refundedTotal))
          : 0;

      return {
        ...p,
        ride: p.ride
          ? {
              id: p.ride.id,
              status: p.ride.status,
              fromLabel: p.ride.fromLabel,
              toLabel: p.ride.toLabel,
              publicCode: ridePublicCode(p.ride.id),
            }
          : null,
        captured,
        refundedTotal,
        refundableRemaining,
        netCollected: captured ? refundableRemaining : 0,
        driverNetEarning,
        driverCommission,
        canRideRevenue,
      };
    });
  }

  async getPayment(id: string) {
    const payment = await this.prisma.payment.findUnique({
      where: { id },
      include: {
        refunds: {
          orderBy: { createdAt: 'desc' },
          include: {
            requestedBy: { select: { id: true, email: true } },
          },
        },
        supportCases: {
          orderBy: { createdAt: 'desc' },
          take: 50,
          include: {
            assignee: { select: { id: true, email: true } },
          },
        },
        ride: {
          include: {
            passenger: {
              select: {
                id: true,
                fullName: true,
                userId: true,
                isVip: true,
                user: { select: { id: true, email: true, phoneE164: true } },
              },
            },
          },
        },
      },
    });
    if (!payment) throw new NotFoundException('Payment not found');

    let assignedDriver: {
      id: string;
      fullName: string;
      userId: string;
      user: {
        id: string;
        email: string | null;
        phoneE164: string | null;
      } | null;
    } | null = null;
    if (payment.ride?.assignedDriverId) {
      assignedDriver = await this.prisma.driverProfile.findUnique({
        where: { id: payment.ride.assignedDriverId },
        select: {
          id: true,
          fullName: true,
          userId: true,
          user: { select: { id: true, email: true, phoneE164: true } },
        },
      });
    }

    const financial = payment.rideId
      ? await this.prisma.rideFinancial.findUnique({
          where: { rideId: payment.rideId },
        })
      : null;

    const auditLogs = await this.prisma.auditLog.findMany({
      where: { resource: 'Payment', resourceId: id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { actor: { select: { id: true, email: true } } },
    });

    const refundedTotal = round2(
      payment.refunds
        .filter((r) => r.status === 'succeeded')
        .reduce((s, r) => s + asNum(r.amount), 0),
    );
    const amount = asNum(payment.amount);
    const refundableRemaining = round2(Math.max(0, amount - refundedTotal));
    const captured = isCapturedPaymentStatus(payment.status);
    const netCollected = captured ? refundableRemaining : 0;

    const economics = payment.ride
      ? resolveRideEconomics({
          priceSnapshot: payment.ride.priceSnapshot,
          financial: (financial as Record<string, unknown> | null) ?? null,
        })
      : null;

    const resolvedFinancial = economics
      ? {
          rideFare: economics.grossFare,
          marketplaceFee: economics.marketplaceFee,
          passengerTotalCharged: economics.passengerTotal,
          driverCommission: economics.driverCommission,
          driverCommissionRate: economics.driverCommissionRate,
          driverNetEarning: economics.driverNetTotal,
          discounts: economics.discounts,
          taxes: economics.taxes,
          taxJurisdiction: financial?.taxJurisdiction ?? null,
          tipAmount: economics.tipAmount,
          stripeProcessingFee: economics.gatewayFeeRecorded
            ? economics.gatewayFee
            : null,
          gatewayFeeRecorded: economics.gatewayFeeRecorded,
          canRideGrossRevenue: economics.canRideGrossRevenue,
          canRideNetRevenue: round2(
            Math.max(0, economics.canRideNetRevenue - refundedTotal),
          ),
          refundAmount: financial ? asNum(financial.refundAmount) : refundedTotal,
          refundReason: financial?.refundReason ?? null,
          driverPayoutStatus: financial?.driverPayoutStatus ?? null,
          source: economics.source,
          model: economics.model,
        }
      : null;

    const recognizedDriverNet =
      captured && refundableRemaining > 0 && economics
        ? economics.driverNetTotal
        : 0;
    const recognizedCanRideNet =
      captured && economics
        ? round2(Math.max(0, economics.canRideNetRevenue - refundedTotal))
        : 0;

    return {
      ...payment,
      ride: payment.ride
        ? {
            ...payment.ride,
            publicCode: ridePublicCode(payment.ride.id),
            assignedDriver,
            financial,
          }
        : null,
      captured,
      netCollected,
      refundedTotal,
      refundableRemaining,
      recognizedDriverNet,
      recognizedCanRideNet,
      resolvedFinancial,
      auditLogs,
    };
  }

  async listRefunds() {
    return this.prisma.refund.findMany({
      orderBy: { createdAt: 'desc' },
      take: 150,
      include: {
        payment: {
          include: { ride: { select: { id: true, status: true } } },
        },
      },
    });
  }

  async issueRefund(
    adminId: string,
    paymentId: string,
    dto: { amount?: number; reason: string; internalNote?: string },
    ip?: string,
  ) {
    if (!dto.reason || dto.reason.trim().length < 4) {
      throw new BadRequestException('Refund reason required');
    }
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: { refunds: true },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    const already = payment.refunds
      .filter((r) => r.status === 'succeeded')
      .reduce((s, r) => s + asNum(r.amount), 0);
    const remaining = asNum(payment.amount) - already;
    const amount = dto.amount != null ? dto.amount : remaining;
    if (amount <= 0 || amount > remaining + 0.001) {
      throw new BadRequestException('Invalid refund amount');
    }
    const type = amount >= remaining - 0.001 ? 'FULL' : 'PARTIAL';
    let gateway: { refundId: string; status: string };
    try {
      gateway = await this.payments.refund(
        payment.providerRef ?? payment.id,
        amount,
      );
    } catch (e) {
      const failed = await this.prisma.refund.create({
        data: {
          paymentId,
          amount,
          currency: payment.currency,
          type: type,
          reason: dto.reason.trim(),
          internalNote: dto.internalNote,
          status: 'failed',
          gatewayResponse: {
            error: e instanceof Error ? e.message : String(e),
          },
          requestedById: adminId,
        },
      });
      await this.audit(adminId, 'PAYMENT_REFUND_FAIL', 'Payment', paymentId, {
        ip,
        reason: dto.reason,
        after: failed,
      });
      throw e;
    }
    const row = await this.prisma.refund.create({
      data: {
        paymentId,
        amount,
        currency: payment.currency,
        type: type,
        reason: dto.reason.trim(),
        internalNote: dto.internalNote,
        status:
          gateway.status === 'succeeded' || gateway.status === 'pending'
            ? gateway.status
            : 'succeeded',
        gatewayRefundId: gateway.refundId,
        gatewayResponse: gateway,
        requestedById: adminId,
        approvedById: adminId,
      },
    });
    await this.prisma.payment.update({
      where: { id: paymentId },
      data: {
        status: type === 'FULL' ? 'refunded' : 'partially_refunded',
      },
    });
    if (payment.rideId && (this.prisma.rideFinancial as any)?.updateMany) {
      await this.prisma.rideFinancial.updateMany({
        where: { rideId: payment.rideId },
        data: {
          refundAmount: already + amount,
          refundReason: dto.reason.trim(),
          refundedAt: new Date(),
        },
      });
    }
    await this.audit(adminId, 'PAYMENT_REFUND', 'Payment', paymentId, {
      ip,
      reason: dto.reason,
      before: { amount: payment.amount, refunded: already },
      after: { refundId: row.id, amount, type },
    });
    return row;
  }

  async earnings(range = 'all') {
    const walletCurrency = (process.env.WALLET_CURRENCY ?? 'CAD').toUpperCase();
    const { start, end } = rangeStart(range);
    const createdFilter =
      range === 'all' ? undefined : { gte: start, lte: end };
    const [rides, walletDrivers] = await Promise.all([
      this.reporting.ride.findMany({
        where: {
          status: RideStatus.COMPLETED,
          assignedDriverId: { not: null },
          ...(createdFilter ? { createdAt: createdFilter } : {}),
        },
        select: {
          assignedDriverId: true,
          priceSnapshot: true,
          currency: true,
          financial: true,
        },
      }),
      this.prisma.driverWalletEntry.findMany({
        where: { currency: walletCurrency },
        distinct: ['driverId'],
        select: { driverId: true },
      }),
    ]);

    const byDriver = new Map<
      string,
      {
        grossFare: number;
        commission: number;
        tips: number;
        netEarning: number;
        n: number;
      }
    >();
    for (const r of rides) {
      if (!r.assignedDriverId) continue;
      const cur = byDriver.get(r.assignedDriverId) ?? {
        grossFare: 0,
        commission: 0,
        tips: 0,
        netEarning: 0,
        n: 0,
      };
      const eco = resolveRideEconomics({
        priceSnapshot: r.priceSnapshot,
        financial: (r.financial as Record<string, unknown> | null) ?? null,
      });
      cur.grossFare = round2(cur.grossFare + eco.grossFare);
      cur.commission = round2(cur.commission + eco.driverCommission);
      cur.tips = round2(cur.tips + eco.tipAmount);
      cur.netEarning = round2(cur.netEarning + eco.driverNetTotal);
      cur.n += 1;
      byDriver.set(r.assignedDriverId, cur);
    }
    if (range === 'all') {
      for (const wd of walletDrivers) {
        if (!byDriver.has(wd.driverId)) {
          byDriver.set(wd.driverId, {
            grossFare: 0,
            commission: 0,
            tips: 0,
            netEarning: 0,
            n: 0,
          });
        }
      }
    }

    const ids = [...byDriver.keys()];
    const drivers = ids.length
      ? await this.reporting.driverProfile.findMany({
          where: { id: { in: ids } },
          select: { id: true, fullName: true, userId: true },
        })
      : [];

    const items = await Promise.all(
      drivers.map(async (d) => {
        const stats = byDriver.get(d.id) ?? {
          grossFare: 0,
          commission: 0,
          tips: 0,
          netEarning: 0,
          n: 0,
        };
        if (this.wallet) {
          await this.wallet.reconcileDriverCompletedRides(d.id);
          const balances = await this.wallet.computeBalances(
            d.id,
            walletCurrency,
          );
          const lifetimeEarnedNum = round2(
            asNum(balances.lifetimeEarned.toFixed(2)),
          );
          const walletVariance =
            range === 'all'
              ? round2(lifetimeEarnedNum - stats.netEarning)
              : 0;
          return {
            ...d,
            n: stats.n,
            grossFare: round2(stats.grossFare),
            commission: round2(stats.commission),
            tips: round2(stats.tips),
            netEarning: round2(stats.netEarning),
            earning: round2(stats.netEarning),
            tripEarning: round2(stats.netEarning),
            walletBalance: balances.available.plus(balances.pending).toFixed(2),
            available: balances.available.toFixed(2),
            pending: balances.pending.toFixed(2),
            lifetimeEarned: balances.lifetimeEarned.toFixed(2),
            lifetimePaidOut: balances.lifetimePaidOut.toFixed(2),
            walletVariance,
          };
        }
        return {
          ...d,
          n: stats.n,
          grossFare: round2(stats.grossFare),
          commission: round2(stats.commission),
          tips: round2(stats.tips),
          netEarning: round2(stats.netEarning),
          earning: round2(stats.netEarning),
          tripEarning: round2(stats.netEarning),
          walletBalance: round2(stats.netEarning).toFixed(2),
          available: round2(stats.netEarning).toFixed(2),
          pending: '0.00',
          lifetimeEarned: round2(stats.netEarning).toFixed(2),
          lifetimePaidOut: '0.00',
          walletVariance: 0,
        };
      }),
    );

    items.sort((a, b) => b.netEarning - a.netEarning || b.n - a.n);

    const summary = items.reduce(
      (acc, r) => ({
        trips: acc.trips + r.n,
        grossFare: round2(acc.grossFare + r.grossFare),
        commission: round2(acc.commission + r.commission),
        tips: round2(acc.tips + r.tips),
        netEarning: round2(acc.netEarning + r.netEarning),
        walletBalance: round2(acc.walletBalance + asNum(r.walletBalance)),
        available: round2(acc.available + asNum(r.available)),
        pending: round2(acc.pending + asNum(r.pending)),
        lifetimePaidOut: round2(acc.lifetimePaidOut + asNum(r.lifetimePaidOut)),
      }),
      {
        trips: 0,
        grossFare: 0,
        commission: 0,
        tips: 0,
        netEarning: 0,
        walletBalance: 0,
        available: 0,
        pending: 0,
        lifetimePaidOut: 0,
      },
    );

    return {
      range: { key: range, start, end },
      summary,
      items,
    };
  }

  // ---------- Driver payout / bank details review ----------

  private parsePayoutSettings(raw: unknown): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return raw as Record<string, unknown>;
  }

  private serializePayoutReview(driver: {
    id: string;
    userId: string;
    fullName: string;
    approvalStatus: DriverApprovalStatus;
    isActivated: boolean;
    payoutSettingsJson: Prisma.JsonValue;
    stripeAccountId?: string | null;
    stripeAccountStatus?: string | null;
    stripeChargesEnabled?: boolean | null;
    stripePayoutsEnabled?: boolean | null;
    updatedAt: Date;
    user?: { email: string | null; phoneE164: string | null } | null;
  }) {
    const payout = this.parsePayoutSettings(driver.payoutSettingsJson);
    const stripeActive =
      Boolean(driver.stripeAccountId) &&
      Boolean(driver.stripePayoutsEnabled) &&
      driver.stripeAccountStatus === 'ACTIVE';
    const status = String(
      payout.status ??
        (stripeActive
          ? 'VERIFIED'
          : payout.outpaymentCurrency
            ? 'CONFIGURED'
            : 'NOT_CONFIGURED'),
    );
    return {
      driverId: driver.id,
      userId: driver.userId,
      fullName: driver.fullName,
      email: driver.user?.email ?? null,
      phoneE164: driver.user?.phoneE164 ?? null,
      approvalStatus: driver.approvalStatus,
      isActivated: driver.isActivated,
      payoutStatus: status,
      billingPeriod: payout.billingPeriod ?? null,
      outpaymentCurrency: payout.outpaymentCurrency ?? 'CAD',
      bankCountry: payout.bankCountry ?? 'Canada',
      payoutMethod:
        payout.payoutMethod ??
        (driver.stripeAccountId ? 'stripe_express' : null),
      accountHolderName: payout.accountHolderName ?? null,
      accountMask: payout.accountMask ?? null,
      reviewedAt: payout.reviewedAt ?? null,
      reviewedByAdminId: payout.reviewedByAdminId ?? null,
      reviewNote: payout.reviewNote ?? null,
      stripeAccountId: driver.stripeAccountId ?? null,
      stripeAccountStatus: driver.stripeAccountStatus ?? 'UNLINKED',
      stripeChargesEnabled: Boolean(driver.stripeChargesEnabled),
      stripePayoutsEnabled: Boolean(driver.stripePayoutsEnabled),
      updatedAt: driver.updatedAt.toISOString(),
    };
  }

  async listPayoutReviews(statusFilter?: string) {
    const wanted = (statusFilter || 'PENDING').trim().toUpperCase();
    const drivers = await this.prisma.driverProfile.findMany({
      where: {
        OR: [
          { NOT: { payoutSettingsJson: { equals: {} } } },
          { stripeAccountId: { not: null } },
        ],
      },
      select: {
        id: true,
        userId: true,
        fullName: true,
        approvalStatus: true,
        isActivated: true,
        payoutSettingsJson: true,
        stripeAccountId: true,
        stripeAccountStatus: true,
        stripeChargesEnabled: true,
        stripePayoutsEnabled: true,
        updatedAt: true,
        user: { select: { email: true, phoneE164: true } },
      },
      orderBy: { updatedAt: 'desc' },
      take: 500,
    });

    const rows = drivers
      .map((d) => this.serializePayoutReview(d))
      .filter((r) => {
        if (wanted === 'ALL') {
          return (
            r.payoutStatus !== 'NOT_CONFIGURED' || Boolean(r.stripeAccountId)
          );
        }
        return r.payoutStatus === wanted;
      });

    return rows;
  }

  async getPayoutDetailsForUser(userId: string) {
    const driver = await this.prisma.driverProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        userId: true,
        fullName: true,
        approvalStatus: true,
        isActivated: true,
        payoutSettingsJson: true,
        stripeAccountId: true,
        stripeAccountStatus: true,
        stripeChargesEnabled: true,
        stripePayoutsEnabled: true,
        updatedAt: true,
        user: { select: { email: true, phoneE164: true } },
      },
    });
    if (!driver) throw new NotFoundException('Driver profile not found');
    return this.serializePayoutReview(driver);
  }

  async reviewPayoutDetails(
    adminId: string,
    userId: string,
    dto: { decision: 'APPROVE' | 'REJECT'; note?: string },
    ip?: string,
  ) {
    const driver = await this.prisma.driverProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        userId: true,
        fullName: true,
        approvalStatus: true,
        isActivated: true,
        payoutSettingsJson: true,
        updatedAt: true,
        user: { select: { email: true, phoneE164: true } },
      },
    });
    if (!driver) throw new NotFoundException('Driver profile not found');

    const current = this.parsePayoutSettings(driver.payoutSettingsJson);
    const configured = !!(
      current.payoutMethod &&
      current.outpaymentCurrency &&
      current.bankCountry
    );
    if (!configured) {
      throw new BadRequestException(
        'Driver has not submitted complete payout details yet',
      );
    }

    const currentStatus = String(current.status ?? 'NOT_CONFIGURED');
    if (dto.decision === 'APPROVE') {
      if (currentStatus === 'VERIFIED' || currentStatus === 'CONFIGURED') {
        return this.serializePayoutReview(driver);
      }
      if (currentStatus !== 'PENDING' && currentStatus !== 'REJECTED') {
        throw new BadRequestException(
          `Cannot approve payout details in status ${currentStatus}`,
        );
      }
    } else {
      // REJECT
      if (
        currentStatus !== 'PENDING' &&
        currentStatus !== 'VERIFIED' &&
        currentStatus !== 'CONFIGURED' &&
        currentStatus !== 'REJECTED'
      ) {
        throw new BadRequestException(
          `Cannot reject payout details in status ${currentStatus}`,
        );
      }
      if (!(dto.note && dto.note.trim().length >= 2)) {
        throw new BadRequestException('A rejection note is required');
      }
    }

    const nextStatus = dto.decision === 'APPROVE' ? 'VERIFIED' : 'REJECTED';
    const nowIso = new Date().toISOString();
    const next = {
      ...current,
      status: nextStatus,
      reviewedAt: nowIso,
      reviewedByAdminId: adminId,
      reviewNote: dto.note?.trim() || null,
    };

    const updated = await this.prisma.driverProfile.update({
      where: { id: driver.id },
      data: { payoutSettingsJson: next },
      select: {
        id: true,
        userId: true,
        fullName: true,
        approvalStatus: true,
        isActivated: true,
        payoutSettingsJson: true,
        updatedAt: true,
        user: { select: { email: true, phoneE164: true } },
      },
    });

    await this.audit(
      adminId,
      dto.decision === 'APPROVE'
        ? 'PAYOUT_DETAILS_APPROVED'
        : 'PAYOUT_DETAILS_REJECTED',
      'DriverProfile',
      driver.id,
      {
        ip,
        before: { status: currentStatus },
        after: { status: nextStatus, note: next.reviewNote, userId },
      },
    );

    void this.notifications.sendToUser({
      userId,
      title:
        dto.decision === 'APPROVE'
          ? 'Payout details approved'
          : 'Payout details need update',
      body:
        dto.decision === 'APPROVE'
          ? 'Your bank / payout details were verified. You can withdraw available earnings.'
          : `Your payout details were rejected${dto.note ? `: ${dto.note.trim()}` : ''}. Please update them in the app.`,
      templateKey:
        dto.decision === 'APPROVE'
          ? 'wallet.payout_details_approved'
          : 'wallet.payout_details_rejected',
      eventId: `wallet.payout_details.${nextStatus.toLowerCase()}.${driver.id}.${nowIso}`,
      data: {
        type: 'wallet.payout_details',
        status: nextStatus,
        deepLink: '/onboarding/payment',
      },
    });

    return this.serializePayoutReview(updated);
  }

  // ---------- Pricing / promos / cms / catalog ----------

  listFareRules() {
    return this.prisma.fareRule.findMany({
      // Old non-CAD rules are listed so that they can be deleted.
      where: { serviceType: { in: OFFERED_SERVICE_TYPES } },
      orderBy: [{ serviceType: 'asc' }, { vehicleClass: 'asc' }],
    });
  }

  async deleteFareRule(adminId: string, id: string, ip?: string) {
    const before = await this.prisma.fareRule.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Fare rule not found');
    if (before.currency === 'CAD' && before.vehicleClass === '*') {
      throw new BadRequestException(
        'The general (*) rule is required for booking. Edit its rates instead.',
      );
    }
    await this.prisma.fareRule.delete({ where: { id } });
    await this.audit(adminId, 'PRICING_CHANGE', 'FareRule', id, { ip, before });
    return { ok: true };
  }

  async upsertFareRule(
    adminId: string,
    id: string | undefined,
    data: Prisma.FareRuleUncheckedCreateInput,
    ip?: string,
  ) {
    const before = id
      ? await this.prisma.fareRule.findUnique({ where: { id } })
      : null;
    this.assertFareRule(before, data);
    let row;
    try {
      row = id
        ? await this.prisma.fareRule.update({ where: { id }, data })
        : await this.prisma.fareRule.create({
            data: {
              ...data,
              platformCommissionPct:
                data.platformCommissionPct ?? DEFAULT_COMMISSION_PCT,
            },
          });
    } catch (e) {
      if ((e as { code?: string })?.code === 'P2002') {
        throw new BadRequestException(
          'A fare rule for this service, class and currency already exists',
        );
      }
      throw e;
    }
    await this.audit(adminId, 'PRICING_CHANGE', 'FareRule', row.id, {
      ip,
      before,
      after: row,
    });
    return row;
  }

  private assertFareRule(
    before: {
      serviceType: string;
      vehicleClass: string;
      currency: string;
      minBidMultiplier: unknown;
      maxBidMultiplier: unknown;
    } | null,
    data: Prisma.FareRuleUncheckedCreateInput,
  ) {
    const min = Number(
      data.minBidMultiplier ?? before?.minBidMultiplier ?? 0.8,
    );
    const max = Number(
      data.maxBidMultiplier ?? before?.maxBidMultiplier ?? 1.5,
    );
    if (min > max) {
      throw new BadRequestException(
        'Minimum bid multiplier cannot exceed the maximum',
      );
    }
    // Every quote falls back to the "*" rule, so it must stay usable.
    if (before?.vehicleClass === '*' && before.currency === 'CAD') {
      const moved =
        data.serviceType !== before.serviceType ||
        (data.vehicleClass ?? before.vehicleClass) !== before.vehicleClass ||
        (data.currency ?? before.currency) !== before.currency;
      if (moved || data.isActive === false) {
        throw new BadRequestException(
          'The default (*) rule cannot be deactivated or reassigned',
        );
      }
    }
  }

  /** Apps fall back to built-in categories when none are active. */
  private async assertAnotherActiveCategory(excludeId: string) {
    const others = await this.prisma.catalogItem.count({
      where: {
        serviceType: 'VEHICLE_CATEGORY',
        active: true,
        id: { not: excludeId },
      },
    });
    if (!others) {
      throw new BadRequestException(
        'At least one vehicle category must stay active',
      );
    }
  }

  async patchPromo(
    adminId: string,
    id: string,
    data: { active?: boolean; maxUses?: number; endsAt?: string | null },
    ip?: string,
  ) {
    const before = await this.prisma.promoCode.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Promo not found');
    const row = await this.prisma.promoCode.update({
      where: { id },
      data: {
        active: data.active,
        maxUses: data.maxUses,
        endsAt:
          data.endsAt === undefined
            ? undefined
            : data.endsAt
              ? new Date(data.endsAt)
              : null,
      },
    });
    await this.audit(adminId, 'PROMO_CHANGE', 'PromoCode', id, {
      ip,
      before,
      after: row,
    });
    return row;
  }

  listCmsPages(kind?: string) {
    return this.prisma.cmsPage.findMany({
      where: kind ? { kind } : {},
      orderBy: [{ kind: 'asc' }, { sortOrder: 'asc' }, { slug: 'asc' }],
    });
  }

  listCatalog() {
    return this.prisma.catalogItem.findMany({
      orderBy: { serviceType: 'asc' },
    });
  }

  async upsertCatalog(
    adminId: string,
    id: string | undefined,
    data: Prisma.CatalogItemUncheckedCreateInput,
    ip?: string,
  ) {
    const row = id
      ? await this.prisma.catalogItem.update({ where: { id }, data })
      : await this.prisma.catalogItem.create({ data });
    await this.audit(adminId, 'CATALOG_UPSERT', 'CatalogItem', row.id, {
      ip,
      after: row,
    });
    return row;
  }

  async listVehicleCategories() {
    const rows = await this.prisma.catalogItem.findMany({
      where: { serviceType: 'VEHICLE_CATEGORY' },
      orderBy: { createdAt: 'asc' },
    });
    if (!rows.length) {
      for (const vc of DEFAULT_VEHICLE_CATEGORIES) {
        const catalogSlug = `vc-${vc.slug}`;
        await this.prisma.catalogItem.upsert({
          where: { slug: catalogSlug },
          create: {
            serviceType: 'VEHICLE_CATEGORY',
            slug: catalogSlug,
            title: vc.title,
            description: vc.description,
            city: '',
            basePrice: vc.basePrice,
            currency: 'CAD',
            active: true,
            meta: {
              passengerSeats: vc.passengerSeats,
              luggagePlaces: vc.luggagePlaces,
              seatsRange: vc.seatsRange ?? null,
              imageAsset: vc.imageAsset,
              isLuxury: vc.isLuxury,
              sortOrder: vc.sortOrder,
            },
          },
          update: {},
        });
      }
      const seeded = await this.prisma.catalogItem.findMany({
        where: { serviceType: 'VEHICLE_CATEGORY' },
        orderBy: { createdAt: 'asc' },
      });
      return seeded
        .map((r) => serializeVehicleCategoryRow(r))
        .sort(
          (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
        );
    }
    return rows
      .map((r) => serializeVehicleCategoryRow(r))
      .sort(
        (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
      );
  }

  async upsertVehicleCategory(
    adminId: string,
    idOrSlug: string | undefined,
    data: {
      slug?: string;
      name: string;
      description?: string;
      basePrice?: number;
      currency?: string;
      passengerSeats?: number;
      luggagePlaces?: number;
      seatsRange?: string | null;
      imageAsset?: string;
      isLuxury?: boolean;
      sortOrder?: number;
      active?: boolean;
    },
    ip?: string,
  ) {
    if (!data.name?.trim()) {
      throw new BadRequestException('Category name is required');
    }
    for (const [label, value] of [
      ['Price', data.basePrice],
      ['Seats', data.passengerSeats],
      ['Bags', data.luggagePlaces],
    ] as const) {
      if (value != null && !(Number(value) >= 0)) {
        throw new BadRequestException(`${label} must be zero or more`);
      }
    }
    const rawSlug = (data.slug || idOrSlug || data.name)
      .toLowerCase()
      .trim()
      .replace(/^vc-/, '')
      .replace(/[^a-z0-9_]+/g, '_');
    const catalogSlug = `vc-${rawSlug}`;
    const passengerSeats = Number(data.passengerSeats ?? 4);
    const luggagePlaces = Number(data.luggagePlaces ?? 2);
    const seatsRange =
      data.seatsRange && data.seatsRange.trim() ? data.seatsRange.trim() : null;
    const description =
      data.description?.trim() ||
      `Seating capacity: Up to ${seatsRange ?? passengerSeats} passengers\nLuggage capacity: Up to ${luggagePlaces} standard bags`;
    const meta = {
      passengerSeats,
      luggagePlaces,
      seatsRange,
      imageAsset: data.imageAsset?.trim() || `assets/vehicles/${rawSlug}.png`,
      isLuxury: Boolean(data.isLuxury),
      sortOrder: Number(data.sortOrder ?? 10),
    };

    const existing = idOrSlug
      ? await this.prisma.catalogItem.findFirst({
          where: {
            serviceType: 'VEHICLE_CATEGORY',
            OR: [
              { id: idOrSlug },
              { slug: idOrSlug },
              { slug: `vc-${idOrSlug.replace(/^vc-/, '')}` },
            ],
          },
        })
      : await this.prisma.catalogItem.findUnique({
          where: { slug: catalogSlug },
        });

    if (existing?.active && data.active === false) {
      await this.assertAnotherActiveCategory(existing.id);
    }

    const row = existing
      ? await this.prisma.catalogItem.update({
          where: { id: existing.id },
          data: {
            title: data.name.trim(),
            description,
            basePrice: Number(data.basePrice ?? existing.basePrice ?? 25),
            currency: (
              data.currency ??
              existing.currency ??
              'CAD'
            ).toUpperCase(),
            active:
              data.active !== undefined
                ? Boolean(data.active)
                : existing.active,
            meta,
          },
        })
      : await this.prisma.catalogItem.create({
          data: {
            serviceType: 'VEHICLE_CATEGORY',
            slug: catalogSlug,
            title: data.name.trim(),
            description,
            city: '',
            basePrice: Number(data.basePrice ?? 25),
            currency: (data.currency ?? 'CAD').toUpperCase(),
            active: data.active !== false,
            meta,
          },
        });

    await this.audit(
      adminId,
      'VEHICLE_CATEGORY_UPSERT',
      'CatalogItem',
      row.id,
      {
        ip,
        before: existing,
        after: row,
      },
    );
    return serializeVehicleCategoryRow(row);
  }

  async deleteVehicleCategory(adminId: string, idOrSlug: string, ip?: string) {
    const existing = await this.prisma.catalogItem.findFirst({
      where: {
        serviceType: 'VEHICLE_CATEGORY',
        OR: [
          { id: idOrSlug },
          { slug: idOrSlug },
          { slug: `vc-${idOrSlug.replace(/^vc-/, '')}` },
        ],
      },
    });
    if (!existing) throw new NotFoundException('Vehicle category not found');
    if (existing.active) await this.assertAnotherActiveCategory(existing.id);
    await this.prisma.catalogItem.delete({ where: { id: existing.id } });
    await this.audit(
      adminId,
      'VEHICLE_CATEGORY_DELETE',
      'CatalogItem',
      existing.id,
      { ip, before: existing },
    );
    return { ok: true, id: existing.id, slug: existing.slug };
  }

  listReferrals() {
    return this.prisma.referralRedemption.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  async growthStats() {
    const promos = await this.prisma.promoCode.findMany();
    const rides = await this.reporting.ride.findMany({
      where: { promoCode: { not: null } },
      select: {
        promoCode: true,
        createdAt: true,
        status: true,
        priceSnapshot: true,
      },
    });
    const usage: Record<string, { rides: number; discount: number }> = {};
    for (const r of rides) {
      const code = r.promoCode ?? '';
      usage[code] = usage[code] ?? { rides: 0, discount: 0 };
      usage[code].rides += 1;
      usage[code].discount += snapField(r.priceSnapshot, 'promoDiscount');
    }
    const referrals = await this.prisma.referralRedemption.findMany();
    const pax = await this.reporting.passengerProfile.findMany({
      select: {
        id: true,
        isVip: true,
        createdAt: true,
        _count: { select: { rides: true } },
      },
    });
    const returning = pax.filter((p) => p._count.rides >= 2).length;
    return {
      promos: promos.map((p) => ({
        ...p,
        usage: usage[p.code] ?? { rides: 0, discount: 0 },
      })),
      referrals: {
        count: referrals.length,
        firstRide: referrals.filter((r) => r.creditAmount > 0).length,
      },
      vip: {
        active: pax.filter((p) => p.isVip).length,
        conversion: pax.length
          ? Math.round(
              (pax.filter((p) => p.isVip).length / pax.length) * 1000,
            ) / 10
          : 0,
      },
      repeatRideRate: pax.length
        ? Math.round((returning / pax.length) * 1000) / 10
        : 0,
    };
  }

  // ---------- Trust ----------

  async flaggedChat() {
    return this.prisma.chatMessage.findMany({
      where: { flagged: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        thread: { include: { ride: { select: { id: true, status: true } } } },
      },
    });
  }

  async listChatThreads(opts?: { flaggedOnly?: boolean; take?: number }) {
    const take = Math.min(opts?.take ?? 100, 200);
    const threads = await this.prisma.chatThread.findMany({
      orderBy: { createdAt: 'desc' },
      take,
      include: {
        ride: {
          select: {
            id: true,
            status: true,
            fromLabel: true,
            toLabel: true,
            passenger: { select: { fullName: true, userId: true } },
            assignedDriverId: true,
            selectedOffer: {
              select: {
                driver: { select: { fullName: true, userId: true } },
              },
            },
          },
        },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        _count: { select: { messages: true } },
      },
    });

    const mapped = threads.map((t) => {
      const last = t.messages[0];
      const flaggedInLast = last?.flagged === true;
      return {
        id: t.id,
        rideId: t.rideId,
        publicCode: ridePublicCode(t.rideId),
        status: t.ride.status,
        fromLabel: t.ride.fromLabel,
        toLabel: t.ride.toLabel,
        passengerName: t.ride.passenger.fullName,
        driverName: t.ride.selectedOffer?.driver.fullName ?? null,
        messageCount: t._count.messages,
        lastMessage: last?.body ?? null,
        lastMessageAt: last?.createdAt ?? t.createdAt,
        lastFlagged: flaggedInLast,
        createdAt: t.createdAt,
      };
    });

    if (opts?.flaggedOnly) {
      const flaggedThreadIds = await this.prisma.chatMessage.findMany({
        where: { flagged: true },
        select: { threadId: true },
        distinct: ['threadId'],
      });
      const set = new Set(flaggedThreadIds.map((f) => f.threadId));
      return mapped.filter((m) => set.has(m.id));
    }
    return mapped;
  }

  async getChatThreadByRide(rideId: string, adminId?: string) {
    const ride = await this.prisma.ride.findUnique({
      where: { id: rideId },
      select: {
        id: true,
        status: true,
        fromLabel: true,
        toLabel: true,
        passenger: {
          select: {
            fullName: true,
            userId: true,
            user: { select: { id: true, email: true, phoneE164: true } },
          },
        },
        selectedOffer: {
          select: {
            driver: {
              select: {
                fullName: true,
                userId: true,
                user: { select: { id: true, email: true, phoneE164: true } },
              },
            },
          },
        },
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const thread = await this.prisma.chatThread.findUnique({
      where: { rideId },
      include: {
        messages: {
          orderBy: { createdAt: 'asc' },
          take: 500,
        },
      },
    });

    const senderIds = [
      ...new Set((thread?.messages ?? []).map((m) => m.senderId)),
    ];
    const senders = senderIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: senderIds } },
          select: {
            id: true,
            role: true,
            email: true,
            passengerProfile: { select: { fullName: true } },
            driverProfile: { select: { fullName: true } },
          },
        })
      : [];
    const senderMap = new Map(senders.map((s) => [s.id, s]));

    if (adminId) {
      await this.prisma.auditLog.create({
        data: {
          actorId: adminId,
          action: 'chat.admin.view',
          resource: 'ChatThread',
          resourceId: thread?.id ?? rideId,
          meta: { rideId },
        },
      });
    }

    return {
      rideId: ride.id,
      publicCode: ridePublicCode(ride.id),
      status: ride.status,
      fromLabel: ride.fromLabel,
      toLabel: ride.toLabel,
      passenger: {
        name: ride.passenger.fullName,
        userId: ride.passenger.userId,
      },
      driver: ride.selectedOffer
        ? {
            name: ride.selectedOffer.driver.fullName,
            userId: ride.selectedOffer.driver.userId,
          }
        : null,
      threadId: thread?.id ?? null,
      messages: (thread?.messages ?? []).map((m) => {
        const s = senderMap.get(m.senderId);
        const name =
          s?.passengerProfile?.fullName ||
          s?.driverProfile?.fullName ||
          s?.email ||
          m.senderId;
        return {
          id: m.id,
          senderId: m.senderId,
          senderName: name,
          senderRole: s?.role ?? null,
          body: m.body,
          flagged: m.flagged,
          deletedAt: m.deletedAt,
          createdAt: m.createdAt,
        };
      }),
    };
  }

  async sendChatMessage(adminId: string, rideId: string, rawBody: string) {
    const body = (rawBody ?? '').trim();
    if (!body) throw new BadRequestException('Message body required');

    const ride = await this.prisma.ride.findUnique({
      where: { id: rideId },
      include: {
        passenger: true,
        selectedOffer: { include: { driver: true } },
      },
    });
    if (!ride) throw new NotFoundException('Ride not found');

    const thread = await this.prisma.chatThread.upsert({
      where: { rideId },
      create: { rideId },
      update: {},
    });

    const msg = await this.prisma.chatMessage.create({
      data: { threadId: thread.id, senderId: adminId, body },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: adminId,
        action: 'chat.admin.send',
        resource: 'ChatMessage',
        resourceId: msg.id,
        meta: { rideId },
      },
    });

    // Notify customer (passenger and/or driver)
    const passengerUserId = ride.passenger.userId;
    let driverUserId = ride.selectedOffer?.driver.userId ?? null;
    if (!driverUserId && ride.assignedDriverId) {
      const assigned = await this.prisma.driverProfile.findUnique({
        where: { id: ride.assignedDriverId },
        select: { userId: true },
      });
      driverUserId = assigned?.userId ?? null;
    }

    const preview = body.length > 120 ? `${body.slice(0, 117)}…` : body;
    const targets = [passengerUserId, driverUserId].filter(Boolean) as string[];
    for (const tId of targets) {
      const isPass = tId === passengerUserId;
      void this.notifications
        .sendToUser({
          userId: tId,
          title: 'Support message from Can-Ride',
          body: preview,
          templateKey: 'chat_support_message',
          eventId: `chat.support.${msg.id}.${tId}`,
          targetRole: isPass ? ['PASSENGER', 'PASSENGER_WEB'] : 'DRIVER',
          data: {
            type: 'chat',
            rideId,
            messageId: msg.id,
            deepLink: isPass ? `/ride/${rideId}/chat` : `/chat/${rideId}`,
          },
        })
        .catch(() => undefined);
    }

    return msg;
  }

  async riskAccounts() {
    const users = await this.prisma.user.findMany({
      where: { role: { in: [UserRole.PASSENGER, UserRole.DRIVER] } },
      take: 300,
      include: {
        riskFlags: { where: { open: true } },
        watchlistEntries: true,
        passengerProfile: { select: { id: true } },
        driverProfile: { select: { id: true } },
      },
    });
    const results = [];
    for (const u of users) {
      const rideWhere: Prisma.RideWhereInput = u.passengerProfile
        ? { passengerId: u.passengerProfile.id }
        : u.driverProfile
          ? { assignedDriverId: u.driverProfile.id }
          : { id: '__none__' };
      const rides = await this.prisma.ride.findMany({
        where: rideWhere,
        select: { status: true, payments: { select: { status: true } } },
      });
      const cancelled = rides.filter((r) =>
        CANCELLED.includes(r.status),
      ).length;
      const completed = rides.filter(
        (r) => r.status === RideStatus.COMPLETED,
      ).length;
      const failedPay = rides.reduce(
        (s, r) => s + r.payments.filter((p) => /fail/i.test(p.status)).length,
        0,
      );
      const flagged = await this.prisma.chatMessage.count({
        where: { senderId: u.id, flagged: true },
      });
      const refunds = await this.prisma.refund.count({
        where: { requestedById: u.id },
      });
      const risk = this.riskScoreFromSignals({
        cancelled,
        completed,
        failedPay,
        flagged,
        refunds,
        suspended: u.isSuspended,
      });
      if (risk.score >= 20 || u.watchlistEntries.length || u.riskFlags.length) {
        results.push({
          id: u.id,
          email: u.email,
          role: u.role,
          isSuspended: u.isSuspended,
          watchlisted: u.watchlistEntries.length > 0,
          flags: u.riskFlags,
          ...risk,
        });
      }
    }
    results.sort((a, b) => b.score - a.score);
    return results.slice(0, 100);
  }

  async watchlist(adminId: string, userId: string, reason: string) {
    const row = await this.prisma.watchlistEntry.upsert({
      where: { userId },
      create: { userId, reason, createdById: adminId },
      update: { reason },
    });
    await this.audit(adminId, 'WATCHLIST_ADD', 'User', userId, { reason });
    return row;
  }

  async unwatch(adminId: string, userId: string) {
    await this.prisma.watchlistEntry.deleteMany({ where: { userId } });
    await this.audit(adminId, 'WATCHLIST_REMOVE', 'User', userId);
    return { ok: true };
  }

  listWatchlist() {
    return this.prisma.watchlistEntry.findMany({
      include: {
        user: {
          select: {
            id: true,
            email: true,
            role: true,
            isSuspended: true,
            passengerProfile: { select: { fullName: true } },
            driverProfile: { select: { fullName: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listCases(params: {
    queue?: string;
    adminId?: string;
    type?: SupportCaseType;
  }) {
    const where: Prisma.SupportCaseWhereInput = {};
    if (params.type) {
      where.type = params.type;
    }
    const q = params.queue;
    if (q === 'unassigned') where.assigneeId = null;
    else if (q === 'assigned' && params.adminId)
      where.assigneeId = params.adminId;
    else if (q === 'pending') where.status = SupportCaseStatus.PENDING;
    else if (q === 'under_review')
      where.status = SupportCaseStatus.UNDER_REVIEW;
    else if (q === 'legal') where.status = SupportCaseStatus.LEGAL_ISSUE;
    else if (q === 'escalated') where.status = SupportCaseStatus.ESCALATED;
    else if (q === 'resolved')
      where.status = {
        in: [SupportCaseStatus.RESOLVED, SupportCaseStatus.DISMISSED],
      };
    else if (q === 'dismissed') where.status = SupportCaseStatus.DISMISSED;
    else if (q === 'sla') {
      where.status = {
        notIn: [SupportCaseStatus.RESOLVED, SupportCaseStatus.DISMISSED],
      };
      where.slaDueAt = { lt: new Date() };
    } else if (q === 'open') {
      where.status = {
        in: [
          SupportCaseStatus.OPEN,
          SupportCaseStatus.PENDING,
          SupportCaseStatus.UNDER_REVIEW,
          SupportCaseStatus.ASSIGNED,
          SupportCaseStatus.ESCALATED,
          SupportCaseStatus.LEGAL_ISSUE,
        ],
      };
    } else if (q && q !== 'all') {
      const upperQ = q.toUpperCase();
      if (
        Object.values(SupportCaseStatus).includes(upperQ as SupportCaseStatus)
      ) {
        where.status = upperQ as SupportCaseStatus;
      }
    }
    const caseInclude = {
      assignee: { select: { id: true, email: true, role: true } },
      createdBy: { select: { id: true, email: true, role: true } },
      passenger: {
        select: {
          id: true,
          fullName: true,
          userId: true,
          user: { select: { id: true, email: true, phoneE164: true } },
        },
      },
      driver: {
        select: {
          id: true,
          fullName: true,
          userId: true,
          user: { select: { id: true, email: true, phoneE164: true } },
        },
      },
      ride: {
        select: {
          id: true,
          fromLabel: true,
          toLabel: true,
          status: true,
          serviceType: true,
          pickupAt: true,
        },
      },
      payment: {
        select: { id: true, amount: true, currency: true, status: true },
      },
      notes: { orderBy: { createdAt: 'asc' as const }, take: 20 },
    };

    return this.prisma.supportCase.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: caseInclude,
    });
  }

  async listCaseAssignees() {
    return this.prisma.user.findMany({
      where: {
        role: { in: [UserRole.ADMIN, UserRole.SUPER_ADMIN] },
        isSuspended: false,
      },
      select: {
        id: true,
        email: true,
        role: true,
      },
      orderBy: { email: 'asc' },
    });
  }

  async getCase(id: string) {
    const row = await this.prisma.supportCase.findUnique({
      where: { id },
      include: {
        assignee: { select: { id: true, email: true, role: true } },
        createdBy: { select: { id: true, email: true, role: true } },
        passenger: {
          select: {
            id: true,
            fullName: true,
            userId: true,
            user: { select: { id: true, email: true, phoneE164: true } },
          },
        },
        driver: {
          select: {
            id: true,
            fullName: true,
            userId: true,
            user: { select: { id: true, email: true, phoneE164: true } },
          },
        },
        ride: {
          select: {
            id: true,
            fromLabel: true,
            toLabel: true,
            status: true,
            serviceType: true,
            pickupAt: true,
          },
        },
        payment: {
          select: { id: true, amount: true, currency: true, status: true },
        },
        notes: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!row) throw new NotFoundException('Case not found');
    return row;
  }

  async createCase(
    adminId: string,
    dto: {
      title: string;
      type?: SupportCaseType;
      passengerProfileId?: string;
      driverProfileId?: string;
      rideId?: string;
      paymentId?: string;
      slaHours?: number;
    },
  ) {
    const slaDueAt = dto.slaHours
      ? new Date(Date.now() + dto.slaHours * 3600_000)
      : new Date(Date.now() + 24 * 3600_000);
    const row = await this.prisma.supportCase.create({
      data: {
        title: dto.title,
        type: dto.type ?? SupportCaseType.GENERAL,
        createdById: adminId,
        passengerProfileId: dto.passengerProfileId,
        driverProfileId: dto.driverProfileId,
        rideId: dto.rideId,
        paymentId: dto.paymentId,
        slaDueAt,
      },
    });
    await this.audit(adminId, 'CASE_CREATE', 'SupportCase', row.id);
    return row;
  }

  async updateCase(
    adminId: string,
    id: string,
    dto: {
      status?: SupportCaseStatus;
      assigneeId?: string | null;
      note?: string;
    },
  ) {
    const before = await this.prisma.supportCase.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Case not found');

    let nextStatus = dto.status;
    if (!nextStatus) {
      if (dto.assigneeId !== undefined) {
        if (dto.assigneeId && before.status === SupportCaseStatus.OPEN) {
          nextStatus = SupportCaseStatus.ASSIGNED;
        } else if (
          dto.assigneeId === null &&
          before.status === SupportCaseStatus.ASSIGNED
        ) {
          nextStatus = SupportCaseStatus.OPEN;
        }
      }
    }

    const row = await this.prisma.supportCase.update({
      where: { id },
      data: {
        status: nextStatus ?? undefined,
        assigneeId: dto.assigneeId === undefined ? undefined : dto.assigneeId,
      },
      include: { notes: true },
    });
    if (dto.note && dto.note.trim()) {
      await this.prisma.supportCaseNote.create({
        data: { caseId: id, authorId: adminId, body: dto.note.trim() },
      });
    }
    await this.audit(adminId, 'CASE_UPDATE', 'SupportCase', id, {
      before,
      after: row,
    });
    return this.prisma.supportCase.findUnique({
      where: { id },
      include: {
        assignee: { select: { id: true, email: true, role: true } },
        createdBy: { select: { id: true, email: true, role: true } },
        passenger: {
          select: {
            id: true,
            fullName: true,
            userId: true,
            user: { select: { id: true, email: true, phoneE164: true } },
          },
        },
        driver: {
          select: {
            id: true,
            fullName: true,
            userId: true,
            user: { select: { id: true, email: true, phoneE164: true } },
          },
        },
        ride: {
          select: {
            id: true,
            fromLabel: true,
            toLabel: true,
            status: true,
            serviceType: true,
            pickupAt: true,
          },
        },
        payment: {
          select: { id: true, amount: true, currency: true, status: true },
        },
        notes: { orderBy: { createdAt: 'asc' } },
      },
    });
  }

  // ---------- Comms / platform ----------

  listTemplates() {
    return this.prisma.notificationTemplate.findMany({
      orderBy: { key: 'asc' },
    });
  }

  async upsertTemplate(data: {
    id?: string;
    key: string;
    channel: string;
    title: string;
    body: string;
    active?: boolean;
  }) {
    if (data.id) {
      return this.prisma.notificationTemplate.update({
        where: { id: data.id },
        data: {
          channel: data.channel,
          title: data.title,
          body: data.body,
          active: data.active,
        },
      });
    }
    return this.prisma.notificationTemplate.upsert({
      where: { key: data.key },
      create: {
        key: data.key,
        channel: data.channel,
        title: data.title,
        body: data.body,
        active: data.active ?? true,
      },
      update: { title: data.title, body: data.body, channel: data.channel },
    });
  }

  listDeliveries(channel?: string) {
    const where: Prisma.NotificationDeliveryWhereInput = {};
    if (channel && channel !== 'all') {
      const ch = channel.toLowerCase();
      if (ch === 'push' || ch === 'fcm') {
        where.OR = [
          { channel: 'push' },
          { channel: 'fcm' },
          { provider: 'fcm' },
        ];
      } else if (ch === 'sms') {
        where.OR = [{ channel: 'sms' }, { provider: 'twilio' }];
      } else if (ch === 'email') {
        where.OR = [
          { channel: 'email' },
          { provider: 'smtp' },
          { provider: 'relay' },
          { provider: 'resend' },
        ];
      } else {
        where.channel = ch;
      }
    }
    return this.prisma.notificationDelivery.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        user: {
          select: {
            id: true,
            email: true,
            phoneE164: true,
            role: true,
            passengerProfile: { select: { fullName: true } },
            driverProfile: { select: { fullName: true } },
          },
        },
      },
    });
  }

  listCampaigns() {
    return this.prisma.notificationCampaign.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  async sendBroadcast(
    adminId: string,
    dto: {
      channel: string;
      segment: string;
      title: string;
      body: string;
      city?: string;
      templateKey?: string;
      userId?: string;
      userIds?: string[];
      imageUrl?: string;
      deepLink?: string;
      guestBanner?: boolean;
    },
  ) {
    const campaign = await this.prisma.notificationCampaign.create({
      data: {
        title: dto.title,
        channel: dto.channel,
        segment: dto.segment,
        city: dto.city,
        templateKey: dto.templateKey,
        bodyTitle: dto.title,
        bodyText: dto.body,
        imageUrl: dto.imageUrl,
        targetUserIds: dto.userIds ?? (dto.userId ? [dto.userId] : undefined),
        status: 'SENDING',
        createdById: adminId,
        sentAt: new Date(),
      },
    });

    if (dto.guestBanner || dto.segment === 'GUESTS') {
      await this.prisma.inAppAnnouncement.create({
        data: {
          title: dto.title,
          body: dto.body,
          imageUrl: dto.imageUrl,
          ctaUrl: dto.deepLink,
          ctaLabel: dto.deepLink ? 'Open' : null,
          audience: 'GUESTS',
          active: true,
          createdById: adminId,
        },
      });
    }

    const users = await this.resolveSegment(dto.segment, dto.city, {
      userId: dto.userId,
      userIds: dto.userIds,
    });
    let sent = 0;
    for (const u of users) {
      if (dto.channel === 'sms' && u.phoneE164) {
        try {
          await this.sms.sendSms(u.phoneE164, dto.body);
          await this.notifications.logDelivery({
            userId: u.id,
            channel: 'sms',
            title: dto.title,
            body: dto.body,
            status: 'sent',
            templateKey: dto.templateKey,
          });
          sent += 1;
        } catch {
          await this.notifications.logDelivery({
            userId: u.id,
            channel: 'sms',
            title: dto.title,
            body: dto.body,
            status: 'failed',
          });
        }
      } else if (dto.channel === 'email' && u.email) {
        try {
          await this.notifications.logDelivery({
            userId: u.id,
            channel: 'email',
            title: dto.title,
            body: dto.body,
            status: 'sent',
            templateKey: dto.templateKey,
          });
          sent += 1;
        } catch {
          await this.notifications.logDelivery({
            userId: u.id,
            channel: 'email',
            title: dto.title,
            body: dto.body,
            status: 'failed',
          });
        }
      } else if (
        dto.channel === 'push' ||
        (dto.channel !== 'sms' && dto.channel !== 'email')
      ) {
        const result = await this.notifications.sendToUser({
          userId: u.id,
          title: dto.title,
          body: dto.body,
          templateKey: dto.templateKey ?? 'admin_broadcast',
          imageUrl: dto.imageUrl,
          eventId: `campaign.${campaign.id}.${u.id}`,
          data: {
            campaignId: campaign.id,
            type: 'admin_broadcast',
            ...(dto.deepLink ? { deepLink: dto.deepLink } : {}),
          },
        });
        if (!('skipped' in result && result.skipped)) sent += 1;
      }
    }
    await this.prisma.notificationCampaign.update({
      where: { id: campaign.id },
      data: { status: 'SENT' },
    });
    await this.audit(
      adminId,
      'NOTIFICATION_SEND',
      'NotificationCampaign',
      campaign.id,
      {
        meta: { sent, segment: dto.segment },
      },
    );
    return { campaign, sent, recipients: users.length };
  }

  async estimateBroadcast(dto: {
    segment: string;
    city?: string;
    userId?: string;
    userIds?: string[];
  }) {
    const users = await this.resolveSegment(dto.segment, dto.city, {
      userId: dto.userId,
      userIds: dto.userIds,
    });
    return { count: users.length };
  }

  async listActiveAnnouncements(audience?: string) {
    const now = new Date();
    return this.prisma.inAppAnnouncement.findMany({
      where: {
        active: true,
        startsAt: { lte: now },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
        ...(audience ? { audience: { in: [audience, 'ALL', 'GUESTS'] } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
  }

  private async resolveSegment(
    segment: string,
    city?: string,
    opts?: { userId?: string; userIds?: string[] },
  ) {
    if (segment === 'SINGLE' || opts?.userId || opts?.userIds?.length) {
      const ids = [
        ...(opts?.userIds ?? []),
        ...(opts?.userId ? [opts.userId] : []),
      ].filter(Boolean);
      if (!ids.length) return [];
      return this.prisma.user.findMany({
        where: { id: { in: ids }, isSuspended: false },
        select: { id: true, email: true, phoneE164: true, role: true },
      });
    }
    if (segment === 'GUESTS') {
      return [];
    }
    const where: Prisma.UserWhereInput = { isSuspended: false };
    if (segment === 'DRIVERS') where.role = UserRole.DRIVER;
    else if (segment === 'PASSENGERS' || segment === 'PASSENGERS_WITH_TOKEN') {
      where.role = UserRole.PASSENGER;
      if (segment === 'PASSENGERS_WITH_TOKEN') {
        where.deviceTokens = { some: {} };
      }
    } else if (segment === 'VIP') {
      where.passengerProfile = { isVip: true };
    }
    const users = await this.prisma.user.findMany({
      where,
      select: { id: true, email: true, phoneE164: true, role: true },
      take: 500,
    });
    if (segment === 'CITY' && city) {
      const inCity = await this.prisma.catalogItem.findMany({
        where: { city: { equals: city, mode: 'insensitive' } },
      });
      void inCity;
    }
    return users;
  }

  listAudit(params: { action?: string; resource?: string; q?: string }) {
    const where: Prisma.AuditLogWhereInput = {};
    if (params.action)
      where.action = { contains: params.action, mode: 'insensitive' };
    if (params.resource) where.resource = params.resource;
    if (params.q) {
      where.OR = [
        { action: { contains: params.q, mode: 'insensitive' } },
        { resourceId: params.q },
        { reason: { contains: params.q, mode: 'insensitive' } },
      ];
    }
    return this.prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 150,
      include: { actor: { select: { id: true, email: true } } },
    });
  }

  listSessions() {
    return this.prisma.userSession.findMany({
      orderBy: { lastSeenAt: 'desc' },
      take: 150,
      include: {
        user: { select: { id: true, email: true, role: true } },
      },
    });
  }

  listWebhooks() {
    return this.prisma.webhookEvent.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  listErrors() {
    return this.prisma.apiErrorEvent.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  listFlags() {
    return this.prisma.featureFlag.findMany({
      where: { key: { not: 'experiences_enabled' } },
      orderBy: { key: 'asc' },
    });
  }

  async setFlag(adminId: string, key: string, enabled: boolean) {
    const row = await this.prisma.featureFlag.update({
      where: { key },
      data: { enabled },
    });
    await this.audit(adminId, 'FEATURE_FLAG', 'FeatureFlag', row.id, {
      after: { key, enabled },
    });
    return row;
  }

  async platformHealth() {
    const db = await this.prisma.isReady();
    return {
      api: { status: 'up' },
      postgres: { status: db ? 'up' : 'down' },
      firebase: {
        status: this.firebase.isConfigured() ? 'up' : 'down',
        projectId: this.firebase.projectId,
      },
      payment: { status: 'up', name: this.launchGate.paymentName },
      payout: { status: 'up', name: this.launchGate.payoutName },
      sms: { status: 'up', name: this.launchGate.smsName },
      otp: { status: 'up', name: this.launchGate.otpName },
      launchGate: this.launchGate.status,
    };
  }

  getReportSchema() {
    return { datasets: REPORT_DATASETS };
  }

  async csvReport(
    kind: string,
    opts?: { fields?: string; from?: string; to?: string },
  ) {
    const dataset = REPORT_DATASETS.find((d) => d.kind === kind);
    if (!dataset) {
      throw new BadRequestException(`Unsupported report kind: ${kind}`);
    }

    const allowedKeys = new Set(dataset.fields.map((f) => f.key));
    let selectedKeys: string[];
    if (opts?.fields !== undefined) {
      const seen = new Set<string>();
      selectedKeys = [];
      for (const rawKey of opts.fields.split(',')) {
        const key = rawKey.trim();
        if (!key) continue;
        if (!allowedKeys.has(key)) {
          throw new BadRequestException(`Unknown report field: ${key}`);
        }
        if (!seen.has(key)) {
          seen.add(key);
          selectedKeys.push(key);
        }
      }
      if (selectedKeys.length === 0) {
        throw new BadRequestException('Select at least one field to export');
      }
    } else {
      selectedKeys = dataset.fields.map((f) => f.key);
    }

    const fromDate = opts?.from?.trim()
      ? parseDateBound(opts.from, 'start')
      : undefined;
    const toDate = opts?.to?.trim()
      ? parseDateBound(opts.to, 'end')
      : undefined;
    if (fromDate && toDate && fromDate > toDate) {
      throw new BadRequestException(
        '"from" date must be before or equal to "to" date',
      );
    }
    const createdAtFilter =
      fromDate || toDate
        ? {
            ...(fromDate ? { gte: fromDate } : {}),
            ...(toDate ? { lte: toDate } : {}),
          }
        : undefined;

    let mappedRows: Record<string, string>[] = [];

    if (dataset.kind === 'rides') {
      const rows = await this.reporting.ride.findMany({
        where: createdAtFilter ? { createdAt: createdAtFilter } : undefined,
        take: 500,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          status: true,
          serviceType: true,
          fromLabel: true,
          toLabel: true,
          pickupAt: true,
          currency: true,
          adults: true,
          isRoundTrip: true,
          promoCode: true,
          createdAt: true,
        },
      });
      mappedRows = rows.map((r) => ({
        id: r.id,
        publicCode: ridePublicCode(r.id),
        status: r.status,
        serviceType: r.serviceType,
        from: r.fromLabel,
        to: r.toLabel ?? '',
        pickupAt: r.pickupAt.toISOString(),
        currency: r.currency,
        adults: String(r.adults),
        isRoundTrip: String(r.isRoundTrip),
        promoCode: r.promoCode ?? '',
        createdAt: r.createdAt.toISOString(),
      }));
    } else if (dataset.kind === 'finance') {
      const pays = await this.reporting.payment.findMany({
        where: createdAtFilter ? { createdAt: createdAtFilter } : undefined,
        take: 500,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          rideId: true,
          amount: true,
          currency: true,
          status: true,
          provider: true,
          paymentMode: true,
          paymentMethod: true,
          providerRef: true,
          createdAt: true,
        },
      });
      mappedRows = pays.map((p) => ({
        id: p.id,
        rideId: p.rideId,
        rideCode: ridePublicCode(p.rideId),
        amount: String(p.amount),
        currency: p.currency,
        status: p.status,
        provider: p.provider,
        paymentMode: p.paymentMode,
        paymentMethod: p.paymentMethod ?? '',
        providerRef: p.providerRef ?? '',
        createdAt: p.createdAt.toISOString(),
      }));
    } else if (dataset.kind === 'drivers') {
      const drivers = await this.reporting.driverProfile.findMany({
        where: createdAtFilter ? { createdAt: createdAtFilter } : undefined,
        take: 500,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          userId: true,
          fullName: true,
          approvalStatus: true,
          isActivated: true,
          drivingEnabled: true,
          city: true,
          province: true,
          stripeAccountStatus: true,
          createdAt: true,
          user: {
            select: {
              email: true,
              phoneE164: true,
              isSuspended: true,
            },
          },
        },
      });
      mappedRows = drivers.map((d) => ({
        id: d.id,
        userId: d.userId,
        fullName: d.fullName,
        email: d.user?.email ?? '',
        phone: d.user?.phoneE164 ?? '',
        approvalStatus: d.approvalStatus,
        isActivated: String(d.isActivated),
        drivingEnabled: String(d.drivingEnabled),
        suspended: String(d.user?.isSuspended ?? false),
        city: d.city,
        province: d.province,
        stripeAccountStatus: d.stripeAccountStatus ?? '',
        createdAt: d.createdAt.toISOString(),
      }));
    } else {
      const rows = await this.reporting.user.findMany({
        where: createdAtFilter ? { createdAt: createdAtFilter } : undefined,
        take: 500,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          email: true,
          phoneE164: true,
          phoneVerifiedAt: true,
          role: true,
          isSuspended: true,
          createdAt: true,
          passengerProfile: { select: { fullName: true } },
          driverProfile: { select: { fullName: true } },
        },
      });
      mappedRows = rows.map((u) => ({
        id: u.id,
        name:
          u.driverProfile?.fullName || u.passengerProfile?.fullName || '',
        email: u.email ?? '',
        phone: u.phoneE164 ?? '',
        phoneVerified: String(Boolean(u.phoneVerifiedAt)),
        role: u.role,
        suspended: String(u.isSuspended),
        createdAt: u.createdAt.toISOString(),
      }));
    }

    return toCsv(
      selectedKeys,
      mappedRows.map((row) => selectedKeys.map((k) => row[k] ?? '')),
    );
  }

  listZones() {
    return this.prisma.operatingZone.findMany({
      take: 500,
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        name: true,
        zoneType: true,
        geoJson: true,
        radiusKm: true,
        createdAt: true,
        updatedAt: true,
        driverId: true,
        driver: {
          select: {
            id: true,
            userId: true,
            fullName: true,
            baseLocation: true,
            approvalStatus: true,
          },
        },
      },
    });
  }

  async createZone(
    actorId: string,
    dto: {
      driverId: string;
      name: string;
      zoneType: 'circle' | 'polygon';
      geoJson: Record<string, unknown>;
      radiusKm?: number;
    },
    ip?: string,
  ) {
    const driver = await this.prisma.driverProfile.findUnique({
      where: { id: dto.driverId },
      select: { id: true },
    });
    if (!driver) throw new NotFoundException('Driver not found');
    this.validateZoneGeo(dto);

    const zone = await this.prisma.operatingZone.create({
      data: {
        driverId: driver.id,
        name: dto.name,
        zoneType: dto.zoneType,
        geoJson: dto.geoJson as Prisma.InputJsonValue,
        radiusKm: dto.radiusKm ?? null,
      },
      select: {
        id: true,
        name: true,
        zoneType: true,
        geoJson: true,
        radiusKm: true,
        createdAt: true,
        updatedAt: true,
        driverId: true,
        driver: {
          select: {
            id: true,
            userId: true,
            fullName: true,
            baseLocation: true,
            approvalStatus: true,
          },
        },
      },
    });
    await this.syncZoneGeom(zone.id, dto);
    await this.audit(
      actorId,
      'OPERATING_ZONE_CREATED',
      'OperatingZone',
      zone.id,
      {
        ip,
        meta: { source: 'ADMIN', driverId: driver.id },
        after: {
          name: zone.name,
          zoneType: zone.zoneType,
          radiusKm: zone.radiusKm,
        },
      },
    );
    return zone;
  }

  async updateZone(
    actorId: string,
    zoneId: string,
    dto: {
      name: string;
      zoneType: 'circle' | 'polygon';
      geoJson: Record<string, unknown>;
      radiusKm?: number;
    },
    ip?: string,
  ) {
    const existing = await this.prisma.operatingZone.findUnique({
      where: { id: zoneId },
      select: {
        id: true,
        name: true,
        zoneType: true,
        geoJson: true,
        radiusKm: true,
        driverId: true,
      },
    });
    if (!existing) throw new NotFoundException('Zone not found');
    this.validateZoneGeo(dto);

    const zone = await this.prisma.operatingZone.update({
      where: { id: zoneId },
      data: {
        name: dto.name,
        zoneType: dto.zoneType,
        geoJson: dto.geoJson as Prisma.InputJsonValue,
        radiusKm: dto.radiusKm ?? null,
      },
      select: {
        id: true,
        name: true,
        zoneType: true,
        geoJson: true,
        radiusKm: true,
        createdAt: true,
        updatedAt: true,
        driverId: true,
        driver: {
          select: {
            id: true,
            userId: true,
            fullName: true,
            baseLocation: true,
            approvalStatus: true,
          },
        },
      },
    });
    await this.syncZoneGeom(zone.id, dto);
    await this.audit(
      actorId,
      'OPERATING_ZONE_UPDATED',
      'OperatingZone',
      zone.id,
      {
        ip,
        meta: { source: 'ADMIN', driverId: existing.driverId },
        before: {
          name: existing.name,
          zoneType: existing.zoneType,
          radiusKm: existing.radiusKm,
        },
        after: {
          name: zone.name,
          zoneType: zone.zoneType,
          radiusKm: zone.radiusKm,
        },
      },
    );
    return zone;
  }

  async deleteZone(actorId: string, zoneId: string, ip?: string) {
    const existing = await this.prisma.operatingZone.findUnique({
      where: { id: zoneId },
      select: { id: true, name: true, driverId: true },
    });
    if (!existing) throw new NotFoundException('Zone not found');
    await this.prisma.operatingZone.delete({ where: { id: zoneId } });
    await this.audit(
      actorId,
      'OPERATING_ZONE_DELETED',
      'OperatingZone',
      zoneId,
      {
        ip,
        meta: { source: 'ADMIN', driverId: existing.driverId },
        before: { name: existing.name },
      },
    );
    return { ok: true };
  }

  private validateZoneGeo(dto: {
    zoneType: 'circle' | 'polygon';
    geoJson: Record<string, unknown>;
    radiusKm?: number;
  }) {
    if (!dto.geoJson || typeof dto.geoJson !== 'object') {
      throw new BadRequestException('geoJson is required');
    }
    if (dto.zoneType === 'circle') {
      const g = dto.geoJson as {
        center?: number[];
        radiusKm?: number;
      };
      const center = g.center;
      const radius = dto.radiusKm ?? g.radiusKm;
      if (!center || center.length !== 2 || !radius || radius <= 0) {
        throw new BadRequestException(
          'circle zones require center:[lng,lat] and radiusKm',
        );
      }
    } else if (dto.zoneType === 'polygon') {
      const g = dto.geoJson as { type?: string; coordinates?: unknown };
      const geom =
        g.type === 'Feature'
          ? (dto.geoJson as { geometry?: { type?: string } }).geometry
          : g;
      if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) {
        throw new BadRequestException(
          'polygon zones require GeoJSON Polygon/MultiPolygon',
        );
      }
    } else {
      throw new BadRequestException('zoneType must be circle or polygon');
    }
  }

  private async syncZoneGeom(
    zoneId: string,
    dto: {
      zoneType: 'circle' | 'polygon';
      geoJson: Record<string, unknown>;
      radiusKm?: number;
    },
  ) {
    try {
      if (dto.zoneType === 'circle') {
        const g = dto.geoJson as { center: number[]; radiusKm?: number };
        const [lng, lat] = g.center;
        const radiusKm = dto.radiusKm ?? g.radiusKm!;
        const meters = radiusKm * 1000;
        await this.prisma.$executeRawUnsafe(
          `UPDATE "OperatingZone"
           SET geom = ST_Transform(
             ST_Buffer(
               ST_Transform(ST_SetSRID(ST_MakePoint($1, $2), 4326), 3857),
               $3
             ),
             4326
           )
           WHERE id = $4`,
          lng,
          lat,
          meters,
          zoneId,
        );
      } else {
        const raw =
          (dto.geoJson as { type?: string }).type === 'Feature'
            ? JSON.stringify((dto.geoJson as { geometry: unknown }).geometry)
            : JSON.stringify(dto.geoJson);
        await this.prisma.$executeRawUnsafe(
          `UPDATE "OperatingZone"
           SET geom = ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)
           WHERE id = $2`,
          raw,
          zoneId,
        );
      }
    } catch (err) {
      // Column may not exist until SQL migration applied; non-fatal for JSON path.

      console.warn(
        '[AdminOpsService] PostGIS geom sync skipped/failed:',
        err instanceof Error ? err.message : err,
      );
    }
  }
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function toCsv(headers: string[], rows: string[][]) {
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
  return [
    headers.map(esc).join(','),
    ...rows.map((r) => r.map(esc).join(',')),
  ].join('\n');
}
