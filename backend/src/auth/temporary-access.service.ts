import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserRole } from '@prisma/client';
import { createHash, randomBytes, randomInt } from 'crypto';
import { EmailService } from '../email/email.service';
import { PrismaService } from '../prisma/prisma.service';
import { PasswordService } from './password.service';
import { TokensService } from './tokens.service';

/** Addresses on this domain are never real mailboxes. They only name a grant. */
export const TEMPORARY_LOGIN_DOMAIN = '@temp.can-rides.ca';

const DURATIONS_MINUTES = [15, 30, 60, 240, 1440];
/** No look-alike characters: the password is typed on a phone. */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

function randomCode(length: number) {
  return Array.from(
    { length },
    () => ALPHABET[randomInt(ALPHABET.length)],
  ).join('');
}

type Meta = { ip?: string; userAgent?: string };

@Injectable()
export class TemporaryAccessService {
  private readonly logger = new Logger(TemporaryAccessService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokensService,
    private readonly email: EmailService,
    private readonly config: ConfigService,
  ) {}

  private async assertSuperAdmin(adminId: string) {
    const actor = await this.prisma.user.findUnique({
      where: { id: adminId },
      select: { role: true, adminRole: { select: { slug: true } } },
    });
    if (
      actor?.role !== UserRole.SUPER_ADMIN &&
      actor?.adminRole?.slug !== 'super-admin'
    ) {
      throw new ForbiddenException(
        'Only a Super Admin can manage temporary access',
      );
    }
  }

  private audit(
    actorId: string,
    action: string,
    targetUserId: string,
    meta: Record<string, string | boolean | number>,
    reason?: string,
    ip?: string,
  ) {
    return this.prisma.auditLog.create({
      data: {
        actorId,
        action,
        resource: 'User',
        resourceId: targetUserId,
        meta,
        reason,
        ip,
      },
    });
  }

  async create(
    adminId: string,
    targetUserId: string,
    dto: {
      reason?: string;
      appRole?: string;
      readOnly?: boolean;
      expiresInMinutes?: number;
    },
    meta?: Meta,
  ) {
    await this.assertSuperAdmin(adminId);
    const reason = dto.reason?.trim() ?? '';
    if (reason.length < 8) {
      throw new BadRequestException('Reason required (min 8 characters)');
    }
    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      include: { passengerProfile: true, driverProfile: true },
    });
    if (!target) throw new NotFoundException('User not found');
    if (
      target.role !== UserRole.PASSENGER &&
      target.role !== UserRole.DRIVER
    ) {
      throw new ForbiddenException(
        'Temporary access is only for passengers and drivers',
      );
    }
    if (target.isSuspended || target.archivedAt) {
      throw new ForbiddenException('Account is suspended or archived');
    }
    const appRole =
      dto.appRole === UserRole.DRIVER
        ? UserRole.DRIVER
        : dto.appRole === UserRole.PASSENGER
          ? UserRole.PASSENGER
          : target.role;
    const profile =
      appRole === UserRole.DRIVER
        ? target.driverProfile
        : target.passengerProfile;
    if (!profile) {
      throw new BadRequestException(
        `This user has no ${appRole.toLowerCase()} profile`,
      );
    }

    const minutes = DURATIONS_MINUTES.includes(Number(dto.expiresInMinutes))
      ? Number(dto.expiresInMinutes)
      : 30;
    const expiresAt = new Date(Date.now() + minutes * 60_000);
    const readOnly = dto.readOnly !== false;
    const loginEmail = `temp-${randomCode(6)}${TEMPORARY_LOGIN_DOMAIN}`;
    const password = `${randomCode(4)}-${randomCode(4)}-${randomCode(4)}`;

    // The app session reuses impersonation: checked on every request.
    // Its own token is never handed out, so it cannot be consumed by link.
    const impersonation = await this.prisma.impersonationSession.create({
      data: {
        adminId,
        targetUserId,
        reason: `TEMP_ACCESS:${reason}`,
        readOnly,
        tokenHash: createHash('sha256').update(randomBytes(32)).digest('hex'),
        expiresAt,
        ip: meta?.ip,
      },
    });
    const grant = await this.prisma.temporaryAccess.create({
      data: {
        targetUserId,
        adminId,
        appRole,
        loginEmail,
        passwordHash: await this.passwords.hash(password),
        reason,
        impersonationSessionId: impersonation.id,
        readOnly,
        expiresAt,
      },
    });
    await this.audit(
      adminId,
      'TEMP_ACCESS_CREATED',
      targetUserId,
      { grantId: grant.id, appRole, readOnly, minutes },
      reason,
      meta?.ip,
    );
    const userNotified = this.notifyUser(target.email, readOnly, minutes);

    return {
      id: grant.id,
      loginEmail,
      password,
      appRole,
      readOnly,
      expiresAt: expiresAt.toISOString(),
      userNotified,
    };
  }

  /** Returns false when no notice can be sent. */
  private notifyUser(
    to: string | null,
    readOnly: boolean,
    minutes: number,
  ): boolean {
    if (!to || !this.config.get<boolean>('email.enabled')) return false;
    const duration =
      minutes < 60 ? `${minutes} minutes` : `${minutes / 60} hour(s)`;
    void this.email
      .sendEmail(
        to,
        'Can-Ride support has temporary access to your account',
        `<p>A Can-Ride support administrator was given temporary ${
          readOnly ? 'view-only ' : ''
        }access to your account for up to ${duration}.</p>` +
          '<p>Your password has not changed. If you did not expect this, please contact support.</p>',
      )
      .catch((err: Error) =>
        this.logger.warn(`Temporary access notice failed: ${err.message}`),
      );
    return true;
  }

  async list(adminId: string, targetUserId: string) {
    await this.assertSuperAdmin(adminId);
    const grants = await this.prisma.temporaryAccess.findMany({
      where: { targetUserId },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    return grants.map((g) => ({
      id: g.id,
      loginEmail: g.loginEmail,
      appRole: g.appRole,
      readOnly: g.readOnly,
      reason: g.reason,
      expiresAt: g.expiresAt.toISOString(),
      lastUsedAt: g.lastUsedAt?.toISOString() ?? null,
      status: g.revokedAt
        ? 'REVOKED'
        : g.expiresAt.getTime() < Date.now()
          ? 'EXPIRED'
          : 'ACTIVE',
    }));
  }

  async revoke(adminId: string, grantId: string, meta?: Meta) {
    await this.assertSuperAdmin(adminId);
    const grant = await this.prisma.temporaryAccess.findUnique({
      where: { id: grantId },
    });
    if (!grant) throw new NotFoundException('Temporary access not found');
    if (!grant.revokedAt) {
      const now = new Date();
      await this.prisma.temporaryAccess.update({
        where: { id: grant.id },
        data: { revokedAt: now },
      });
      await this.prisma.impersonationSession.update({
        where: { id: grant.impersonationSessionId },
        data: { revokedAt: now },
      });
      await this.audit(
        adminId,
        'TEMP_ACCESS_REVOKED',
        grant.targetUserId,
        { grantId: grant.id },
        undefined,
        meta?.ip,
      );
    }
    return { id: grant.id, status: 'REVOKED' };
  }

  /**
   * Sign-in with temporary credentials. Returns null for any other email so
   * normal sign-in carries on unchanged.
   */
  async login(
    dto: { email?: string; password: string; role?: string },
    meta?: Meta,
  ) {
    const loginEmail = dto.email?.trim().toLowerCase() ?? '';
    if (!loginEmail.endsWith(TEMPORARY_LOGIN_DOMAIN)) return null;
    const grant = await this.prisma.temporaryAccess.findUnique({
      where: { loginEmail },
      include: {
        targetUser: {
          include: { passengerProfile: true, driverProfile: true },
        },
      },
    });
    if (!grant) return null;

    const valid =
      !grant.revokedAt &&
      grant.expiresAt.getTime() > Date.now() &&
      (await this.passwords.verify(grant.passwordHash, dto.password));
    if (!valid) throw new UnauthorizedException('Invalid credentials');
    const user = grant.targetUser;
    if (user.isSuspended || user.archivedAt) {
      throw new ForbiddenException('Account suspended');
    }
    if (dto.role && dto.role !== grant.appRole) {
      throw new ForbiddenException(
        `These temporary details are for the ${grant.appRole.toLowerCase()} app`,
      );
    }

    const tokens = await this.tokens.issueImpersonationAccess({
      targetUserId: user.id,
      targetRole: grant.appRole,
      adminId: grant.adminId,
      impersonationSessionId: grant.impersonationSessionId,
      readOnly: grant.readOnly,
      expiresAt: grant.expiresAt,
      temporary: true,
      userAgent: meta?.userAgent,
      ip: meta?.ip,
    });
    await this.prisma.temporaryAccess.update({
      where: { id: grant.id },
      data: { lastUsedAt: new Date() },
    });
    await this.audit(
      grant.adminId,
      'TEMP_ACCESS_LOGIN',
      user.id,
      { grantId: grant.id },
      undefined,
      meta?.ip,
    );

    return {
      user,
      appRole: grant.appRole,
      // The apps expect a refresh token. This one is stored nowhere, so
      // refreshing fails and the session ends with the grant.
      tokens: {
        ...tokens,
        refreshToken: randomBytes(48).toString('base64url'),
      },
    };
  }
}
