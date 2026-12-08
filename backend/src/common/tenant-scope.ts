import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import type { AuthUser } from './auth.types';

/**
 * Resolves the tenant a request operates on.
 * - Tenant users are always pinned to their own tenant; naming a different one is rejected (IDOR/BOLA guard).
 * - Platform users (no tenant) must name the tenant explicitly.
 */
export function resolveTenantScope(user: AuthUser, requestedTenantId?: string): string {
  if (user.tenantId) {
    if (requestedTenantId && requestedTenantId !== user.tenantId) throw new NotFoundException('Not found');
    return user.tenantId;
  }
  if (!requestedTenantId) throw new ForbiddenException('tenantId is required for platform-level requests');
  return requestedTenantId;
}

export class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize: number = 25;
}

export const pageArgs = (q: PageQuery) => ({ skip: (q.page - 1) * q.pageSize, take: q.pageSize });
