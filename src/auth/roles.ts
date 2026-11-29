import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { Role } from '../generated/prisma/enums';
import type { AuthUser } from './auth.types';

const ROLES_KEY = 'roles';

// `@Roles('ADMIN')` only attaches a label to the route; RolesGuard reads it.
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);

// Use after JwtAuthGuard: `@UseGuards(JwtAuthGuard, RolesGuard)`.
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) return true;
    const { user } = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    if (!user || !required.includes(user.role)) throw new ForbiddenException('Admins only');
    return true;
  }
}
