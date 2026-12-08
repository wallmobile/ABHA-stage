import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDate, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { CurrentUser, RequirePermissions, type AuthUser } from '../common/auth.types';
import { PERMISSIONS } from '../common/permissions';
import { PageQuery, pageArgs } from '../common/tenant-scope';
import { PrismaService } from '../prisma/prisma.service';

class AuditQuery extends PageQuery {
  @IsOptional() @IsString() @MaxLength(80) action?: string;
  @IsOptional() @IsString() @MaxLength(80) resourceType?: string;
  @IsOptional() @IsUUID() userId?: string;
  @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @IsOptional() @Type(() => Date) @IsDate() to?: Date;
  /** Platform users only; tenant users are always pinned to their own tenant. */
  @IsOptional() @IsUUID() tenantId?: string;
}

@ApiTags('audit')
@ApiBearerAuth()
@Controller({ path: 'audit-logs', version: '1' })
export class AuditController {
  constructor(private readonly prisma: PrismaService) {}

  /** Read-only. Rows are written by the backend only; metadata and IPs are intentionally not returned. */
  @Get()
  @RequirePermissions(PERMISSIONS.AUDIT_READ)
  async list(@Query() q: AuditQuery, @CurrentUser() user: AuthUser) {
    const where = {
      // A tenant user can never read outside their own tenant, whatever tenantId they send.
      ...(user.tenantId ? { tenantId: user.tenantId } : q.tenantId ? { tenantId: q.tenantId } : {}),
      ...(q.action ? { action: { startsWith: q.action } } : {}),
      ...(q.resourceType ? { resourceType: q.resourceType } : {}),
      ...(q.userId ? { userId: q.userId } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...pageArgs(q),
        select: {
          id: true, action: true, resourceType: true, resourceId: true, correlationId: true, createdAt: true,
          user: { select: { fullName: true, email: true } },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }
}
