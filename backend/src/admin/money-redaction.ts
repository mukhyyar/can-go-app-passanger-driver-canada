import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { map, Observable } from 'rxjs';
import type { AuthUser } from '../auth/decorators/current-user.decorator';

const MONEY_KEY =
  /revenue|gmv|commission|earning|spend|gross|^(net|refunds|refundAmount|taxes|tips|discountCost|bookingFee|averageRideValue|avgBidAmount|lifetimeValue|driverShare)$/i;

/** Business money totals are for roles with finance access. */
export function redactMoney(value: unknown, inList = false): unknown {
  if (Array.isArray(value)) {
    return value
      .filter((v) => (v as { unit?: unknown } | null)?.unit !== 'currency')
      .map((v) => redactMoney(v, true));
  }
  if (!value || typeof value !== 'object' || value instanceof Date) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (typeof v === 'number' && MONEY_KEY.test(key)) {
      // Chart points and table rows keep their shape; single figures vanish.
      if (inList) out[key] = null;
      continue;
    }
    out[key] = redactMoney(v, inList);
  }
  return out;
}

@Injectable()
export class MoneyRedactionInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const { user } = context.switchToHttp().getRequest<{ user?: AuthUser }>();
    const perms = user?.permissions ?? [];
    const allowed = ['*', 'analytics.financial', 'finance.view'].some((p) =>
      perms.includes(p),
    );
    return allowed
      ? next.handle()
      : next.handle().pipe(map((d) => redactMoney(d)));
  }
}
