import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, SupportCaseStatus, UserRole } from '@prisma/client';
import { writeAudit } from '../admin/admin.util';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';

export type SupportChatRole = 'DRIVER' | 'PASSENGER';

/**
 * Released apps open any chat as /rides/:id/chat. These two ids stand in for a
 * ride there and always mean the signed-in user's own chat with support.
 */
const CHAT_ID: Record<SupportChatRole, string> = {
  DRIVER: 'support-driver',
  PASSENGER: 'support-passenger',
};

export function supportChatRole(rideId: string): SupportChatRole | null {
  if (rideId === CHAT_ID.DRIVER) return 'DRIVER';
  return rideId === CHAT_ID.PASSENGER ? 'PASSENGER' : null;
}

const MAX_BODY = 2000;
/** The apps reload an open chat every 4 seconds. */
const VIEWING_MS = 12_000;
const LIST_SIZE = 100;

const PERSON_SELECT = {
  id: true,
  email: true,
  phoneE164: true,
  isSuspended: true,
  passengerProfile: { select: { fullName: true } },
  driverProfile: { select: { fullName: true, drivingEnabled: true } },
} satisfies Prisma.UserSelect;
type PersonRow = Prisma.UserGetPayload<{ select: typeof PERSON_SELECT }>;

function toPerson(user: PersonRow, role: SupportChatRole) {
  const profile =
    role === 'DRIVER' ? user.driverProfile : user.passengerProfile;
  return {
    userId: user.id,
    role,
    name: profile?.fullName || user.email || user.phoneE164 || 'Unnamed',
    email: user.email,
    phone: user.phoneE164,
    suspended: user.isSuspended,
    /** Drivers only: the app hides alerts from drivers who are offline. */
    online:
      role === 'DRIVER' ? Boolean(user.driverProfile?.drivingEnabled) : null,
  };
}

function matches(q: string): Prisma.UserWhereInput {
  const contains = { contains: q, mode: 'insensitive' as const };
  return {
    OR: [
      { email: contains },
      { phoneE164: { contains: q } },
      { passengerProfile: { is: { fullName: contains } } },
      { driverProfile: { is: { fullName: contains } } },
    ],
  };
}

/** Private conversation between one passenger or driver and the support team. */
@Injectable()
export class SupportChatService {
  private readonly logger = new Logger(SupportChatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  // ---------- Passenger / driver ----------

  /** Same shape as a ride chat, which is what the apps expect. */
  async thread(userId: string, role: SupportChatRole) {
    await this.person(userId, role, true);
    const chat = await this.prisma.supportChat.findUnique({
      where: { userId_role: { userId, role } },
      include: { messages: { orderBy: { createdAt: 'desc' }, take: 200 } },
    });
    if (chat) {
      await this.prisma.supportChat.update({
        where: { id: chat.id },
        data: { seenAt: new Date() },
      });
    }
    return {
      id: chat?.id ?? CHAT_ID[role],
      rideId: CHAT_ID[role],
      messages: (chat?.messages ?? []).reverse().map((m) => ({
        id: m.id,
        senderId: m.senderId,
        senderRole: m.fromSupport ? 'SUPPORT' : role,
        body: m.body,
        createdAt: m.createdAt,
      })),
      passengerUserId: role === 'PASSENGER' ? userId : null,
      driverUserId: role === 'DRIVER' ? userId : null,
      rideStatus: null,
      isLocked: false,
      lockReason: null,
    };
  }

  async send(userId: string, role: SupportChatRole, rawBody: string) {
    await this.person(userId, role, true);
    const { message } = await this.add(userId, role, userId, rawBody);
    await this.logToCase(userId, role, message);
    return { ...message, senderRole: role };
  }

  // ---------- Support team ----------

  async list(filter: {
    role?: SupportChatRole;
    waiting?: boolean;
    q?: string;
  }) {
    const q = filter.q?.trim();
    const rows = await this.prisma.supportChat.findMany({
      where: {
        role: filter.role,
        ...(filter.waiting ? { waitingSince: { not: null } } : {}),
        ...(q ? { user: matches(q) } : {}),
      },
      orderBy: { lastMessageAt: 'desc' },
      take: LIST_SIZE,
      include: {
        user: { select: PERSON_SELECT },
        messages: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    return rows.map((c) => ({
      id: c.id,
      person: toPerson(c.user, c.role as SupportChatRole),
      waitingSince: c.waitingSince,
      lastMessageAt: c.lastMessageAt,
      lastMessage: c.messages[0]?.body ?? '',
      lastFromSupport: c.messages[0]?.fromSupport ?? false,
    }));
  }

  /** Who a new conversation can be started with: matches, or the newest. */
  async people(q: string, role?: SupportChatRole) {
    const query = q.trim();
    if (query.length === 1) return [];
    const users = await this.prisma.user.findMany({
      where: {
        AND: [
          query ? matches(query) : { isSuspended: false },
          { archivedAt: null },
          {
            OR: [
              ...(role === 'DRIVER'
                ? []
                : [{ passengerProfile: { isNot: null } }]),
              ...(role === 'PASSENGER'
                ? []
                : [{ driverProfile: { isNot: null } }]),
            ],
          },
        ],
      },
      select: PERSON_SELECT,
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    return users.flatMap((u) => [
      ...(u.driverProfile && role !== 'PASSENGER'
        ? [toPerson(u, 'DRIVER')]
        : []),
      ...(u.passengerProfile && role !== 'DRIVER'
        ? [toPerson(u, 'PASSENGER')]
        : []),
    ]);
  }

  async conversation(userId: string, role: SupportChatRole) {
    const person = await this.person(userId, role);
    const chat = await this.prisma.supportChat.findUnique({
      where: { userId_role: { userId, role } },
      include: { messages: { orderBy: { createdAt: 'desc' }, take: 500 } },
    });
    const messages = (chat?.messages ?? []).reverse();
    const agents = await this.prisma.user.findMany({
      where: {
        id: {
          in: [
            ...new Set(
              messages.filter((m) => m.fromSupport).map((m) => m.senderId),
            ),
          ],
        },
      },
      select: { id: true, email: true, adminName: true },
    });
    const nameOf = new Map(agents.map((a) => [a.id, a.adminName || a.email]));
    return {
      id: chat?.id ?? null,
      person,
      waitingSince: chat?.waitingSince ?? null,
      seenAt: chat?.seenAt ?? null,
      messages: messages.map((m) => ({
        id: m.id,
        fromSupport: m.fromSupport,
        senderName: m.fromSupport
          ? (nameOf.get(m.senderId) ?? 'Support')
          : person.name,
        body: m.body,
        createdAt: m.createdAt,
      })),
    };
  }

  async reply(
    adminId: string,
    userId: string,
    role: SupportChatRole,
    rawBody: string,
    { inCaseHistory = true } = {},
  ) {
    await this.person(userId, role);
    const { message, chat } = await this.add(userId, role, adminId, rawBody);
    if (inCaseHistory) await this.logToCase(userId, role, message);
    await writeAudit(this.prisma, {
      actorId: adminId,
      action: 'support_chat.send',
      resource: 'SupportChat',
      resourceId: chat.id,
      meta: { userId, role },
    });
    // The driver app opens a new screen for every chat alert, so do not send
    // one to somebody who already has this chat open.
    if (chat.seenAt && Date.now() - chat.seenAt.getTime() < VIEWING_MS) {
      return { id: message.id, alert: 'viewing' as const };
    }
    const body = message.body;
    const result = await this.notifications
      .sendToUser({
        userId,
        title: 'Can-Ride Support',
        body: body.length > 120 ? `${body.slice(0, 117)}…` : body,
        templateKey: 'support_chat',
        eventId: `support.chat.${message.id}`,
        targetRole: role,
        data: {
          type: 'chat',
          rideId: CHAT_ID[role],
          messageId: message.id,
          deepLink:
            role === 'DRIVER'
              ? `/chat/${CHAT_ID[role]}`
              : `/ride/${CHAT_ID[role]}/chat`,
        },
      })
      .catch((e: unknown) => {
        this.logger.warn(`Support chat alert failed: ${String(e)}`);
        return { sent: 0 };
      });
    return {
      id: message.id,
      alert: result.sent > 0 ? ('sent' as const) : ('none' as const),
    };
  }

  // ---------- Shared ----------

  private async person(userId: string, role: SupportChatRole, self = false) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: PERSON_SELECT,
    });
    if (
      user &&
      (role === 'DRIVER' ? user.driverProfile : user.passengerProfile)
    )
      return toPerson(user, role);
    throw self
      ? new ForbiddenException('Not a chat participant')
      : new NotFoundException('Passenger or driver not found');
  }

  /**
   * From the moment a driver is asked to explain a complaint until that case
   * closes, their chat with support is part of the case history.
   */
  private async logToCase(
    userId: string,
    role: SupportChatRole,
    message: {
      id: string;
      senderId: string;
      body: string;
      fromSupport: boolean;
    },
  ) {
    if (role !== 'DRIVER') return;
    try {
      const request = await this.prisma.caseEvent.findFirst({
        where: {
          kind: 'EXPLANATION_REQUEST',
          case: {
            driver: { userId },
            status: {
              notIn: [SupportCaseStatus.RESOLVED, SupportCaseStatus.DISMISSED],
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        select: { caseId: true },
      });
      if (!request) return;
      await this.prisma.caseEvent.create({
        data: {
          caseId: request.caseId,
          actorId: message.senderId,
          kind: 'MESSAGE',
          text: message.body,
          data: { fromSupport: message.fromSupport, messageId: message.id },
        },
      });
    } catch (e) {
      // The message itself is saved; never fail it over the case copy.
      this.logger.error(
        `Chat message ${message.id} not added to case: ${String(e)}`,
      );
    }
  }

  private async add(
    userId: string,
    role: SupportChatRole,
    senderId: string,
    rawBody: string,
  ) {
    const body = (rawBody ?? '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .trim();
    if (!body) throw new BadRequestException('Message body required');
    if (body.length > MAX_BODY) {
      throw new BadRequestException(`Message max ${MAX_BODY} characters`);
    }
    const fromSupport = senderId !== userId;
    const now = new Date();
    const state = {
      lastMessageAt: now,
      waitingSince: fromSupport ? null : now,
    };
    const chat = await this.prisma.supportChat.upsert({
      where: { userId_role: { userId, role: role as UserRole } },
      create: { userId, role, ...state },
      update: state,
    });
    const message = await this.prisma.supportChatMessage.create({
      data: { chatId: chat.id, senderId, fromSupport, body, createdAt: now },
    });
    return { chat, message };
  }
}
