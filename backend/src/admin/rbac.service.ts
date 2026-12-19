import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PERMISSIONS, ROLE_SEEDS, type Permission } from '../auth/permissions';

@Injectable()
export class AdminRbacService implements OnModuleInit {
  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    if (!(await this.prisma.isReady())) return;
    await this.ensureRoles();
    await this.ensureFlagsAndTemplates();
  }

  async ensureRoles() {
    for (const seed of ROLE_SEEDS) {
      const role = await this.prisma.adminRole.upsert({
        where: { slug: seed.slug },
        create: {
          slug: seed.slug,
          name: seed.name,
          description: seed.description,
          isSystem: true,
        },
        update: { name: seed.name, description: seed.description },
      });
      // Only permissions never applied before are added, so what a Super Admin
      // switched off stays off. Super Admin always holds everything.
      const applied = new Set(
        seed.slug === 'super-admin' ? [] : (role.seededPermissions ?? []),
      );
      const fresh = seed.permissions.filter((p) => !applied.has(p));
      if (fresh.length) {
        await this.prisma.adminRolePermission.createMany({
          data: fresh.map((permission) => ({ roleId: role.id, permission })),
          skipDuplicates: true,
        });
      }
      await this.prisma.adminRole.update({
        where: { id: role.id },
        data: { seededPermissions: [...seed.permissions] },
      });
    }
    await this.alignAdminAccounts();
  }

  /** Keeps each admin's account type in step with the role assigned to them. */
  private async alignAdminAccounts() {
    const superRole = await this.prisma.adminRole.findUnique({
      where: { slug: 'super-admin' },
    });
    if (!superRole) return;

    await this.prisma.user.updateMany({
      where: { role: UserRole.SUPER_ADMIN, adminRoleId: null },
      data: { adminRoleId: superRole.id },
    });
    const supers = await this.prisma.user.count({
      where: { role: UserRole.SUPER_ADMIN, adminRoleId: superRole.id },
    });
    if (supers === 0) {
      // First boot: whoever is already an admin owns the portal.
      await this.prisma.user.updateMany({
        where: { role: UserRole.ADMIN, adminRoleId: null },
        data: { adminRoleId: superRole.id, role: UserRole.SUPER_ADMIN },
      });
      return;
    }
    // Someone moved to another role must lose the Super Admin bypass.
    await this.prisma.user.updateMany({
      where: {
        role: UserRole.SUPER_ADMIN,
        adminRoleId: { not: superRole.id },
      },
      data: { role: UserRole.ADMIN },
    });
    await this.prisma.user.updateMany({
      where: { role: UserRole.ADMIN, adminRoleId: superRole.id },
      data: { role: UserRole.SUPER_ADMIN },
    });
  }

  async ensureFlagsAndTemplates() {
    const flags = [
      { key: 'vip_enabled', enabled: true, description: 'VIP passenger perks' },
      {
        key: 'referrals_enabled',
        enabled: true,
        description: 'Referral credits',
      },
      {
        key: 'experiences_enabled',
        enabled: true,
        description: 'Experiences catalog',
      },
      {
        key: 'analytics_demo',
        enabled: false,
        description: 'Allow labeled demo analytics when requested',
      },
    ];
    for (const f of flags) {
      await this.prisma.featureFlag.upsert({
        where: { key: f.key },
        create: f,
        update: {},
      });
    }
    const templates = [
      {
        key: 'ride_booked',
        channel: 'push',
        title: 'Ride booked',
        body: 'Your CAN-RIDE transfer is confirmed.',
      },
      {
        key: 'driver_en_route',
        channel: 'push',
        title: 'Driver on the way',
        body: 'Your driver is en route to pickup.',
      },
      {
        key: 'promo_blast',
        channel: 'push',
        title: 'CAN-RIDE offer',
        body: 'A new promo is available in the app.',
      },
    ];
    for (const t of templates) {
      await this.prisma.notificationTemplate.upsert({
        where: { key: t.key },
        create: t,
        update: {},
      });
    }
  }

  catalog() {
    return { permissions: PERMISSIONS, roles: ROLE_SEEDS.map((r) => r.slug) };
  }

  listRoles() {
    return this.prisma.adminRole.findMany({
      include: { permissions: true, _count: { select: { users: true } } },
      orderBy: { name: 'asc' },
    });
  }

  async setRolePermissions(
    actorId: string,
    roleId: string,
    permissions: string[],
  ) {
    const role = await this.prisma.adminRole.findUnique({
      where: { id: roleId },
      include: { permissions: true },
    });
    if (!role) throw new NotFoundException('Role not found');
    if (role.slug === 'super-admin') {
      throw new ForbiddenException('The Super Admin role cannot be changed');
    }
    // Managing the team stays with Super Admins.
    const next = [...new Set(permissions)].filter(
      (p): p is Permission =>
        (PERMISSIONS as readonly string[]).includes(p) && p !== 'roles.manage',
    );
    await this.prisma.adminRolePermission.deleteMany({ where: { roleId } });
    if (next.length) {
      await this.prisma.adminRolePermission.createMany({
        data: next.map((permission) => ({ roleId, permission })),
      });
    }
    await this.prisma.auditLog.create({
      data: {
        actorId,
        action: 'ROLE_PERMISSIONS_CHANGED',
        resource: 'AdminRole',
        resourceId: roleId,
        before: { permissions: role.permissions.map((p) => p.permission) },
        after: { permissions: next },
      },
    });
    return this.prisma.adminRole.findUnique({
      where: { id: roleId },
      include: { permissions: true },
    });
  }
}
