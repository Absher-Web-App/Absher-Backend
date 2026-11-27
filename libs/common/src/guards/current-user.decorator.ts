import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { UserRole } from './roles.decorator.js';

export interface JwtPayload {
  sub: string;
  email: string;
  role: UserRole;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): JwtPayload => {
    const req = ctx.switchToHttp().getRequest<{ user: JwtPayload }>();
    return req.user;
  },
);
