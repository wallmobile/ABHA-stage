import { Controller, ForbiddenException, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { CurrentUser, type AuthUser } from '../common/auth.types';
import { requireFacility } from '../common/facility-scope';
import { PERMISSIONS } from '../common/permissions';
import { PrismaService } from '../prisma/prisma.service';
import { MonitoringService } from './monitoring.service';

class MonitoringQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(720) hours?: number;
  @IsOptional() @IsUUID() facilityId?: string;
  @IsOptional() @IsUUID() tenantId?: string;
}

@ApiTags('abdm')
@ApiBearerAuth()
@Controller({ path: 'abdm', version: '1' })
export class MonitoringController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly monitoring: MonitoringService,
  ) {}

  /**
   * What is happening on the ABDM side, from our own records, over the last N hours (default 24). A hospital sees its
   * own hospital; the platform sees every hospital, or one with ?tenantId. Counts, ages and reasons only: no patient
   * names, identifiers, tokens or record content.
   */
  @Get('monitoring')
  async monitor(@Query() q: MonitoringQueryDto, @CurrentUser() user: AuthUser) {
    const allowed = user.permissions.includes(PERMISSIONS.ABDM_STATUS_READ) || user.permissions.includes(PERMISSIONS.TENANT_READ);
    if (!allowed) throw new ForbiddenException('Insufficient permissions');
    if (q.facilityId && user.tenantId) await requireFacility(this.prisma, user, q.facilityId);
    return this.monitoring.snapshot(user, { hours: q.hours ?? 24, facilityId: q.facilityId, tenantId: user.tenantId ? undefined : q.tenantId });
  }
}
