import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { randomInt } from 'crypto';
import { PasswordService } from '../auth/password.service';
import { TokensService } from '../auth/tokens.service';
import { PrismaService } from '../prisma/prisma.service';

const ADMIN_ROLES = [UserRole.ADMIN, UserRole.SUPER_ADMIN];
/** No look-alike characters: the password is often read out or retyped. */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';

function temporaryPassword() {
  return Array.from(
    { length: 14 },
    () => ALPHABET[randomInt(ALPHABET.length)],
  ).join('');
}

@Injectable()
export class AdminTeamService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokensService,
  ) {}

  private audit(
    actorId: string,
    action: string,
    targetId: string,
    meta: Prisma.InputJsonObject = {},
  ) {
    return this.prisma.auditLog.create({
      data: {
        actorId,
        action,
        resource: 'User',
        resourceId: targetId,
        meta,
      },
    });
  }

  private async member(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: { adminRole: true },
    });
    if (!user || !ADMIN_ROLES.some((r) => r === user.role)) {
      throw new NotFoundException('Team member not found');
    }
    return user;
  }

  private async role(id: string) {
    const role = await this.prisma.adminRole.findUnique({ where: { id } });
    if (!role) throw new BadRequestException('Choose a role');
    return role;
  }

  private assertNotSelf(actorId: string, targetId: string) {
    if (actorId === targetId) {
      throw new ForbiddenException(
        'Ask another Super Admin to change your own account',
      );
    }
  }

  private async assertNotLastSuperAdmin(targetId: string) {
    const others = await this.prisma.user.count({
      where: {
        role: UserRole.SUPER_ADMIN,
        id: { not: targetId },
        archivedAt: null,
        isSuspended: false,
      },
    });
    if (others === 0) {
      throw new ForbiddenException('At least one active Super Admin is needed');
    }
  }

  /** Signs the member out and ends any access they had handed to themselves. */
  private async endAccess(userId: string) {
    await this.tokens.revokeAllForUser(userId);
    const open = { adminId: userId, revokedAt: null };
    const data = { revokedAt: new Date() };
    await this.prisma.temporaryAccess.updateMany({ where: open, data });
    await this.prisma.userLoginLink.updateMany({ where: open, data });
    await this.prisma.impersonationSession.updateMany({ where: open, data });
  }

  async list() {
    const users = await this.prisma.user.findMany({
      where: { role: { in: ADMIN_ROLES } },
      include: {
        adminRole: true,
        sessions: { orderBy: { lastSeenAt: 'desc' }, take: 1 },
      },
      orderBy: { createdAt: 'asc' },
    });
    return users.map((u) => ({
      id: u.id,
      name: u.adminName,
      email: u.email,
      role: u.adminRole
        ? { id: u.adminRole.id, name: u.adminRole.name, slug: u.adminRole.slug }
        : null,
      active: !u.archivedAt && !u.isSuspended,
      twoFactor: u.adminTotpEnabled,
      mustChangePassword: u.mustChangePassword,
      lastSeenAt: u.sessions[0]?.lastSeenAt ?? null,
    }));
  }

  async create(
    actorId: string,
    dto: { name: string; email: string; roleId: string },
  ) {
    const email = dto.email.trim().toLowerCase();
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Name is required');
    const role = await this.role(dto.roleId);
    const existing = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });
    if (existing) {
      throw new ConflictException(
        'This email already has an account. Team members need their own email.',
      );
    }
    const password = temporaryPassword();
    const user = await this.prisma.user.create({
      data: {
        email,
        adminName: name,
        passwordHash: await this.passwords.hash(password),
        role:
          role.slug === 'super-admin' ? UserRole.SUPER_ADMIN : UserRole.ADMIN,
        adminRoleId: role.id,
        mustChangePassword: true,
      },
    });
    await this.audit(actorId, 'TEAM_MEMBER_ADDED', user.id, {
      email,
      role: role.slug,
    });
    return { id: user.id, email, password };
  }

  async setRole(actorId: string, id: string, roleId: string) {
    this.assertNotSelf(actorId, id);
    const user = await this.member(id);
    const role = await this.role(roleId);
    const isSuper = role.slug === 'super-admin';
    if (user.role === UserRole.SUPER_ADMIN && !isSuper) {
      await this.assertNotLastSuperAdmin(id);
    }
    await this.prisma.user.update({
      where: { id },
      data: {
        adminRoleId: role.id,
        role: isSuper ? UserRole.SUPER_ADMIN : UserRole.ADMIN,
      },
    });
    // The session remembers the old account type, so make them sign in again.
    await this.endAccess(id);
    await this.audit(actorId, 'TEAM_ROLE_CHANGED', id, {
      from: user.adminRole?.slug ?? null,
      to: role.slug,
    });
    return { ok: true };
  }

  async setActive(actorId: string, id: string, active: boolean) {
    this.assertNotSelf(actorId, id);
    const user = await this.member(id);
    if (!active && user.role === UserRole.SUPER_ADMIN) {
      await this.assertNotLastSuperAdmin(id);
    }
    await this.prisma.user.update({
      where: { id },
      data: {
        isSuspended: !active,
        archivedAt: active ? null : new Date(),
      },
    });
    if (!active) await this.endAccess(id);
    await this.audit(
      actorId,
      active ? 'TEAM_MEMBER_REACTIVATED' : 'TEAM_MEMBER_DEACTIVATED',
      id,
    );
    return { ok: true };
  }

  async resetPassword(actorId: string, id: string) {
    this.assertNotSelf(actorId, id);
    const user = await this.member(id);
    const password = temporaryPassword();
    await this.prisma.user.update({
      where: { id },
      data: {
        passwordHash: await this.passwords.hash(password),
        mustChangePassword: true,
      },
    });
    await this.endAccess(id);
    await this.audit(actorId, 'TEAM_PASSWORD_RESET', id);
    return { id, email: user.email, password };
  }

  async resetTwoFactor(actorId: string, id: string) {
    this.assertNotSelf(actorId, id);
    await this.member(id);
    await this.prisma.user.update({
      where: { id },
      data: { adminTotpEnabled: false, adminTotpSecret: null },
    });
    await this.endAccess(id);
    await this.audit(actorId, 'TEAM_2FA_RESET', id);
    return { ok: true };
  }

  async signOut(actorId: string, id: string) {
    this.assertNotSelf(actorId, id);
    await this.member(id);
    await this.tokens.revokeAllForUser(id);
    await this.audit(actorId, 'TEAM_SIGNED_OUT', id);
    return { ok: true };
  }
}
