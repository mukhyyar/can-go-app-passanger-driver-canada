import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  DriverApprovalStatus,
  Prisma,
  RideStatus,
  SupportCaseStatus,
} from '@prisma/client';
import type { Permission } from '../auth/permissions';
import { accountDay } from '../auth/suspension-message';
import { SupportChatService } from '../chat/support-chat.service';
import { EmailEventsService } from '../email/email-events.service';
import { DriverCancellationService } from '../marketplace/driver-cancellation.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { writeAudit } from './admin.util';
import { canOpenCase, holds, type AdminActor } from './case-access';

export const CASE_ACTIONS = [
  'EXPLANATION_REQUEST',
  'WARNING',
  'SUSPENSION',
  'REINSTATEMENT',
  'DEACTIVATION',
] as const;
export type CaseActionType = (typeof CASE_ACTIONS)[number];

/** Any one of the listed permissions is enough. */
const NEEDS: Record<CaseActionType, Permission[]> = {
  EXPLANATION_REQUEST: ['cases.manage'],
  WARNING: ['cases.warn', 'drivers.suspend'],
  SUSPENSION: ['drivers.suspend', 'users.suspend'],
  REINSTATEMENT: ['drivers.suspend', 'users.suspend'],
  DEACTIVATION: ['users.suspend'],
};

const CLOSED: SupportCaseStatus[] = [
  SupportCaseStatus.RESOLVED,
  SupportCaseStatus.DISMISSED,
];
const ON_TRIP: RideStatus[] = [
  RideStatus.DRIVER_EN_ROUTE,
  RideStatus.DRIVER_ARRIVED,
  RideStatus.TRIP_STARTED,
  RideStatus.IN_PROGRESS,
];
const DAY = 86_400_000;
const LIFT_CHECK_MS = 60_000;

/** Disciplinary action on the driver of a case, and the case's full history. */
@Injectable()
export class CaseActionsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CaseActionsService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly discipline: DriverCancellationService,
    private readonly notifications: NotificationsService,
    private readonly emails: EmailEventsService,
    private readonly chats: SupportChatService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      this.liftEndedSuspensions().catch((e: unknown) =>
        this.logger.warn(`Suspension check failed: ${String(e)}`),
      );
    }, LIFT_CHECK_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async act(
    actor: AdminActor,
    caseId: string,
    dto: { type: CaseActionType; reason: string; days?: number },
    ip?: string,
  ) {
    const { row, driver } = await this.open(actor, caseId);
    const { type } = dto;
    if (!NEEDS[type].some((p) => holds(actor, p))) {
      throw new ForbiddenException('Your role cannot take this action');
    }
    if (!driver) {
      throw new BadRequestException('No driver is linked to this case');
    }
    const reason = dto.reason.trim();
    if (reason.length < 4) {
      throw new BadRequestException('Reason required (min 4 characters)');
    }
    if (CLOSED.includes(row.status) && type !== 'REINSTATEMENT') {
      throw new BadRequestException('Reopen the case before taking action');
    }
    const suspended = driver.user.isSuspended;
    const until = dto.days ? new Date(Date.now() + dto.days * DAY) : null;
    const record = (data: Prisma.InputJsonObject = {}) => ({
      data: {
        caseId,
        actorId: actor.id,
        kind: type,
        text: reason,
        data: { driverId: driver.id, userId: driver.userId, ...data },
      },
    });

    if (type === 'EXPLANATION_REQUEST') {
      if (suspended) {
        throw new BadRequestException(
          'A suspended driver cannot open the chat to answer. Ask before suspending.',
        );
      }
      const body = [
        `We received a complaint about one of your rides (case ${caseRef(caseId)}). Please reply here with your explanation${until ? ` by ${accountDay(until)}` : ''}.`,
        reason,
      ].join('\n\n');
      const sent = await this.chats.reply(
        actor.id,
        driver.userId,
        'DRIVER',
        body,
        { inCaseHistory: false },
      );
      await this.prisma.caseEvent.create(
        record({ replyBy: until?.toISOString() ?? null, alert: sent.alert }),
      );
    } else if (type === 'WARNING') {
      const warning = await this.discipline.issueWarning(actor.id, driver.id, {
        reason,
        category: 'CONDUCT',
        details: `Case ${caseRef(caseId)}`,
        ip,
      });
      await this.prisma.caseEvent.create(
        record({ warningNumber: warning.warningNumber }),
      );
    } else if (type === 'SUSPENSION') {
      if (suspended) {
        throw new BadRequestException('This driver is already suspended');
      }
      await this.prisma.$transaction([
        this.prisma.user.update({
          where: { id: driver.userId },
          data: {
            isSuspended: true,
            suspendedUntil: until,
            suspensionNote: reason,
          },
        }),
        this.prisma.driverProfile.update({
          where: { id: driver.id },
          data: { drivingEnabled: false },
        }),
        this.prisma.userSession.updateMany({
          where: { userId: driver.userId, revokedAt: null },
          data: { revokedAt: new Date() },
        }),
        this.prisma.caseEvent.create(
          record({ until: until?.toISOString() ?? null }),
        ),
      ]);
      await this.push(
        driver.userId,
        'Account Suspended',
        `Your driver account is suspended${until ? ` until ${accountDay(until)}` : ''}: ${reason}`,
        'driver.suspended',
      );
      void this.notifications.textSuspension(
        driver.userId,
        driver.user.phoneE164,
        reason,
        until ? accountDay(until) : undefined,
      );
      if (driver.user.email) {
        void this.emails
          .sendAccountSuspended(
            driver.userId,
            driver.fullName,
            driver.user.email,
            reason,
            true,
            until ? accountDay(until) : undefined,
          )
          .catch(() => undefined);
      }
    } else if (type === 'REINSTATEMENT') {
      if (!suspended) {
        throw new BadRequestException('This driver is not suspended');
      }
      if (isDeactivated(driver)) {
        throw new BadRequestException(
          'This account was deactivated. Restore it from the KYC page.',
        );
      }
      await this.prisma.$transaction([
        this.prisma.user.update({
          where: { id: driver.userId },
          data: {
            isSuspended: false,
            suspendedUntil: null,
            suspensionNote: null,
          },
        }),
        this.prisma.caseEvent.create(record()),
      ]);
      await this.tellReinstated(driver.userId);
    } else {
      if (isDeactivated(driver)) {
        throw new BadRequestException('This account is already deactivated');
      }
      await this.discipline.terminateDriver(actor.id, driver.id, {
        reason,
        ip,
      });
      await this.prisma.caseEvent.create(record());
      if (driver.user.email) {
        void this.emails
          .sendDriverDeactivated(
            driver.userId,
            driver.fullName,
            driver.user.email,
            reason,
          )
          .catch(() => undefined);
      }
    }

    await writeAudit(this.prisma, {
      actorId: actor.id,
      action: `CASE_${type}`,
      resource: 'SupportCase',
      resourceId: caseId,
      ip,
      reason,
      meta: { driverId: driver.id, days: dto.days ?? null },
    });
    return this.history(actor, caseId);
  }

  /** The driver's record, what this admin may do, and everything that happened. */
  async history(actor: AdminActor, caseId: string) {
    const { row, driver } = await this.open(actor, caseId);
    const [notes, events, warnings, onTrip, booked] = await Promise.all([
      this.prisma.supportCaseNote.findMany({
        where: { caseId },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.caseEvent.findMany({
        where: { caseId },
        orderBy: { createdAt: 'asc' },
      }),
      driver
        ? this.prisma.driverWarning.count({ where: { driverId: driver.id } })
        : 0,
      driver ? this.rides(driver.id, ON_TRIP) : 0,
      driver ? this.rides(driver.id, [RideStatus.BOOKED]) : 0,
    ]);
    const items = [
      {
        id: `opened-${row.id}`,
        kind: 'OPENED',
        actorId: row.createdById as string | null,
        text: null as string | null,
        data: {} as Prisma.JsonValue,
        createdAt: row.createdAt,
      },
      ...notes.map((n) => ({
        id: n.id,
        kind: 'NOTE',
        actorId: n.authorId as string | null,
        text: n.body as string | null,
        data: {} as Prisma.JsonValue,
        createdAt: n.createdAt,
      })),
      ...events,
    ].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const people = await this.prisma.user.findMany({
      where: {
        id: { in: [...new Set(items.flatMap((i) => i.actorId ?? []))] },
      },
      select: {
        id: true,
        email: true,
        adminName: true,
        driverProfile: { select: { fullName: true } },
        passengerProfile: { select: { fullName: true } },
      },
    });
    const names = new Map(
      people.map((p) => [
        p.id,
        p.adminName ||
          (p.id === driver?.userId && p.driverProfile?.fullName) ||
          p.passengerProfile?.fullName ||
          p.driverProfile?.fullName ||
          p.email ||
          'Unknown',
      ]),
    );
    const deactivated = Boolean(driver && isDeactivated(driver));
    const allowed = CASE_ACTIONS.filter((type) => {
      if (!driver || deactivated) return false;
      if (!NEEDS[type].some((p) => holds(actor, p))) return false;
      if (!holds(actor, 'cases.manage')) return false;
      if (type === 'REINSTATEMENT') return driver.user.isSuspended;
      if (CLOSED.includes(row.status)) return false;
      return type === 'WARNING' || type === 'DEACTIVATION'
        ? true
        : !driver.user.isSuspended;
    });
    return {
      driver: driver && {
        id: driver.id,
        userId: driver.userId,
        name: driver.fullName,
        warnings,
        suspended: driver.user.isSuspended,
        suspendedUntil: driver.user.suspendedUntil,
        deactivated,
        onTrip,
        booked,
      },
      allowed,
      items: items.map((i) => ({
        id: i.id,
        kind: i.kind,
        by: i.actorId ? (names.get(i.actorId) ?? 'Former user') : 'System',
        text: i.text,
        data: i.data,
        createdAt: i.createdAt,
      })),
    };
  }

  /** Any later suspension or reinstatement clears suspendedUntil itself. */
  async liftEndedSuspensions() {
    const now = new Date();
    const due = await this.prisma.user.findMany({
      where: {
        isSuspended: true,
        archivedAt: null,
        suspendedUntil: { lte: now },
      },
      select: { id: true },
      take: 100,
    });
    for (const { id } of due) {
      const { count } = await this.prisma.user.updateMany({
        where: { id, isSuspended: true, suspendedUntil: { lte: now } },
        data: {
          isSuspended: false,
          suspendedUntil: null,
          suspensionNote: null,
        },
      });
      if (!count) continue;
      const origin = await this.prisma.caseEvent.findFirst({
        where: { kind: 'SUSPENSION', data: { path: ['userId'], equals: id } },
        orderBy: { createdAt: 'desc' },
      });
      if (origin) {
        await this.prisma.caseEvent.create({
          data: {
            caseId: origin.caseId,
            kind: 'SUSPENSION_ENDED',
            data: { userId: id },
          },
        });
      }
      await writeAudit(this.prisma, {
        action: 'USER_UNSUSPEND',
        resource: 'User',
        resourceId: id,
        reason: 'Suspension period ended',
      });
      await this.tellReinstated(id);
    }
    return due.length;
  }

  private async open(actor: AdminActor, caseId: string) {
    const row = await this.prisma.supportCase.findUnique({
      where: { id: caseId },
      include: {
        driver: {
          select: {
            id: true,
            userId: true,
            fullName: true,
            approvalStatus: true,
            user: {
              select: {
                email: true,
                phoneE164: true,
                isSuspended: true,
                suspendedUntil: true,
              },
            },
          },
        },
      },
    });
    if (!row || !canOpenCase(actor, row)) {
      throw new NotFoundException('Case not found');
    }
    return { row, driver: row.driver };
  }

  private rides(driverId: string, statuses: RideStatus[]) {
    return this.prisma.ride.count({
      where: { assignedDriverId: driverId, status: { in: statuses } },
    });
  }

  private async tellReinstated(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        email: true,
        phoneE164: true,
        driverProfile: { select: { fullName: true, approvalStatus: true } },
      },
    });
    const driver = user?.driverProfile;
    const opts = {
      isDriver: Boolean(driver),
      needsReview:
        !!driver && driver.approvalStatus !== DriverApprovalStatus.APPROVED,
    };
    await this.push(
      userId,
      'Account Reinstated',
      opts.needsReview
        ? 'Your suspension has ended. Our team must approve you again before you can drive.'
        : 'Your suspension has ended. Sign in and go online to receive rides again.',
      'driver.reinstated',
    );
    void this.notifications.textReactivation(userId, user?.phoneE164, opts);
    if (user?.email) {
      void this.emails
        .sendAccountReactivated(
          userId,
          driver?.fullName ?? 'there',
          user.email,
          opts,
        )
        .catch(() => undefined);
    }
  }

  private async push(
    userId: string,
    title: string,
    body: string,
    templateKey: string,
  ) {
    await this.notifications
      .sendToUser({
        userId,
        title,
        body,
        templateKey,
        targetRole: 'DRIVER',
        data: { type: templateKey },
      })
      .catch((e: unknown) =>
        this.logger.warn(`${templateKey} alert failed: ${String(e)}`),
      );
  }
}

function caseRef(id: string) {
  return `#CASE-${id.slice(-6).toUpperCase()}`;
}

function isDeactivated(driver: {
  approvalStatus: DriverApprovalStatus;
  user: { isSuspended: boolean };
}) {
  return (
    driver.user.isSuspended &&
    driver.approvalStatus === DriverApprovalStatus.REJECTED
  );
}
