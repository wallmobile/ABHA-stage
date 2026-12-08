import { SetMetadata, createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { PermissionKey, RoleName } from './permissions';

/** Authenticated principal, rebuilt from the database on every request (never trusted from the token alone). */
export interface AuthUser {
  id: string;
  tenantId: string | null;
  email: string;
  fullName: string;
  roles: RoleName[];
  permissions: PermissionKey[];
  /** Facilities the user is assigned to. HOSPITAL_ADMIN is additionally tenant-wide (see facility-scope). */
  facilityIds: string[];
  sessionFamilyId: string;
}

export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const PERMISSIONS_KEY = 'requiredPermissions';
/** Caller must hold ALL listed permissions. */
export const RequirePermissions = (...p: PermissionKey[]) => SetMetadata(PERMISSIONS_KEY, p);

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest().user;
});

export interface RequestMeta {
  ip?: string;
  correlationId?: string;
  userAgent?: string;
}

export const Meta = createParamDecorator((_: unknown, ctx: ExecutionContext): RequestMeta => {
  const req = ctx.switchToHttp().getRequest();
  return { ip: req.ip, correlationId: req.correlationId, userAgent: req.headers['user-agent'] };
});
