import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import type { AuthUser } from '../decorators/current-user.decorator';

/** What an admin may still call while finishing account setup. */
const ALLOWED = [
  /\/auth\/me$/,
  /\/auth\/logout(-all)?$/,
  /\/auth\/admin\/change-password$/,
  /\/auth\/admin\/2fa\/(setup|enable)$/,
];

@Injectable()
export class AccountSetupInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<{
      url?: string;
      originalUrl?: string;
      user?: AuthUser;
    }>();
    if (!req.user?.accountSetupRequired) return next.handle();
    const path = (req.originalUrl ?? req.url ?? '')
      .split('?')[0]
      .replace(/\/+$/, '');
    if (ALLOWED.some((r) => r.test(path))) return next.handle();
    throw new ForbiddenException({
      code: 'ACCOUNT_SETUP_REQUIRED',
      message: 'Finish setting up your account under My account',
    });
  }
}
