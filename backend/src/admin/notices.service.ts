import { Injectable } from '@nestjs/common';
import {
  DriverApprovalStatus,
  Prisma,
  RatingModerationStatus,
  SupportCaseStatus,
  SupportCaseType,
  UserRole,
} from '@prisma/client';
import type { Permission } from '../auth/permissions';
import { PrismaService } from '../prisma/prisma.service';
import { ridePublicCode } from './admin.util';
import { holds, ownCasesOnly, type AdminActor } from './case-access';
import { realOnly } from './real-only';

export const NOTICE_KINDS = [
  'message',
  'support_chat',
  'case',
  'kyc',
  'sla',
  'payment',
  'vip',
  'rating',
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export type Notice = {
  kind: NoticeKind;
  id: string;
  title: string;
  detail: string;
  href: string;
  at: Date;
};

/**
 * Newest unread items listed per kind, so a busy one cannot hide the others.
 * The count always covers all of them.
 */
const LIST_SIZE = 50;
/** Older messages stay out: nobody could see them before the bell listed them. */
const MESSAGE_DAYS = 30;
/** Row that marks everything of a kind read up to its readAt. */
const ALL = '*';

type Reads = { cutoff?: Date; byItem: Map<string, Date> };
type Section = { unread: number; items: Notice[] };
/** One queue. `where` is an extra condition added to the queue's own filter. */
type Queue<W> = {
  kind: NoticeKind;
  /** Items that changed after this moment. */
  since: (date: Date) => W;
  count: (where: W[]) => Promise<number>;
  /** Newest first. */
  find: (where: W[], take?: number) => Promise<Notice[]>;
};

@Injectable()
export class AdminNoticesService {
  constructor(private readonly prisma: PrismaService) {}

  private reportingClient?: PrismaService;
  private get reporting() {
    return (this.reportingClient ??= realOnly(this.prisma));
  }

  /** What this admin has not opened yet, limited to pages their role allows. */
  async list(actor: AdminActor) {
    const asOf = new Date();
    const rows = await this.prisma.adminNoticeRead.findMany({
      where: { adminId: actor.id },
    });
    const reads = (kind: NoticeKind): Reads => ({
      cutoff: rows.find((r) => r.kind === kind && r.itemId === ALL)?.readAt,
      byItem: new Map(
        rows
          .filter((r) => r.kind === kind && r.itemId !== ALL)
          .map((r) => [r.itemId, r.readAt]),
      ),
    });
    const jobs: Promise<Section>[] = [this.messages(actor)];
    const add = <W>(permission: Permission, queue: Queue<W>) => {
      if (holds(actor, permission)) {
        jobs.push(this.section(queue, reads(queue.kind)));
      }
    };
    add('kyc.view', this.kyc());
    add('chat.view', this.supportChats());
    // Without view_all, a case is news when it is assigned (see messages()).
    add('cases.view_all', this.newCases(actor, asOf));
    add('cases.view', this.overdueCases(actor, asOf));
    add('payments.view', this.failedPayments());
    add('users.vip', this.vipRequests());
    add('ratings.view', this.ratings());

    const sections = await Promise.all(jobs);
    return {
      asOf,
      unread: sections.reduce((n, s) => n + s.unread, 0),
      items: sections
        .flatMap((s) => s.items)
        .sort((a, b) => b.at.getTime() - a.at.getTime()),
    };
  }

  async markRead(actor: AdminActor, kind: NoticeKind, id: string) {
    if (kind === 'message') {
      const row = await this.prisma.notificationDelivery.findFirst({
        where: { id, userId: actor.id },
      });
      if (!row) return { ok: true };
      const rideId = dataOf(row.dataJson).rideId;
      await this.prisma.notificationDelivery.updateMany({
        where: {
          userId: actor.id,
          readAt: null,
          // Opening a ride chat shows all of its messages.
          ...(row.templateKey === 'admin.chat_message' && rideId
            ? {
                templateKey: row.templateKey,
                dataJson: { path: ['rideId'], equals: rideId },
              }
            : { id }),
        },
        data: { readAt: new Date() },
      });
      return { ok: true };
    }
    await this.setRead(actor.id, kind, id, new Date());
    return { ok: true };
  }

  /** Clears what the admin had in front of them; later arrivals stay unread. */
  async markAllRead(actor: AdminActor, before: Date) {
    const readAt = new Date(Math.min(before.getTime(), Date.now()));
    await this.prisma.notificationDelivery.updateMany({
      where: {
        userId: actor.id,
        readAt: null,
        templateKey: { startsWith: 'admin.' },
        createdAt: { lte: readAt },
      },
      data: { readAt },
    });
    for (const kind of NOTICE_KINDS) {
      if (kind !== 'message') await this.setRead(actor.id, kind, ALL, readAt);
    }
    return { ok: true };
  }

  private setRead(
    adminId: string,
    kind: NoticeKind,
    itemId: string,
    readAt: Date,
  ) {
    return this.prisma.adminNoticeRead.upsert({
      where: { adminId_kind_itemId: { adminId, kind, itemId } },
      create: { adminId, kind, itemId, readAt },
      update: { readAt },
    });
  }

  private async section<W>(queue: Queue<W>, reads: Reads): Promise<Section> {
    const base = reads.cutoff ? [queue.since(reads.cutoff)] : [];
    const total = await queue.count(base);
    if (!total) return { unread: 0, items: [] };
    // Something that changed after it was opened counts as new again.
    const opened = reads.byItem.size
      ? (
          await queue.find([
            ...base,
            { id: { in: [...reads.byItem.keys()] } } as W,
          ])
        )
          .filter((n) => n.at <= reads.byItem.get(n.id)!)
          .map((n) => n.id)
      : [];
    const items = await queue.find(
      opened.length ? [...base, { id: { notIn: opened } } as W] : base,
      LIST_SIZE,
    );
    return { unread: total - opened.length, items };
  }

  /**
   * Ride chats and case assignments, stored once per admin. Reports and help
   * requests are stored too, but newCases() already covers every case.
   */
  private async messages(actor: AdminActor): Promise<Section> {
    const keys = [
      ...(holds(actor, 'chat.view') ? ['admin.chat_message'] : []),
      ...(holds(actor, 'cases.view') ? ['admin.case_assigned'] : []),
    ];
    if (!keys.length) return { unread: 0, items: [] };
    const where: Prisma.NotificationDeliveryWhereInput = {
      userId: actor.id,
      readAt: null,
      templateKey: { in: keys },
      createdAt: { gt: new Date(Date.now() - MESSAGE_DAYS * 86_400_000) },
    };
    const [unread, rows] = await Promise.all([
      this.prisma.notificationDelivery.count({ where }),
      this.prisma.notificationDelivery.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: LIST_SIZE,
      }),
    ]);
    return {
      unread,
      items: rows.map((r) => {
        const { caseId, rideId } = dataOf(r.dataJson);
        return {
          kind: 'message',
          id: r.id,
          title: r.title ?? 'Notification',
          detail: r.body ?? '',
          href: caseId
            ? `/cases?case=${caseId}`
            : rideId
              ? `/chat/${rideId}`
              : '/chat',
          at: r.createdAt,
        };
      }),
    };
  }

  /** Support chats where the passenger or driver is waiting for a reply. */
  private supportChats(): Queue<Prisma.SupportChatWhereInput> {
    const where = (extra: Prisma.SupportChatWhereInput[]) => ({
      AND: [{ waitingSince: { not: null } }, ...extra],
    });
    return {
      kind: 'support_chat',
      since: (date) => ({ waitingSince: { gt: date } }),
      count: (extra) => this.prisma.supportChat.count({ where: where(extra) }),
      find: async (extra, take) => {
        const rows = await this.prisma.supportChat.findMany({
          where: where(extra),
          orderBy: { waitingSince: 'desc' },
          take,
          select: {
            id: true,
            userId: true,
            role: true,
            waitingSince: true,
            user: {
              select: {
                email: true,
                driverProfile: { select: { fullName: true } },
                passengerProfile: { select: { fullName: true } },
              },
            },
            messages: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { body: true },
            },
          },
        });
        return rows.map((c) => {
          const driver = c.role === UserRole.DRIVER;
          const profile = driver
            ? c.user.driverProfile
            : c.user.passengerProfile;
          return {
            kind: 'support_chat',
            id: c.id,
            title:
              `Message from ${driver ? 'driver' : 'passenger'} ${profile?.fullName || c.user.email || ''}`.trim(),
            detail: (c.messages[0]?.body ?? '').slice(0, 120),
            href: `/messages?role=${c.role}&user=${c.userId}`,
            at: c.waitingSince!,
          };
        });
      },
    };
  }

  private kyc(): Queue<Prisma.DriverProfileWhereInput> {
    const where = (extra: Prisma.DriverProfileWhereInput[]) => ({
      AND: [
        {
          approvalStatus: {
            in: [
              DriverApprovalStatus.PENDING_KYC,
              DriverApprovalStatus.IN_REVIEW,
              DriverApprovalStatus.ACTION_REQUIRED,
            ],
          },
        },
        ...extra,
      ],
    });
    return {
      kind: 'kyc',
      since: (date) => ({
        OR: [
          { createdAt: { gt: date } },
          { kycSubmittedAt: { gt: date } },
          { documents: { some: { createdAt: { gt: date } } } },
        ],
      }),
      count: (extra) =>
        this.reporting.driverProfile.count({ where: where(extra) }),
      find: async (extra, take) => {
        const rows = await this.reporting.driverProfile.findMany({
          where: where(extra),
          orderBy: [
            { kycSubmittedAt: { sort: 'desc', nulls: 'last' } },
            { createdAt: 'desc' },
          ],
          take,
          select: {
            id: true,
            fullName: true,
            approvalStatus: true,
            createdAt: true,
            kycSubmittedAt: true,
            user: { select: { email: true, phoneE164: true } },
            documents: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { createdAt: true },
            },
          },
        });
        return rows.map((d) => ({
          kind: 'kyc',
          id: d.id,
          title: `KYC: ${d.fullName || d.user.email || d.user.phoneE164 || 'Driver'}`,
          detail:
            d.approvalStatus === DriverApprovalStatus.ACTION_REQUIRED
              ? 'Waiting for the driver'
              : d.approvalStatus === DriverApprovalStatus.IN_REVIEW
                ? 'In review'
                : d.kycSubmittedAt
                  ? 'Waiting for review'
                  : 'No documents yet',
          href: `/kyc/${d.id}`,
          at: new Date(
            Math.max(
              d.createdAt.getTime(),
              d.kycSubmittedAt?.getTime() ?? 0,
              d.documents[0]?.createdAt.getTime() ?? 0,
            ),
          ),
        }));
      },
    };
  }

  /** Open cases raised by someone else. Late ones move to overdueCases(). */
  private newCases(
    actor: AdminActor,
    now: Date,
  ): Queue<Prisma.SupportCaseWhereInput> {
    const where = (extra: Prisma.SupportCaseWhereInput[]) => ({
      AND: [
        {
          status: {
            notIn: [SupportCaseStatus.RESOLVED, SupportCaseStatus.DISMISSED],
          },
          createdById: { not: actor.id },
          OR: [{ slaDueAt: null }, { slaDueAt: { gte: now } }],
        },
        ...extra,
      ],
    });
    return {
      kind: 'case',
      since: (date) => ({ createdAt: { gt: date } }),
      count: (extra) => this.prisma.supportCase.count({ where: where(extra) }),
      find: async (extra, take) => {
        const rows = await this.prisma.supportCase.findMany({
          where: where(extra),
          orderBy: { createdAt: 'desc' },
          take,
          select: {
            id: true,
            title: true,
            type: true,
            createdById: true,
            createdAt: true,
            passenger: { select: { userId: true, fullName: true } },
            driver: { select: { userId: true, fullName: true } },
          },
        });
        return rows.map((c) => {
          const from =
            c.passenger?.userId === c.createdById
              ? `Passenger ${c.passenger.fullName ?? ''}`.trim()
              : c.driver?.userId === c.createdById
                ? `Driver ${c.driver.fullName ?? ''}`.trim()
                : 'Opened by the team';
          return {
            kind: 'case',
            id: c.id,
            title: `${c.type === SupportCaseType.SAFETY ? 'New safety case' : 'New case'}: ${c.title}`,
            detail: `${from} · #CASE-${c.id.slice(-6).toUpperCase()}`,
            href: `/cases?case=${c.id}`,
            at: c.createdAt,
          };
        });
      },
    };
  }

  private overdueCases(
    actor: AdminActor,
    now: Date,
  ): Queue<Prisma.SupportCaseWhereInput> {
    const where = (extra: Prisma.SupportCaseWhereInput[]) => ({
      AND: [
        {
          status: {
            notIn: [SupportCaseStatus.RESOLVED, SupportCaseStatus.DISMISSED],
          },
          slaDueAt: { lt: now },
        },
        ownCasesOnly(actor),
        ...extra,
      ],
    });
    return {
      kind: 'sla',
      since: (date) => ({ slaDueAt: { gt: date } }),
      count: (extra) => this.prisma.supportCase.count({ where: where(extra) }),
      find: async (extra, take) => {
        const rows = await this.prisma.supportCase.findMany({
          where: where(extra),
          orderBy: { slaDueAt: 'desc' },
          take,
          select: { id: true, title: true, slaDueAt: true },
        });
        return rows.map((c) => ({
          kind: 'sla',
          id: c.id,
          title: `Case overdue: ${c.title}`,
          detail: `#CASE-${c.id.slice(-6).toUpperCase()}`,
          href: `/cases?case=${c.id}`,
          at: c.slaDueAt!,
        }));
      },
    };
  }

  private failedPayments(): Queue<Prisma.PaymentWhereInput> {
    const where = (extra: Prisma.PaymentWhereInput[]) => ({
      AND: [{ status: { in: ['failed', 'FAILED'] } }, ...extra],
    });
    return {
      kind: 'payment',
      since: (date) => ({ updatedAt: { gt: date } }),
      count: (extra) => this.reporting.payment.count({ where: where(extra) }),
      find: async (extra, take) => {
        const rows = await this.reporting.payment.findMany({
          where: where(extra),
          orderBy: { updatedAt: 'desc' },
          take,
          select: {
            id: true,
            amount: true,
            currency: true,
            rideId: true,
            updatedAt: true,
            ride: { select: { passenger: { select: { fullName: true } } } },
          },
        });
        return rows.map((p) => ({
          kind: 'payment',
          id: p.id,
          title: `Payment failed: ${p.currency.toUpperCase()} ${Number(p.amount).toFixed(2)}`,
          detail: [p.ride.passenger.fullName, ridePublicCode(p.rideId)]
            .filter(Boolean)
            .join(' · '),
          href: `/payments/${p.id}`,
          at: p.updatedAt,
        }));
      },
    };
  }

  private vipRequests(): Queue<Prisma.PassengerProfileWhereInput> {
    const where = (extra: Prisma.PassengerProfileWhereInput[]) => ({
      AND: [{ isVip: false, vipRequestedAt: { not: null } }, ...extra],
    });
    return {
      kind: 'vip',
      since: (date) => ({ vipRequestedAt: { gt: date } }),
      count: (extra) =>
        this.reporting.passengerProfile.count({ where: where(extra) }),
      find: async (extra, take) => {
        const rows = await this.reporting.passengerProfile.findMany({
          where: where(extra),
          orderBy: { vipRequestedAt: 'desc' },
          take,
          select: {
            id: true,
            fullName: true,
            vipRequestedAt: true,
            user: { select: { email: true } },
          },
        });
        return rows.map((p) => ({
          kind: 'vip',
          id: p.id,
          title: `VIP request: ${p.fullName || p.user.email || 'Passenger'}`,
          detail: 'Waiting for approval',
          href: '/vip',
          at: p.vipRequestedAt!,
        }));
      },
    };
  }

  private ratings(): Queue<Prisma.RatingWhereInput> {
    const where = (extra: Prisma.RatingWhereInput[]) => ({
      AND: [
        { moderationStatus: RatingModerationStatus.PENDING_REVIEW },
        ...extra,
      ],
    });
    return {
      kind: 'rating',
      since: (date) => ({ createdAt: { gt: date } }),
      count: (extra) => this.reporting.rating.count({ where: where(extra) }),
      find: async (extra, take) => {
        const rows = await this.reporting.rating.findMany({
          where: where(extra),
          orderBy: { createdAt: 'desc' },
          take,
          select: {
            id: true,
            stars: true,
            comment: true,
            rideId: true,
            createdAt: true,
          },
        });
        return rows.map((r) => ({
          kind: 'rating',
          id: r.id,
          title: `${r.stars}-star rating to review`,
          detail: r.comment || ridePublicCode(r.rideId),
          href: '/ratings',
          at: r.createdAt,
        }));
      },
    };
  }
}

function dataOf(json: Prisma.JsonValue): Record<string, string | undefined> {
  return json && typeof json === 'object' && !Array.isArray(json)
    ? (json as Record<string, string | undefined>)
    : {};
}
