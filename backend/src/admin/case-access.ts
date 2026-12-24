import { UserRole } from '@prisma/client';
import type { AuthUser } from '../auth/decorators/current-user.decorator';
import type { Permission } from '../auth/permissions';

export type AdminActor = Pick<AuthUser, 'id' | 'role' | 'permissions'>;

export function holds(actor: AdminActor, permission: Permission) {
  const perms = actor.permissions ?? [];
  return (
    actor.role === UserRole.SUPER_ADMIN ||
    perms.includes('*') ||
    perms.includes(permission)
  );
}

/** Without cases.view_all, an admin only works on cases assigned to them. */
export function canOpenCase(
  actor: AdminActor,
  row: { assigneeId: string | null },
) {
  return holds(actor, 'cases.view_all') || row.assigneeId === actor.id;
}

/** Same rule for queries. Spread it last so no queue filter can widen it. */
export function ownCasesOnly(actor: AdminActor): { assigneeId?: string } {
  return holds(actor, 'cases.view_all') ? {} : { assigneeId: actor.id };
}
