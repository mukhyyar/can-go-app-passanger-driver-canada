import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthUser } from '../decorators/current-user.decorator';

/** Blocked even as a read: it opens the driver's Stripe account. */
const BLOCKED_ALWAYS = [/\/driver\/me\/stripe\/dashboard-link$/];

/** Blocked even with full access. */
const BLOCKED_WRITES = [
  /\/auth\/logout-all$/,
  /\/auth\/sessions\/[^/]+$/,
  /\/auth\/impersonation\/end$/,
  /\/driver\/me\/payment-details$/,
  /\/driver\/me\/stripe\/onboarding$/,
  /\/driver\/me\/wallet\/withdraw$/,
  /\/notifications\/device-tokens$/,
  /\/tracking\/location$/,
];

/** Extra limits for sessions signed in with temporary credentials. */
@Injectable()
export class TemporaryAccessInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<{
      method?: string;
      url?: string;
      originalUrl?: string;
      ip?: string;
      user?: AuthUser;
    }>();
    const user = req.user;
    if (!user?.impersonation?.temporary) return next.handle();

    const method = (req.method ?? 'GET').toUpperCase();
    const path = (req.originalUrl ?? req.url ?? '')
      .split('?')[0]
      .replace(/\/+$/, '')
      .toLowerCase();
    const isRead = ['GET', 'HEAD', 'OPTIONS'].includes(method);
    if (
      BLOCKED_ALWAYS.some((r) => r.test(path)) ||
      (!isRead && BLOCKED_WRITES.some((r) => r.test(path)))
    ) {
      throw new ForbiddenException('Not available with temporary access');
    }
    if (isRead) return next.handle();

    return next.handle().pipe(
      tap(() => {
        void this.prisma.auditLog
          .create({
            data: {
              actorId: user.impersonation?.by,
              action: 'TEMP_ACCESS_WRITE',
              resource: 'User',
              resourceId: user.id,
              meta: { method, path },
              ip: req.ip,
            },
          })
          .catch(() => undefined);
      }),
    );
  }
}
