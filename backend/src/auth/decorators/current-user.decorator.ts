import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export type AuthUser = {
  id: string;
  role: string;
  sessionId?: string;
  email?: string | null;
  permissions?: string[];
  /** Admin who must change their password or set up 2FA first. */
  accountSetupRequired?: boolean;
  impersonation?: {
    enabled: boolean;
    by?: string;
    sessionId?: string;
    temporary?: boolean;
    readOnly: boolean;
    expiresAt?: string;
  };
};

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser => {
    const req = ctx.switchToHttp().getRequest<{ user: AuthUser }>();
    return req.user;
  },
);
