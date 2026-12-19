import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EmailEventsService } from '../email/email-events.service';
import {
  DocumentReviewStatus,
  DriverApprovalStatus,
  Prisma,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { KycOpsService } from './kyc-ops.service';
import { KycDocumentsService } from './kyc-documents.service';
import {
  DRIVER_DOC_TYPES,
  MAX_VEHICLE_PHOTOS,
  REQUIRED_DOC_TYPES,
  type DriverDocType,
} from './documents.constants';
import { getDefaultSeatingCapacity } from './seating-capacity.util';
import type {
  CreateVehicleDto,
  RejectKycDto,
  ReviewDocumentDto,
  UpdateDriverProfileDto,
  UpdatePaymentDetailsDto,
  UpdateVehicleDto,
  UpsertZoneDto,
} from './dto/drivers.dto';
import { DocumentLifecycleStatus } from '@prisma/client';
import { sanitizeContentDispositionFilename } from './vehicle-photos.util';
import { normalizeAccountMask } from './payment-mask.util';
import { StripeConnectService } from '../providers/stripe/stripe-connect.service';

type PayoutSettings = {
  billingPeriod?: string;
  outpaymentCurrency?: string;
  bankCountry?: string;
  payoutMethod?: string;
  accountHolderName?: string;
  accountMask?: string;
  status?: string;
  reviewedAt?: string | null;
  reviewedByAdminId?: string | null;
  reviewNote?: string | null;
};

export { getDefaultSeatingCapacity } from './seating-capacity.util';

@Injectable()
export class DriversService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly kycOps: KycOpsService,
    private readonly kycDocs: KycDocumentsService,
    @Optional() private readonly stripeConnect?: StripeConnectService,
    @Optional() private readonly emailEvents?: EmailEventsService,
  ) {}

  private async requireDriverProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { driverProfile: true },
    });
    if (!user || !user.driverProfile) {
      throw new ForbiddenException('Driver profile required');
    }
    if (user.isSuspended) {
      throw new ForbiddenException('Account suspended');
    }
    return user.driverProfile;
  }

  async listMyDocuments(userId: string) {
    const driver = await this.requireDriverProfile(userId);
    const docs = await this.prisma.driverDocument.findMany({
      where: {
        driverId: driver.id,
        lifecycleStatus: {
          in: [
            DocumentLifecycleStatus.CURRENT,
            DocumentLifecycleStatus.SUPERSEDED,
          ],
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    const current = docs.filter(
      (d) => d.lifecycleStatus === DocumentLifecycleStatus.CURRENT,
    );
    const expiredDocs = current.filter(
      (d) => d.expiresAt && d.expiresAt.getTime() < Date.now(),
    );
    return {
      driverId: driver.id,
      approvalStatus: driver.approvalStatus,
      isActivated: driver.isActivated,
      hasExpiredDocuments: expiredDocs.length > 0,
      expiredDocumentTypes: expiredDocs.map((d) => d.docType),
      requiredDocTypes: REQUIRED_DOC_TYPES,
      maxVehiclePhotos: MAX_VEHICLE_PHOTOS,
      documents: current.map((d) => this.kycDocs.serializeDoc(d)),
      checklist: await this.buildChecklist(driver.id),
    };
  }

  async getDocumentSignedUrl(userId: string, documentId: string) {
    const driver = await this.requireDriverProfile(userId);
    const doc = await this.prisma.driverDocument.findFirst({
      where: { id: documentId, driverId: driver.id },
    });
    if (!doc) throw new NotFoundException('Document not found');
    const url = await this.storage.getSignedGetUrl(doc.storageKey);
    return { ...this.kycDocs.serializeDoc(doc), url, expiresInSeconds: 900 };
  }

  /** Authenticated binary stream — used by mobile thumbnails/preview. */
  async getDocumentContent(userId: string, documentId: string) {
    const driver = await this.requireDriverProfile(userId);
    const doc = await this.prisma.driverDocument.findFirst({
      where: { id: documentId, driverId: driver.id },
    });
    if (!doc) throw new NotFoundException('Document not found');
    if (!doc.storageKey?.trim()) {
      throw new NotFoundException('Document storage key missing');
    }
    let object: { body: Buffer; contentType: string };
    try {
      object = await this.storage.getObjectBytes(doc.storageKey);
    } catch {
      throw new NotFoundException('Document object no longer available');
    }
    return {
      body: object.body,
      contentType: doc.mimeType || object.contentType,
      filename: sanitizeContentDispositionFilename(
        doc.originalFilename ?? `${doc.docType}`,
      ),
    };
  }

  async uploadDocument(
    userId: string,
    file: Express.Multer.File | undefined,
    meta: {
      docType: string;
      vehicleId?: string;
      expiresAt?: string;
      customLabel?: string;
    },
    ip?: string,
  ) {
    const driver = await this.requireDriverProfile(userId);
    if (!file?.buffer?.length) {
      throw new BadRequestException('File is required');
    }
    if (!DRIVER_DOC_TYPES.includes(meta.docType as DriverDocType)) {
      throw new BadRequestException(`Invalid docType: ${meta.docType}`);
    }
    const docType = meta.docType as DriverDocType;

    let vehicleId = meta.vehicleId;
    if (docType === 'vehicle_photo') {
      if (!vehicleId?.trim()) {
        throw new BadRequestException(
          'vehicleId is required for vehicle_photo uploads',
        );
      }
      const vehicle = await this.prisma.vehicle.findFirst({
        where: { id: vehicleId, driverId: driver.id },
      });
      if (!vehicle) throw new BadRequestException('Invalid vehicleId');
    } else if (vehicleId) {
      const vehicle = await this.prisma.vehicle.findFirst({
        where: { id: vehicleId, driverId: driver.id },
      });
      if (!vehicle) throw new BadRequestException('Invalid vehicleId');
    } else if (
      docType === 'vehicle_registration' ||
      docType === 'insurance' ||
      docType === 'inspection_certificate'
    ) {
      const defaultVehicle = await this.prisma.vehicle?.findFirst?.({
        where: { driverId: driver.id },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
      });
      if (defaultVehicle) {
        vehicleId = defaultVehicle.id;
      }
    }

    const current =
      docType === 'vehicle_photo'
        ? null
        : await this.prisma.driverDocument.findFirst({
            where: {
              driverId: driver.id,
              docType,
              lifecycleStatus: DocumentLifecycleStatus.CURRENT,
            },
            orderBy: { versionNumber: 'desc' },
          });

    const stored = await this.kycDocs.validateAndStore({
      driverId: driver.id,
      docType,
      file,
    });

    const { created } = await this.kycDocs.createVersion({
      driverId: driver.id,
      docType,
      stored,
      vehicleId,
      uploadSource: 'DRIVER_APP',
      customLabel: meta.customLabel?.trim() || current?.customLabel || null,
      expiresAt: meta.expiresAt
        ? new Date(meta.expiresAt)
        : (current?.expiresAt ?? null),
      uploadedById: userId,
      uploadedByType: 'DRIVER',
      replaceDocumentId: current?.id,
      allowReplaceApproved: true,
    });

    if (driver.approvalStatus === DriverApprovalStatus.REJECTED) {
      await this.prisma.driverProfile.update({
        where: { id: driver.id },
        data: { approvalStatus: DriverApprovalStatus.PENDING_KYC },
      });
    }

    await this.audit(
      userId,
      'driver.document.upload',
      'DriverDocument',
      created.id,
      ip,
      {
        versionNumber: created.versionNumber,
        previousVersionId: current?.id ?? null,
        checksumSha256: stored.checksumSha256,
      },
    );
    await this.kycOps.afterDriverUpload(driver.id);
    return this.kycDocs.serializeDoc(created);
  }

  async reuploadRejected(
    userId: string,
    documentId: string,
    file: Express.Multer.File | undefined,
    ip?: string,
  ) {
    const driver = await this.requireDriverProfile(userId);
    const prev = await this.prisma.driverDocument.findFirst({
      where: { id: documentId, driverId: driver.id },
    });
    if (!prev) throw new NotFoundException('Document not found');
    return this.uploadDocument(
      userId,
      file,
      {
        docType: prev.docType,
        vehicleId: prev.vehicleId ?? undefined,
        expiresAt: prev.expiresAt?.toISOString(),
        customLabel: prev.customLabel ?? undefined,
      },
      ip,
    );
  }

  async deleteMyDocument(userId: string, documentId: string, ip?: string) {
    const driver = await this.requireDriverProfile(userId);
    const doc = await this.prisma.driverDocument.findFirst({
      where: { id: documentId, driverId: driver.id },
    });
    if (!doc) throw new NotFoundException('Document not found');
    if (doc.lifecycleStatus !== DocumentLifecycleStatus.CURRENT) {
      throw new BadRequestException(
        'Only the current document version can be deleted',
      );
    }
    if (doc.status === DocumentReviewStatus.APPROVED) {
      throw new ForbiddenException(
        'This document is approved and locked. Contact support to replace it.',
      );
    }

    const updated = await this.prisma.driverDocument.update({
      where: { id: documentId },
      data: {
        lifecycleStatus: DocumentLifecycleStatus.SOFT_DELETED,
        softDeletedAt: new Date(),
        softDeletedById: userId,
      },
    });

    await this.audit(
      userId,
      'driver.document.delete',
      'DriverDocument',
      documentId,
      ip,
      {
        docType: doc.docType,
        previousStatus: doc.status,
      },
    );
    await this.kycOps.afterDriverUpload(driver.id);
    return this.kycDocs.serializeDoc(updated);
  }

  async getMyProfile(userId: string) {
    const driver = await this.requireDriverProfile(userId);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, phoneE164: true },
    });
    const [zoneCount, vehicleCount, checklist] = await Promise.all([
      this.prisma.operatingZone.count({ where: { driverId: driver.id } }),
      this.prisma.vehicle.count({ where: { driverId: driver.id } }),
      this.buildChecklist(driver.id),
    ]);
    return {
      ...this.serializeProfile(driver, user),
      summaries: {
        zoneCount,
        vehicleCount,
        checklist,
      },
      accountStatus: await this.computeAccountStatus(
        driver.id,
        driver,
        checklist,
        { zoneCount, vehicleCount },
      ),
    };
  }

  async getAvailability(userId: string) {
    const driver = await this.requireDriverProfile(userId);
    const enabled =
      (driver as { drivingEnabled?: boolean }).drivingEnabled ?? false;
    return {
      enabled,
      isActivated: driver.isActivated,
      approvalStatus: driver.approvalStatus,
    };
  }

  async setAvailability(userId: string, enabled: boolean) {
    const driver = await this.requireDriverProfile(userId);
    if (enabled) {
      if (!driver.isActivated) {
        throw new ForbiddenException(
          'Activate your account before turning on driving mode',
        );
      }
      if (driver.approvalStatus !== DriverApprovalStatus.APPROVED) {
        throw new ForbiddenException(
          'KYC must be approved before turning on driving mode',
        );
      }
      const pendingDoc = await this.prisma.driverDocument.findFirst({
        where: {
          driverId: driver.id,
          lifecycleStatus: DocumentLifecycleStatus.CURRENT,
          status: DocumentReviewStatus.PENDING,
        },
      });
      if (pendingDoc) {
        throw new ForbiddenException(
          `Cannot turn on driving mode: your ${pendingDoc.docType} is currently under review.`,
        );
      }
      const actionRequiredDoc = await this.prisma.driverDocument.findFirst({
        where: {
          driverId: driver.id,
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
          `Cannot turn on driving mode: document re-upload is required for ${actionRequiredDoc.docType}.`,
        );
      }
      const expiredDoc = await this.prisma.driverDocument.findFirst({
        where: {
          driverId: driver.id,
          lifecycleStatus: DocumentLifecycleStatus.CURRENT,
          expiresAt: { lt: new Date() },
        },
      });
      if (expiredDoc) {
        throw new ForbiddenException(
          `Cannot turn on driving mode: your ${expiredDoc.docType} has expired. Please upload an updated document.`,
        );
      }
      await this.kycDocs?.syncDriverVehiclesApproval?.(driver.id);
      const approvedVehicle = await this.prisma.vehicle.findFirst({
        where: {
          driverId: driver.id,
          isActive: true,
          approvalStatus: 'APPROVED',
          inspectionStatus: 'APPROVED',
        },
      });
      if (!approvedVehicle) {
        throw new ForbiddenException(
          'Cannot turn on driving mode: you do not have an approved and inspected vehicle.',
        );
      }
      if (this.stripeConnect?.isConfigured?.() || driver.stripeAccountId) {
        if (
          !driver.stripeAccountId ||
          driver.stripeAccountStatus === 'UNLINKED'
        ) {
          throw new ForbiddenException(
            'Complete your Stripe Connect payout onboarding before turning on driving mode.',
          );
        }
        if (
          driver.stripeAccountStatus === 'REQUIREMENTS_DUE' ||
          driver.stripeAccountStatus === 'RESTRICTED'
        ) {
          throw new ForbiddenException(
            'Cannot turn on driving mode: additional verification is required on your Stripe Connect account.',
          );
        }
        if (
          !driver.stripePayoutsEnabled ||
          driver.stripeAccountStatus !== 'ACTIVE'
        ) {
          throw new ForbiddenException(
            'Cannot turn on driving mode: your Stripe Connect payout account verification is still pending.',
          );
        }
      }
    }
    const updated = await this.prisma.driverProfile.update({
      where: { id: driver.id },
      // Field added in migration 20260913060000_driver_driving_enabled
      data: { drivingEnabled: enabled },
    });
    return {
      enabled:
        (updated as { drivingEnabled?: boolean }).drivingEnabled ?? enabled,
      isActivated: updated.isActivated,
      approvalStatus: updated.approvalStatus,
    };
  }

  async updateMyProfile(
    userId: string,
    dto: UpdateDriverProfileDto,
    ip?: string,
  ) {
    const driver = await this.requireDriverProfile(userId);
    const data: Prisma.DriverProfileUpdateInput = {};
    const changed: string[] = [];

    const setStr = (
      key: keyof Prisma.DriverProfileUpdateInput,
      value: string | undefined,
      field: string,
    ) => {
      if (value === undefined) return;
      (data as Record<string, unknown>)[key as string] = value.trim();
      changed.push(field);
    };

    setStr('fullName', dto.fullName, 'fullName');
    setStr('legalName', dto.legalName, 'legalName');
    setStr('registrationNumber', dto.registrationNumber, 'registrationNumber');
    setStr('taxpayerId', dto.taxpayerId, 'taxpayerId');
    setStr('addressLine1', dto.addressLine1, 'addressLine1');
    setStr('addressLine2', dto.addressLine2, 'addressLine2');
    setStr('city', dto.city, 'city');
    setStr('province', dto.province, 'province');
    setStr('postalCode', dto.postalCode, 'postalCode');
    setStr('country', dto.country, 'country');
    setStr('baseLocation', dto.baseLocation, 'baseLocation');

    if (dto.isIndividual !== undefined) {
      data.isIndividual = dto.isIndividual;
      changed.push('isIndividual');
    }
    if (dto.baseLatitude !== undefined) {
      data.baseLatitude = dto.baseLatitude;
      changed.push('baseLatitude');
    }
    if (dto.baseLongitude !== undefined) {
      data.baseLongitude = dto.baseLongitude;
      changed.push('baseLongitude');
    }
    if (dto.languages !== undefined) {
      if (dto.languages.length > 6) {
        throw new BadRequestException('Maximum 6 languages allowed');
      }
      const normalized = dto.languages.map((l) => l.trim().toUpperCase());
      data.languagesJson = normalized;
      changed.push('languages');
    }
    if (dto.referralCode !== undefined) {
      const code = dto.referralCode.trim();
      if (driver.referredByCode && driver.referredByCode !== code) {
        throw new BadRequestException(
          'Referral code cannot be changed after it is set',
        );
      }
      if (!driver.referredByCode && code) {
        data.referredByCode = code;
        changed.push('referredByCode');
      }
    }

    if (changed.length === 0) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, phoneE164: true },
      });
      return this.serializeProfile(driver, user);
    }

    const before = {
      fullName: driver.fullName,
      legalName: driver.legalName,
      isIndividual: driver.isIndividual,
      baseLocation: driver.baseLocation,
    };

    const updated = await this.prisma.driverProfile.update({
      where: { id: driver.id },
      data,
    });

    await this.audit(
      userId,
      'DRIVER_PROFILE_UPDATED',
      'DriverProfile',
      driver.id,
      ip,
      { changed, before, source: 'DRIVER_APP' },
    );

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, phoneE164: true },
    });
    return this.serializeProfile(updated, user);
  }

  async getAccountStatus(userId: string) {
    const driver = await this.requireDriverProfile(userId);
    const [checklist, zoneCount, vehicleCount] = await Promise.all([
      this.buildChecklist(driver.id),
      this.prisma.operatingZone.count({ where: { driverId: driver.id } }),
      this.prisma.vehicle.count({ where: { driverId: driver.id } }),
    ]);
    return this.computeAccountStatus(driver.id, driver, checklist, {
      zoneCount,
      vehicleCount,
    });
  }

  async getPaymentDetails(userId: string) {
    const driver = await this.requireDriverProfile(userId);
    const payout = this.parsePayout(driver.payoutSettingsJson);
    const commissionPct = await this.resolveCommissionPct();
    const stripeActive =
      Boolean(driver.stripeAccountId) &&
      Boolean(driver.stripePayoutsEnabled) &&
      driver.stripeAccountStatus === 'ACTIVE';
    const effectiveStatus =
      payout.status ??
      (stripeActive
        ? 'VERIFIED'
        : payout.outpaymentCurrency
          ? 'CONFIGURED'
          : 'NOT_CONFIGURED');
    return {
      paymentPeriod: '30 working days',
      billingPeriod: payout.billingPeriod ?? '3 days',
      outpaymentCurrency: payout.outpaymentCurrency ?? 'CAD',
      bankCountry: payout.bankCountry ?? 'Canada',
      payoutMethod: payout.payoutMethod ?? 'bank_transfer',
      accountHolderName: payout.accountHolderName ?? '',
      accountMask: payout.accountMask ?? '',
      status: effectiveStatus,
      commissionPct,
      reviewedAt: payout.reviewedAt ?? null,
      reviewNote: payout.reviewNote ?? null,
      stripeAccountId: driver.stripeAccountId ?? null,
      stripeAccountStatus: driver.stripeAccountStatus ?? 'UNLINKED',
      stripeChargesEnabled: driver.stripeChargesEnabled ?? false,
      stripePayoutsEnabled: driver.stripePayoutsEnabled ?? false,
    };
  }

  async createStripeOnboardingLink(
    userId: string,
    opts?: { returnUrl?: string; refreshUrl?: string },
  ) {
    if (!this.stripeConnect) {
      throw new BadRequestException('Stripe Connect service is not available');
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { driverProfile: true },
    });
    if (!user || !user.driverProfile) {
      throw new NotFoundException('Driver profile not found');
    }

    let accountId = user.driverProfile.stripeAccountId;
    if (!accountId) {
      if (!this.stripeConnect.isConfigured()) {
        accountId = `acct_mock_${user.driverProfile.id}`;
        await this.prisma.driverProfile.update({
          where: { id: user.driverProfile.id },
          data: {
            stripeAccountId: accountId,
            stripeAccountStatus: 'PENDING',
          },
        });
        return {
          url:
            opts?.returnUrl ||
            `https://www.can-rides.ca/stripe/return?accountId=${encodeURIComponent(accountId)}`,
          accountId,
          status: 'PENDING',
        };
      }
      accountId = await this.stripeConnect.createDriverExpressAccount(
        user.driverProfile.id,
        user.email || `${user.id}@can-rides.ca`,
        { isIndividual: user.driverProfile.isIndividual },
      );
      await this.prisma.driverProfile.update({
        where: { id: user.driverProfile.id },
        data: {
          stripeAccountId: accountId,
          stripeAccountStatus: 'PENDING',
        },
      });
    }

    if (!this.stripeConnect.isConfigured()) {
      return {
        url:
          opts?.returnUrl ||
          `https://www.can-rides.ca/stripe/return?accountId=${encodeURIComponent(accountId)}`,
        accountId,
        status: user.driverProfile.stripeAccountStatus || 'PENDING',
      };
    }

    const url = await this.stripeConnect.createAccountOnboardingLink(
      accountId,
      opts?.returnUrl,
      opts?.refreshUrl,
    );

    return {
      url,
      accountId,
      status: user.driverProfile.stripeAccountStatus || 'PENDING',
    };
  }

  async getStripeStatus(userId: string) {
    const driver = await this.requireDriverProfile(userId);
    if (!driver.stripeAccountId) {
      return {
        configured: false,
        accountId: null,
        status: 'UNLINKED',
        chargesEnabled: false,
        payoutsEnabled: false,
        requirements: {
          currentlyDue: [],
          eventuallyDue: [],
          pastDue: [],
          disabledReason: null,
        },
      };
    }

    if (!this.stripeConnect || !this.stripeConnect.isConfigured()) {
      return {
        configured: true,
        accountId: driver.stripeAccountId,
        status: driver.stripeAccountStatus || 'PENDING',
        chargesEnabled: driver.stripeChargesEnabled,
        payoutsEnabled: driver.stripePayoutsEnabled,
        requirements: {
          currentlyDue: [],
          eventuallyDue: [],
          pastDue: [],
          disabledReason: null,
        },
      };
    }

    try {
      const status = await this.stripeConnect.getAccountStatus(
        driver.stripeAccountId,
      );
      const isComplete = status.chargesEnabled && status.payoutsEnabled;
      const hasDisabledReason = Boolean(status.requirements.disabledReason);
      const hasDue =
        status.requirements.currentlyDue.length > 0 ||
        status.requirements.pastDue.length > 0;
      const accountStatus = isComplete
        ? 'ACTIVE'
        : hasDisabledReason
          ? 'RESTRICTED'
          : hasDue
            ? 'REQUIREMENTS_DUE'
            : 'PENDING';

      await this.prisma.driverProfile.update({
        where: { id: driver.id },
        data: {
          stripeAccountStatus: accountStatus,
          stripeChargesEnabled: status.chargesEnabled,
          stripePayoutsEnabled: status.payoutsEnabled,
        },
      });

      return {
        configured: true,
        accountId: driver.stripeAccountId,
        status: accountStatus,
        chargesEnabled: status.chargesEnabled,
        payoutsEnabled: status.payoutsEnabled,
        requirements: status.requirements,
      };
    } catch (err) {
      return {
        configured: true,
        accountId: driver.stripeAccountId,
        status: driver.stripeAccountStatus || 'ERROR',
        chargesEnabled: driver.stripeChargesEnabled,
        payoutsEnabled: driver.stripePayoutsEnabled,
        requirements: {
          currentlyDue: [],
          eventuallyDue: [],
          pastDue: [],
          disabledReason: null,
        },
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async handleStripeConnectReturn(accountId?: string) {
    if (!accountId?.trim()) {
      return {
        ok: true,
        accountId: null,
        status: 'PENDING',
        chargesEnabled: false,
        payoutsEnabled: false,
      };
    }
    const cleanId = accountId.trim();
    const driver = await this.prisma.driverProfile.findFirst({
      where: { stripeAccountId: cleanId },
    });
    if (!driver) {
      return {
        ok: false,
        accountId: cleanId,
        status: 'UNLINKED',
        chargesEnabled: false,
        payoutsEnabled: false,
      };
    }
    if (!this.stripeConnect?.isConfigured?.()) {
      return {
        ok: true,
        accountId: cleanId,
        status: driver.stripeAccountStatus || 'PENDING',
        chargesEnabled: driver.stripeChargesEnabled,
        payoutsEnabled: driver.stripePayoutsEnabled,
      };
    }
    try {
      const status = await this.stripeConnect.getAccountStatus(cleanId);
      const isComplete = status.chargesEnabled && status.payoutsEnabled;
      const hasDisabledReason = Boolean(status.requirements.disabledReason);
      const hasDue =
        status.requirements.currentlyDue.length > 0 ||
        status.requirements.pastDue.length > 0;
      const accountStatus = isComplete
        ? 'ACTIVE'
        : hasDisabledReason
          ? 'RESTRICTED'
          : hasDue
            ? 'REQUIREMENTS_DUE'
            : 'PENDING';

      await this.prisma.driverProfile.update({
        where: { id: driver.id },
        data: {
          stripeAccountStatus: accountStatus,
          stripeChargesEnabled: status.chargesEnabled,
          stripePayoutsEnabled: status.payoutsEnabled,
        },
      });
      return {
        ok: true,
        accountId: cleanId,
        status: accountStatus,
        chargesEnabled: status.chargesEnabled,
        payoutsEnabled: status.payoutsEnabled,
        requirements: status.requirements,
      };
    } catch {
      return {
        ok: true,
        accountId: cleanId,
        status: driver.stripeAccountStatus || 'PENDING',
        chargesEnabled: driver.stripeChargesEnabled,
        payoutsEnabled: driver.stripePayoutsEnabled,
      };
    }
  }

  async handleStripeConnectRefresh(accountId?: string) {
    if (!accountId?.trim()) {
      return { ok: false, url: null };
    }
    const cleanId = accountId.trim();
    const driver = await this.prisma.driverProfile.findFirst({
      where: { stripeAccountId: cleanId },
    });
    if (!driver || !this.stripeConnect?.isConfigured?.()) {
      return { ok: false, url: null, accountId: cleanId };
    }
    try {
      const url = await this.stripeConnect.createAccountOnboardingLink(cleanId);
      return { ok: true, accountId: cleanId, url };
    } catch {
      return { ok: false, url: null, accountId: cleanId };
    }
  }

  async getStripeDashboardLink(userId: string) {
    if (!this.stripeConnect) {
      throw new BadRequestException('Stripe Connect service is not available');
    }
    const driver = await this.requireDriverProfile(userId);
    if (!driver.stripeAccountId) {
      throw new BadRequestException('Driver has no connected Stripe account');
    }
    if (!this.stripeConnect.isConfigured()) {
      return { url: 'https://dashboard.stripe.com/test/express' };
    }
    const url = await this.stripeConnect.createDashboardLoginLink(
      driver.stripeAccountId,
    );
    return { url };
  }

  /** Commission of the default RIDE fare rule, else the configured default. */
  private async resolveCommissionPct(): Promise<number> {
    const rule = await this.prisma.fareRule.findFirst({
      where: {
        isActive: true,
        serviceType: 'RIDE',
        vehicleClass: '*',
        currency: 'CAD',
      },
      select: { platformCommissionPct: true },
    });
    if (rule?.platformCommissionPct != null) {
      return Number(rule.platformCommissionPct.toString());
    }
    const fallback = process.env.WALLET_DEFAULT_COMMISSION_PCT ?? '20';
    return Number(fallback);
  }

  async updatePaymentDetails(
    userId: string,
    dto: UpdatePaymentDetailsDto,
    ip?: string,
  ) {
    const driver = await this.requireDriverProfile(userId);
    const current = this.parsePayout(driver.payoutSettingsJson);

    let normalizedMask: string | undefined;
    if (dto.accountMask !== undefined) {
      const mask = normalizeAccountMask(dto.accountMask);
      if (!mask) {
        throw new BadRequestException(
          'Enter only the last 4 digits — never your full account number',
        );
      }
      normalizedMask = mask;
    }

    let normalizedHolder: string | undefined;
    if (dto.accountHolderName !== undefined) {
      normalizedHolder = dto.accountHolderName.trim().replace(/\s+/g, ' ');
      if (normalizedHolder.length < 2 || normalizedHolder.length > 80) {
        throw new BadRequestException('Account holder name is invalid');
      }
    }

    // Server-authoritative: always move into review (PENDING), including REJECTED resubmit.
    // Do not accept client status / reviewNote / reviewedAt / commissionPct / paymentPeriod.
    const next: PayoutSettings = {
      ...current,
      ...(dto.billingPeriod !== undefined
        ? { billingPeriod: dto.billingPeriod.trim() }
        : {}),
      ...(dto.outpaymentCurrency !== undefined
        ? { outpaymentCurrency: dto.outpaymentCurrency.trim().toUpperCase() }
        : {}),
      ...(dto.bankCountry !== undefined
        ? { bankCountry: dto.bankCountry.trim() }
        : {}),
      ...(dto.payoutMethod !== undefined
        ? { payoutMethod: dto.payoutMethod.trim() || 'bank_transfer' }
        : {}),
      ...(normalizedHolder !== undefined
        ? { accountHolderName: normalizedHolder }
        : {}),
      ...(normalizedMask !== undefined ? { accountMask: normalizedMask } : {}),
      status: 'PENDING',
    };

    await this.prisma.driverProfile.update({
      where: { id: driver.id },
      data: { payoutSettingsJson: next },
    });

    await this.audit(
      userId,
      'PAYMENT_DETAILS_UPDATED',
      'DriverProfile',
      driver.id,
      ip,
      {
        source: 'DRIVER_APP',
        // Field names only — never log accountMask / holder values.
        fields: Object.keys(dto).filter((k) =>
          [
            'billingPeriod',
            'outpaymentCurrency',
            'bankCountry',
            'payoutMethod',
            'accountHolderName',
            'accountMask',
          ].includes(k),
        ),
        currency: next.outpaymentCurrency,
        bankCountry: next.bankCountry,
        previousStatus: current.status ?? null,
        nextStatus: 'PENDING',
      },
    );

    return this.getPaymentDetails(userId);
  }

  async createVehicle(userId: string, dto: CreateVehicleDto, ip?: string) {
    const driver = await this.requireDriverProfile(userId);
    const plate = dto.plate.trim().toUpperCase();
    await this.assertPlateUnique(driver.id, plate);

    const makeDefault =
      dto.isDefault === true ||
      (await this.prisma.vehicle.count({ where: { driverId: driver.id } })) ===
        0;

    const vehicle = await this.prisma.$transaction(async (tx) => {
      if (makeDefault) {
        await tx.vehicle.updateMany({
          where: { driverId: driver.id, isDefault: true },
          data: { isDefault: false },
        });
      }
      return tx.vehicle.create({
        data: {
          driverId: driver.id,
          name: dto.name.trim(),
          make: dto.make?.trim() ?? null,
          model: dto.model?.trim() ?? null,
          plate,
          vehicleClass: dto.vehicleClass.trim(),
          color: dto.color?.trim() ?? '',
          year: dto.year ?? null,
          passengerSeats:
            dto.passengerSeats ?? getDefaultSeatingCapacity(dto.vehicleClass),
          luggagePlaces: dto.luggagePlaces ?? null,
          amenitiesJson: (dto.amenities ?? {}) as Prisma.InputJsonValue,
          autocancelBefore: dto.autocancelBefore ?? 10,
          autocancelAfter: dto.autocancelAfter ?? 10,
          inspectionStatus: dto.inspectionStatus?.trim() ?? 'PENDING',
          approvalStatus: dto.approvalStatus?.trim() ?? 'PENDING',
          isActive: dto.isActive ?? true,
          isDefault: makeDefault,
        },
      });
    });

    await this.audit(userId, 'VEHICLE_CREATED', 'Vehicle', vehicle.id, ip, {
      source: 'DRIVER_APP',
      plate: vehicle.plate,
    });
    return this.serializeVehicle(vehicle);
  }

  async listVehicles(userId: string) {
    const driver = await this.requireDriverProfile(userId);
    await this.kycDocs?.syncDriverVehiclesApproval?.(driver.id);
    const vehicles = await this.prisma.vehicle.findMany({
      where: { driverId: driver.id },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    return vehicles.map((v) => this.serializeVehicle(v));
  }

  async getVehicle(userId: string, vehicleId: string) {
    const driver = await this.requireDriverProfile(userId);
    await this.kycDocs?.syncDriverVehiclesApproval?.(driver.id);
    const vehicle = await this.prisma.vehicle.findFirst({
      where: { id: vehicleId, driverId: driver.id },
    });
    if (!vehicle) throw new NotFoundException('Vehicle not found');
    return this.serializeVehicle(vehicle);
  }

  async updateVehicle(
    userId: string,
    vehicleId: string,
    dto: UpdateVehicleDto,
    ip?: string,
  ) {
    const driver = await this.requireDriverProfile(userId);
    const existing = await this.prisma.vehicle.findFirst({
      where: { id: vehicleId, driverId: driver.id },
    });
    if (!existing) throw new NotFoundException('Vehicle not found');

    if (dto.expectedUpdatedAt) {
      const exp = new Date(dto.expectedUpdatedAt).getTime();
      if (Number.isNaN(exp)) {
        throw new BadRequestException('Invalid expectedUpdatedAt');
      }
      if (Math.abs(existing.updatedAt.getTime() - exp) > 2000) {
        throw new ConflictException({
          message:
            'Vehicle information changed. Refresh and review before saving.',
          code: 'VEHICLE_STALE',
          currentUpdatedAt: existing.updatedAt.toISOString(),
        });
      }
    }

    if (dto.plate !== undefined) {
      await this.assertPlateUnique(
        driver.id,
        dto.plate.trim().toUpperCase(),
        vehicleId,
      );
    }

    const sensitiveChanged =
      (dto.plate !== undefined &&
        dto.plate.trim().toUpperCase() !== existing.plate) ||
      (dto.name !== undefined && dto.name.trim() !== existing.name) ||
      (dto.make !== undefined &&
        (dto.make?.trim() ?? null) !== existing.make) ||
      (dto.model !== undefined &&
        (dto.model?.trim() ?? null) !== existing.model) ||
      (dto.vehicleClass !== undefined &&
        dto.vehicleClass.trim() !== existing.vehicleClass);

    const updated = await this.prisma.$transaction(async (tx) => {
      if (dto.isDefault === true) {
        await tx.vehicle.updateMany({
          where: { driverId: driver.id, isDefault: true },
          data: { isDefault: false },
        });
      }
      return tx.vehicle.update({
        where: { id: vehicleId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.make !== undefined
            ? { make: dto.make ? dto.make.trim() : null }
            : {}),
          ...(dto.model !== undefined
            ? { model: dto.model ? dto.model.trim() : null }
            : {}),
          ...(dto.plate !== undefined
            ? { plate: dto.plate.trim().toUpperCase() }
            : {}),
          ...(dto.vehicleClass !== undefined
            ? { vehicleClass: dto.vehicleClass.trim() }
            : {}),
          ...(dto.color !== undefined ? { color: dto.color.trim() } : {}),
          ...(dto.year !== undefined ? { year: dto.year } : {}),
          ...(dto.passengerSeats !== undefined
            ? { passengerSeats: dto.passengerSeats }
            : {}),
          ...(dto.luggagePlaces !== undefined
            ? { luggagePlaces: dto.luggagePlaces }
            : {}),
          ...(dto.amenities !== undefined
            ? { amenitiesJson: dto.amenities as Prisma.InputJsonValue }
            : {}),
          ...(dto.autocancelBefore !== undefined
            ? { autocancelBefore: dto.autocancelBefore }
            : {}),
          ...(dto.autocancelAfter !== undefined
            ? { autocancelAfter: dto.autocancelAfter }
            : {}),
          ...(dto.inspectionStatus !== undefined
            ? {
                inspectionStatus: dto.inspectionStatus
                  ? dto.inspectionStatus.trim()
                  : 'PENDING',
              }
            : {}),
          ...(dto.approvalStatus !== undefined
            ? {
                approvalStatus: dto.approvalStatus
                  ? dto.approvalStatus.trim()
                  : 'PENDING',
              }
            : {}),
          ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
    });

    if (sensitiveChanged) {
      // Identity change → any CURRENT vehicle_photos for this vehicle need re-review.
      await this.prisma.driverDocument.updateMany({
        where: {
          driverId: driver.id,
          vehicleId,
          docType: 'vehicle_photo',
          lifecycleStatus: DocumentLifecycleStatus.CURRENT,
          status: DocumentReviewStatus.APPROVED,
        },
        data: { status: DocumentReviewStatus.PENDING },
      });
    }

    await this.audit(
      userId,
      dto.isDefault === true ? 'VEHICLE_DEFAULT_CHANGED' : 'VEHICLE_UPDATED',
      'Vehicle',
      vehicleId,
      ip,
      {
        source: 'DRIVER_APP',
        sensitiveChanged,
        fields: Object.keys(dto),
      },
    );
    return this.serializeVehicle(updated);
  }

  async deleteVehicle(userId: string, vehicleId: string, ip?: string) {
    const driver = await this.requireDriverProfile(userId);
    const existing = await this.prisma.vehicle.findFirst({
      where: { id: vehicleId, driverId: driver.id },
    });
    if (!existing) throw new NotFoundException('Vehicle not found');

    // Deleting the vehicle unlinks it from past offers, so note which ones first.
    const offers = await this.prisma.offer.findMany({
      where: { vehicleId },
      select: { id: true },
    });

    // Preserve KYC audit history: soft-delete photos, detach FK, then delete vehicle.
    await this.prisma.$transaction(async (tx) => {
      await tx.driverDocument.updateMany({
        where: {
          driverId: driver.id,
          vehicleId,
          docType: 'vehicle_photo',
          lifecycleStatus: DocumentLifecycleStatus.CURRENT,
        },
        data: {
          lifecycleStatus: DocumentLifecycleStatus.SOFT_DELETED,
          softDeletedAt: new Date(),
          softDeletedById: userId,
        },
      });
      await tx.driverDocument.updateMany({
        where: { driverId: driver.id, vehicleId },
        data: { vehicleId: null },
      });
      await tx.vehicle.delete({ where: { id: vehicleId } });
    });

    if (existing.isDefault) {
      const next = await this.prisma.vehicle.findFirst({
        where: { driverId: driver.id },
        orderBy: { createdAt: 'asc' },
      });
      if (next) {
        await this.prisma.vehicle.update({
          where: { id: next.id },
          data: { isDefault: true },
        });
      }
    }

    await this.audit(userId, 'VEHICLE_DELETED', 'Vehicle', vehicleId, ip, {
      source: 'DRIVER_APP',
      plate: existing.plate,
      // Kept for police or legal requests.
      vehicle: JSON.parse(JSON.stringify(existing)),
      offerIds: offers.map((o) => o.id),
    });
    return { ok: true };
  }

  async listZones(userId: string) {
    const driver = await this.requireDriverProfile(userId);
    return this.prisma.operatingZone.findMany({
      where: { driverId: driver.id },
      orderBy: { createdAt: 'desc' },
    });
  }

  async upsertZone(
    userId: string,
    dto: UpsertZoneDto,
    zoneId?: string,
    ip?: string,
  ) {
    const driver = await this.requireDriverProfile(userId);
    this.validateZoneGeo(dto);

    let zone;
    if (zoneId) {
      const existing = await this.prisma.operatingZone.findFirst({
        where: { id: zoneId, driverId: driver.id },
      });
      if (!existing) throw new NotFoundException('Zone not found');
      zone = await this.prisma.operatingZone.update({
        where: { id: zoneId },
        data: {
          name: dto.name,
          zoneType: dto.zoneType,
          geoJson: dto.geoJson as Prisma.InputJsonValue,
          radiusKm: dto.radiusKm ?? null,
        },
      });
    } else {
      zone = await this.prisma.operatingZone.create({
        data: {
          driverId: driver.id,
          name: dto.name,
          zoneType: dto.zoneType,
          geoJson: dto.geoJson as Prisma.InputJsonValue,
          radiusKm: dto.radiusKm ?? null,
        },
      });
    }

    await this.syncZoneGeom(zone.id, dto);
    await this.audit(
      userId,
      zoneId ? 'OPERATING_ZONE_UPDATED' : 'OPERATING_ZONE_CREATED',
      'OperatingZone',
      zone.id,
      ip,
      { source: 'DRIVER_APP' },
    );
    return zone;
  }

  async deleteZone(userId: string, zoneId: string, ip?: string) {
    const driver = await this.requireDriverProfile(userId);
    const existing = await this.prisma.operatingZone.findFirst({
      where: { id: zoneId, driverId: driver.id },
    });
    if (!existing) throw new NotFoundException('Zone not found');
    await this.prisma.operatingZone.delete({ where: { id: zoneId } });
    await this.audit(
      userId,
      'OPERATING_ZONE_DELETED',
      'OperatingZone',
      zoneId,
      ip,
      { source: 'DRIVER_APP' },
    );
    return { ok: true };
  }

  private serializeProfile(
    driver: {
      id: string;
      fullName: string;
      legalName: string;
      isIndividual: boolean;
      approvalStatus: DriverApprovalStatus;
      isActivated: boolean;
      drivingEnabled?: boolean;
      baseLocation: string;
      baseLatitude: number | null;
      baseLongitude: number | null;
      referredByCode: string | null;
      addressLine1: string;
      addressLine2: string;
      city: string;
      province: string;
      postalCode: string;
      country: string;
      languagesJson: Prisma.JsonValue;
      registrationNumber: string;
      taxpayerId: string;
      payoutSettingsJson: Prisma.JsonValue;
      createdAt: Date;
      updatedAt: Date;
    },
    user?: { email: string | null; phoneE164: string | null } | null,
  ) {
    const languages = Array.isArray(driver.languagesJson)
      ? (driver.languagesJson as unknown[]).filter(
          (x): x is string => typeof x === 'string',
        )
      : [];
    const addressParts = [
      driver.addressLine1,
      driver.addressLine2,
      driver.city,
      driver.province,
      driver.postalCode,
      driver.country,
    ].filter((p) => p && p.trim());
    return {
      id: driver.id,
      fullName: driver.fullName,
      legalName: driver.legalName,
      isIndividual: driver.isIndividual,
      registrationNumber: driver.registrationNumber,
      taxpayerId: driver.taxpayerId,
      languages,
      referralCode: driver.referredByCode ?? '',
      referralImmutable: Boolean(driver.referredByCode),
      addressLine1: driver.addressLine1,
      addressLine2: driver.addressLine2,
      city: driver.city,
      province: driver.province,
      postalCode: driver.postalCode,
      country: driver.country,
      address: addressParts.join(', '),
      baseLocation: driver.baseLocation,
      baseLatitude: driver.baseLatitude,
      baseLongitude: driver.baseLongitude,
      email: user?.email ?? null,
      phoneE164: user?.phoneE164 ?? null,
      approvalStatus: driver.approvalStatus,
      isActivated: driver.isActivated,
      drivingEnabled: driver.drivingEnabled ?? false,
      carrierType: driver.isIndividual ? 'INDIVIDUAL' : 'LEGAL_ENTITY',
      payout: this.parsePayout(driver.payoutSettingsJson),
      createdAt: driver.createdAt,
      updatedAt: driver.updatedAt,
    };
  }

  private serializeVehicle(v: {
    id: string;
    name: string;
    make?: string | null;
    model?: string | null;
    plate: string;
    vehicleClass: string;
    color: string;
    year: number | null;
    passengerSeats: number | null;
    luggagePlaces: number | null;
    amenitiesJson: Prisma.JsonValue;
    autocancelBefore: number;
    autocancelAfter: number;
    inspectionStatus?: string;
    approvalStatus?: string;
    isActive: boolean;
    isDefault: boolean;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: v.id,
      name: v.name,
      make: v.make ?? null,
      model: v.model ?? null,
      plate: v.plate,
      vehicleClass: v.vehicleClass,
      color: v.color,
      year: v.year,
      passengerSeats: v.passengerSeats,
      luggagePlaces: v.luggagePlaces,
      amenitiesJson: v.amenitiesJson,
      amenities:
        v.amenitiesJson && typeof v.amenitiesJson === 'object'
          ? v.amenitiesJson
          : {},
      autocancelBefore: v.autocancelBefore,
      autocancelAfter: v.autocancelAfter,
      inspectionStatus: v.inspectionStatus ?? 'PENDING',
      approvalStatus: v.approvalStatus ?? 'PENDING',
      isActive: v.isActive,
      isDefault: v.isDefault,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
    };
  }

  private parsePayout(raw: Prisma.JsonValue): PayoutSettings {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return raw;
  }

  private async assertPlateUnique(
    driverId: string,
    plate: string,
    excludeId?: string,
  ) {
    const clash = await this.prisma.vehicle.findFirst({
      where: {
        driverId,
        plate,
        ...(excludeId ? { NOT: { id: excludeId } } : {}),
      },
    });
    if (clash) {
      throw new BadRequestException(
        'A vehicle with this license plate already exists on your account',
      );
    }
  }

  private async computeAccountStatus(
    _driverId: string,
    driver: {
      approvalStatus: DriverApprovalStatus;
      isActivated: boolean;
      fullName: string;
      baseLatitude: number | null;
      baseLongitude: number | null;
      payoutSettingsJson: Prisma.JsonValue;
      stripeAccountId?: string | null;
      stripeAccountStatus?: string | null;
      stripePayoutsEnabled?: boolean | null;
    },
    checklist: {
      requiredComplete: boolean;
      readyForActivation: boolean;
      required: { docType: string; approved: boolean }[];
      vehiclePhotosApproved: number;
    },
    counts: { zoneCount: number; vehicleCount: number },
  ) {
    const stripeActive =
      Boolean(driver.stripeAccountId) &&
      Boolean(driver.stripePayoutsEnabled) &&
      driver.stripeAccountStatus === 'ACTIVE';

    if (driver.approvalStatus === DriverApprovalStatus.SUSPENDED) {
      return {
        state: 'SUSPENDED',
        label: 'Suspended',
        cta: null,
        checklist,
        payoutVerificationRequired: false,
        stripeAccountStatus: driver.stripeAccountStatus ?? 'UNLINKED',
        stripePayoutsEnabled: Boolean(driver.stripePayoutsEnabled),
      };
    }
    if (driver.approvalStatus === DriverApprovalStatus.REJECTED) {
      return {
        state: 'REJECTED',
        label: 'Action required',
        cta: { label: 'Review documents', route: '/onboarding/documents' },
        checklist,
        payoutVerificationRequired: false,
        stripeAccountStatus: driver.stripeAccountStatus ?? 'UNLINKED',
        stripePayoutsEnabled: Boolean(driver.stripePayoutsEnabled),
      };
    }
    if (driver.isActivated) {
      const payoutRequired =
        !stripeActive &&
        (this.stripeConnect?.isConfigured?.() || Boolean(driver.stripeAccountId));
      return {
        state: 'ACTIVE',
        label: 'Activated partner',
        cta: payoutRequired
          ? { label: 'Set up Stripe payouts', route: '/onboarding/payment' }
          : null,
        checklist,
        payoutVerificationRequired: payoutRequired,
        stripeAccountStatus: driver.stripeAccountStatus ?? 'UNLINKED',
        stripePayoutsEnabled: Boolean(driver.stripePayoutsEnabled),
      };
    }

    if (!driver.fullName?.trim()) {
      return {
        state: 'PROFILE_INCOMPLETE',
        label: 'Complete your profile',
        cta: { label: 'Carrier profile', route: '/onboarding/profile' },
        checklist,
      };
    }
    if (
      driver.baseLatitude == null ||
      driver.baseLongitude == null ||
      counts.zoneCount === 0
    ) {
      return {
        state: 'PROFILE_INCOMPLETE',
        label:
          counts.zoneCount === 0
            ? 'Add an operating zone'
            : 'Set base location',
        cta: { label: 'Operating zone', route: '/onboarding/zone' },
        checklist,
      };
    }

    const docs = await this.prisma.driverDocument.count({
      where: {
        driverId: _driverId,
        lifecycleStatus: DocumentLifecycleStatus.CURRENT,
      },
    });
    if (docs === 0) {
      return {
        state: 'DOCUMENTS_REQUIRED',
        label: 'Documents required',
        cta: { label: 'Documents', route: '/onboarding/documents' },
        checklist,
      };
    }
    if (!checklist.requiredComplete || checklist.vehiclePhotosApproved < 1) {
      return {
        state: 'DOCUMENTS_PENDING',
        label: 'Verification in progress',
        cta: { label: 'Documents', route: '/onboarding/documents' },
        checklist,
      };
    }

    if (counts.vehicleCount === 0) {
      return {
        state: 'VEHICLE_REQUIRED',
        label: 'Add a vehicle to continue',
        cta: { label: 'Vehicles', route: '/settings/vehicles' },
        checklist,
      };
    }

    const payout = this.parsePayout(driver.payoutSettingsJson);
    const stripeNeedsAction =
      driver.stripeAccountStatus === 'REQUIREMENTS_DUE' ||
      driver.stripeAccountStatus === 'RESTRICTED';
    if (
      stripeNeedsAction ||
      (!stripeActive &&
        (this.stripeConnect?.isConfigured?.() || !payout.outpaymentCurrency))
    ) {
      return {
        state: 'PAYMENT_SETUP_REQUIRED',
        label: stripeNeedsAction
          ? 'Stripe verification required'
          : 'Set up payout details',
        cta: { label: 'Payment details', route: '/onboarding/payment' },
        checklist,
      };
    }

    if (
      driver.approvalStatus === DriverApprovalStatus.IN_REVIEW ||
      checklist.readyForActivation
    ) {
      return {
        state: 'UNDER_REVIEW',
        label: 'Under review',
        cta: null,
        checklist,
      };
    }

    return {
      state: 'DRAFT',
      label: 'Complete setup',
      cta: { label: 'Continue', route: '/onboarding/profile' },
      checklist,
    };
  }

  // --- Admin ---

  async adminListKycQueue(status?: string) {
    const where =
      status &&
      Object.values(DriverApprovalStatus).includes(
        status as DriverApprovalStatus,
      )
        ? { approvalStatus: status as DriverApprovalStatus }
        : { approvalStatus: DriverApprovalStatus.PENDING_KYC };

    const drivers = await this.prisma.driverProfile.findMany({
      where,
      include: {
        user: { select: { id: true, email: true, phoneE164: true } },
        documents: { orderBy: { createdAt: 'desc' } },
        vehicles: true,
      },
      orderBy: { updatedAt: 'desc' },
      take: 100,
    });

    return drivers.map((d) => ({
      id: d.id,
      userId: d.userId,
      fullName: d.fullName,
      approvalStatus: d.approvalStatus,
      isActivated: d.isActivated,
      user: d.user,
      vehicles: d.vehicles,
      documents: d.documents.map((doc) => this.kycDocs.serializeDoc(doc)),
    }));
  }

  async adminGetDriverDocuments(driverId: string) {
    const driver = await this.prisma.driverProfile.findUnique({
      where: { id: driverId },
      include: {
        user: { select: { id: true, email: true, phoneE164: true } },
        documents: { orderBy: { createdAt: 'desc' } },
        vehicles: true,
        operatingZones: true,
      },
    });
    if (!driver) throw new NotFoundException('Driver not found');

    const withUrls = await Promise.all(
      driver.documents.map(async (doc) => ({
        ...this.kycDocs.serializeDoc(doc),
        url: await this.storage.getSignedGetUrl(doc.storageKey),
      })),
    );

    return {
      ...driver,
      documents: withUrls,
      checklist: await this.buildChecklist(driver.id),
    };
  }

  async adminReviewDocument(
    adminUserId: string,
    documentId: string,
    dto: ReviewDocumentDto,
    ip?: string,
  ) {
    if (dto.status === 'REJECTED' && !dto.rejectionReason?.trim()) {
      throw new BadRequestException(
        'rejectionReason is required when rejecting',
      );
    }
    const doc = await this.prisma.driverDocument.findUnique({
      where: { id: documentId },
    });
    if (!doc) throw new NotFoundException('Document not found');

    const updated = await this.prisma.driverDocument.update({
      where: { id: documentId },
      data: {
        status: dto.status,
        rejectionReason:
          dto.status === 'REJECTED' ? dto.rejectionReason!.trim() : null,
        reviewedAt: new Date(),
        reviewedById: adminUserId,
      },
    });

    await this.audit(
      adminUserId,
      `admin.document.${dto.status.toLowerCase()}`,
      'DriverDocument',
      documentId,
      ip,
    );
    return this.kycDocs.serializeDoc(updated);
  }

  async adminActivateDriver(
    adminUserId: string,
    driverId: string,
    ip?: string,
  ) {
    const driver = await this.prisma.driverProfile.findUnique({
      where: { id: driverId },
    });
    if (!driver) throw new NotFoundException('Driver not found');

    const checklist = await this.buildChecklist(driverId);
    if (!checklist.readyForActivation) {
      throw new BadRequestException({
        message:
          'Required documents + at least 1 vehicle photo must be approved',
        checklist,
      });
    }

    const updated = await this.prisma.driverProfile.update({
      where: { id: driverId },
      data: {
        isActivated: true,
        approvalStatus: DriverApprovalStatus.APPROVED,
      },
    });
    await this.kycDocs?.syncDriverVehiclesApproval?.(driverId);

    if (!driver.isActivated) {
      const user = await this.prisma.user.findUnique({
        where: { id: driver.userId },
      });
      if (user?.email) {
        void this.emailEvents?.sendKycApproved(
          driver.userId,
          driver.fullName,
          user.email,
        );
      }
    }

    await this.audit(
      adminUserId,
      'admin.driver.activate',
      'DriverProfile',
      driverId,
      ip,
    );
    return {
      id: updated.id,
      approvalStatus: updated.approvalStatus,
      isActivated: updated.isActivated,
    };
  }

  async adminRejectKyc(
    adminUserId: string,
    driverId: string,
    dto: RejectKycDto,
    ip?: string,
  ) {
    const driver = await this.prisma.driverProfile.findUnique({
      where: { id: driverId },
    });
    if (!driver) throw new NotFoundException('Driver not found');

    const updated = await this.prisma.driverProfile.update({
      where: { id: driverId },
      data: {
        isActivated: false,
        approvalStatus: DriverApprovalStatus.REJECTED,
      },
    });

    await this.audit(
      adminUserId,
      'admin.driver.reject_kyc',
      'DriverProfile',
      driverId,
      ip,
      { reason: dto.reason ?? null },
    );
    return {
      id: updated.id,
      approvalStatus: updated.approvalStatus,
      isActivated: updated.isActivated,
      reason: dto.reason ?? null,
    };
  }

  async adminDeactivateDriver(
    adminUserId: string,
    driverId: string,
    ip?: string,
  ) {
    const driver = await this.prisma.driverProfile.findUnique({
      where: { id: driverId },
    });
    if (!driver) throw new NotFoundException('Driver not found');
    const updated = await this.prisma.driverProfile.update({
      where: { id: driverId },
      data: { isActivated: false },
    });
    await this.audit(
      adminUserId,
      'admin.driver.deactivate',
      'DriverProfile',
      driverId,
      ip,
    );
    return {
      id: updated.id,
      approvalStatus: updated.approvalStatus,
      isActivated: updated.isActivated,
    };
  }

  // --- helpers ---

  private async buildChecklist(driverId: string) {
    const docs = await this.prisma.driverDocument.findMany({
      where: {
        driverId,
        lifecycleStatus: DocumentLifecycleStatus.CURRENT,
      },
    });
    const approved = new Set(
      docs
        .filter((d) => d.status === DocumentReviewStatus.APPROVED)
        .map((d) => d.docType),
    );
    const required = REQUIRED_DOC_TYPES.map((t) => ({
      docType: t,
      approved: approved.has(t),
    }));
    const vehiclePhotos = docs.filter(
      (d) =>
        d.docType === 'vehicle_photo' &&
        d.status === DocumentReviewStatus.APPROVED,
    ).length;
    return {
      required,
      requiredComplete: required.every((r) => r.approved),
      vehiclePhotosApproved: vehiclePhotos,
      vehiclePhotosRequiredMin: 1,
      readyForActivation:
        required.every((r) => r.approved) && vehiclePhotos >= 1,
    };
  }

  private validateZoneGeo(dto: UpsertZoneDto) {
    if (!dto.geoJson || typeof dto.geoJson !== 'object') {
      throw new BadRequestException('geoJson is required');
    }
    if (dto.zoneType === 'circle') {
      const g = dto.geoJson as {
        type?: string;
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
    }
  }

  private async syncZoneGeom(zoneId: string, dto: UpsertZoneDto) {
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
        '[DriversService] PostGIS geom sync skipped/failed:',
        err instanceof Error ? err.message : err,
      );
    }
  }

  private async audit(
    actorId: string | undefined,
    action: string,
    resource?: string,
    resourceId?: string,
    ip?: string,
    meta?: Record<string, unknown>,
  ) {
    try {
      await this.prisma.auditLog.create({
        data: {
          actorId,
          action,
          resource,
          resourceId,
          ip,
          meta: (meta ?? {}) as Prisma.InputJsonValue,
        },
      });
    } catch {
      // non-fatal
    }
  }
}
