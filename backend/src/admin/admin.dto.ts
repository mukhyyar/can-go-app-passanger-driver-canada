import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  MinLength,
} from 'class-validator';
import { MAX_COMMISSION_PCT } from '../marketplace/commission.util';
import { UserRole, DriverApprovalStatus } from '@prisma/client';
import { OFFERED_SERVICE_TYPES } from '../marketplace/offered-services';

export class ReviewPayoutDetailsDto {
  /** APPROVE → VERIFIED (withdraw allowed); REJECT → REJECTED */
  @IsString()
  @IsIn(['APPROVE', 'REJECT'])
  decision!: 'APPROVE' | 'REJECT';

  @IsOptional()
  @IsString()
  @MinLength(2)
  note?: string;
}

export class WalletReleaseDto {
  @IsString()
  @MinLength(3)
  reason!: string;
}

export class WalletBulkReleaseDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  entryIds!: string[];

  @IsString()
  @MinLength(3)
  reason!: string;
}

export class WalletAdjustDto {
  /** Decimal string, e.g. "25.00" */
  @IsString()
  amount!: string;

  @IsString()
  @IsIn(['CREDIT', 'DEBIT'])
  direction!: 'CREDIT' | 'DEBIT';

  @IsString()
  @MinLength(3)
  reason!: string;

  @IsOptional()
  @IsIn(['CAD'])
  currency?: string;
}

export class SuspendDto {
  @IsBoolean()
  isSuspended!: boolean;

  @IsString()
  @MinLength(4)
  reason!: string;

  /** Push, text and email the person, including the reason. Defaults to true. */
  @IsOptional()
  @IsBoolean()
  notify?: boolean;
}

export class ResetPasswordDto {
  /** If omitted, a temporary password is generated and returned once. */
  @IsOptional()
  @IsString()
  @MinLength(8)
  newPassword?: string;

  @IsString()
  @MinLength(4)
  reason!: string;

  @IsOptional()
  @IsBoolean()
  revokeSessions?: boolean;
}

export class BulkSuspendDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  userIds!: string[];

  @IsBoolean()
  isSuspended!: boolean;

  @IsString()
  @MinLength(4)
  reason!: string;

  /** Push, text and email the person, including the reason. Defaults to true. */
  @IsOptional()
  @IsBoolean()
  notify?: boolean;
}

export class UserNoteDto {
  @IsString()
  @MinLength(2)
  body!: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  priority?: string;
}

export class UserTagDto {
  @IsString()
  @MinLength(2)
  label!: string;
}

export class TemporaryAccessDto {
  @IsString()
  @MinLength(8)
  reason!: string;

  @IsOptional()
  @IsIn(['PASSENGER', 'DRIVER'])
  appRole?: 'PASSENGER' | 'DRIVER';

  @IsOptional()
  @IsBoolean()
  readOnly?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  expiresInMinutes?: number;
}

export class UserArchiveDto {
  @IsString()
  @MinLength(4)
  reason!: string;

  @IsOptional()
  @IsBoolean()
  unarchive?: boolean;
}

export class RefundDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  amount?: number;

  @IsString()
  @MinLength(4)
  reason!: string;

  @IsOptional()
  @IsString()
  internalNote?: string;
}

export class FareRuleDto {
  @IsString()
  @IsIn(OFFERED_SERVICE_TYPES)
  serviceType!: string;

  @IsOptional()
  @IsString()
  @Matches(/^(\*|[a-z0-9_]+)$/)
  vehicleClass?: string;

  @IsOptional()
  @IsIn(['CAD'])
  currency?: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  baseFare!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  perKm!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  perMinute!: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  perHour?: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minFare!: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(10)
  minBidMultiplier?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(10)
  maxBidMultiplier?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(MAX_COMMISSION_PCT)
  platformCommissionPct?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(30)
  taxPct?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CaseCreateDto {
  @IsString()
  @MinLength(3)
  title!: string;

  @IsOptional()
  @IsString()
  type?: string;

  @IsOptional()
  @IsString()
  passengerProfileId?: string;

  @IsOptional()
  @IsString()
  driverProfileId?: string;

  @IsOptional()
  @IsString()
  rideId?: string;

  @IsOptional()
  @IsString()
  paymentId?: string;
}

export class PatchPromoDto {
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  percentOff?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  amountOff?: number;

  /** null removes the limit. */
  @IsOptional()
  @IsInt()
  @Min(1)
  maxUses?: number | null;

  /** null removes the end date. */
  @IsOptional()
  @IsISO8601()
  endsAt?: string | null;

  /** Empty = every service. */
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(OFFERED_SERVICE_TYPES, { each: true })
  serviceTypes?: string[];
}

export class BroadcastDto {
  @IsString()
  channel!: string;

  @IsString()
  segment!: string;

  @IsString()
  @MinLength(1)
  title!: string;

  @IsString()
  @MinLength(1)
  body!: string;

  @IsOptional()
  @IsString()
  city?: string;

  @IsOptional()
  @IsString()
  templateKey?: string;

  @IsOptional()
  @IsString()
  userId?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  userIds?: string[];

  @IsOptional()
  @IsString()
  imageUrl?: string;

  @IsOptional()
  @IsString()
  deepLink?: string;

  @IsOptional()
  @IsBoolean()
  guestBanner?: boolean;
}

export class AdminUpdateZoneDto {
  @IsString()
  @MinLength(1)
  name!: string;

  @IsString()
  @IsIn(['circle', 'polygon'])
  zoneType!: 'circle' | 'polygon';

  /** GeoJSON geometry/Feature, or circle { center:[lng,lat], radiusKm } */
  @IsObject()
  geoJson!: Record<string, unknown>;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  radiusKm?: number;
}

export class AdminCreateZoneDto extends AdminUpdateZoneDto {
  @IsString()
  @MinLength(1)
  driverId!: string;
}

export class UpdateCancellationPolicyTierDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  minHoursBeforePickup?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  maxHoursBeforePickup?: number | null;

  @IsOptional()
  @IsIn(['PERCENTAGE', 'FLAT_AMOUNT'])
  passengerRefundType?: 'PERCENTAGE' | 'FLAT_AMOUNT';

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  passengerRefundValue?: number;

  @IsOptional()
  @IsIn(['PERCENTAGE', 'FLAT_AMOUNT'])
  providerCompType?: 'PERCENTAGE' | 'FLAT_AMOUNT';

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  providerCompValue?: number;

  @IsOptional()
  @IsIn(['REFUND_TO_PASSENGER', 'RETAIN_BY_PLATFORM'])
  feeTreatment?: 'REFUND_TO_PASSENGER' | 'RETAIN_BY_PLATFORM';

  @IsOptional()
  @IsString()
  passengerDisplayLabel?: string;

  @IsOptional()
  @IsString()
  passengerDisplayTerms?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class SimulateCancellationDto {
  @Type(() => Number)
  @IsNumber()
  rideFare!: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  marketplaceFee?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  taxes?: number;

  @IsOptional()
  @IsIn(['*', ...OFFERED_SERVICE_TYPES])
  serviceType?: string;
}

export class WaitingTimeDto {
  @IsInt()
  @Min(1)
  @Max(240)
  flightMin!: number;

  @IsInt()
  @Min(1)
  @Max(240)
  airportMin!: number;

  @IsInt()
  @Min(1)
  @Max(240)
  stationMin!: number;

  @IsInt()
  @Min(1)
  @Max(240)
  urgentMin!: number;

  @IsInt()
  @Min(1)
  @Max(240)
  otherMin!: number;
}

export class OverrideCancellationJustificationDto {
  @IsBoolean()
  isJustified!: boolean;

  @IsString()
  @MinLength(3)
  notes!: string;
}

export class IssueDriverWarningDto {
  @IsString()
  @MinLength(3)
  reason!: string;

  @IsOptional()
  @IsString()
  details?: string;

  @IsOptional()
  @IsString()
  category?: string;
}

export class UpdateProviderReasonDto {
  @IsOptional()
  @IsString()
  label?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsBoolean()
  isJustified?: boolean;

  @IsOptional()
  @IsBoolean()
  requiresDetails?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  sortOrder?: number;
}

export class TerminateDriverDto {
  @IsString()
  @MinLength(3)
  reason!: string;
}

export class AdminCreateUserDto {
  @IsEnum(UserRole)
  role!: UserRole;

  @IsString()
  @MinLength(1)
  fullName!: string;

  @IsString()
  @Matches(/^\+[1-9]\d{7,14}$/, {
    message: 'phoneE164 must be E.164 (e.g. +14165551234)',
  })
  phoneE164!: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  @MinLength(8)
  password?: string;

  @IsOptional()
  @IsBoolean()
  phoneVerified?: boolean;

  /** Pays with Stripe test keys. Super Admin only; cannot be changed later. */
  @IsOptional()
  @IsBoolean()
  isTestAccount?: boolean;

  // Passenger fields
  @IsOptional()
  @IsBoolean()
  isVip?: boolean;

  // Driver fields
  @IsOptional()
  @IsEnum(DriverApprovalStatus)
  approvalStatus?: DriverApprovalStatus;

  @IsOptional()
  @IsBoolean()
  isActivated?: boolean;

  @IsOptional()
  @IsString()
  baseLocation?: string;

  // Optional driver vehicle
  @IsOptional()
  @IsString()
  vehicleMake?: string;

  @IsOptional()
  @IsString()
  vehicleModel?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  vehicleYear?: number;

  @IsOptional()
  @IsString()
  vehicleColor?: string;

  @IsOptional()
  @IsString()
  vehiclePlate?: string;

  @IsOptional()
  @IsString()
  vehicleClass?: string;
}
