import {
  Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { canAccessFacility, requireFacility } from '../common/facility-scope';
import { isUnique } from '../common/http';
import { PERMISSIONS } from '../common/permissions';
import { QueryBoolean } from '../common/query-transforms';
import { PageQuery, pageArgs, resolveTenantScope } from '../common/tenant-scope';
import { PrismaService } from '../prisma/prisma.service';
import { ScanShareService } from './scan-share.service';
import { AbdmSettings } from './settings';

class FacilityLinkDto {
  @Matches(/^[A-Za-z0-9_-]{3,40}$/, { message: 'hipId must be the facility id issued by the Health Facility Registry' }) hipId: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class CounterDto {
  @IsUUID() facilityId: string;
  @Matches(/^[A-Za-z0-9]{1,20}$/, { message: 'code must be 1 to 20 letters or digits' }) code: string;
  @IsString() @MinLength(2) @MaxLength(60) name: string;
}

class CounterStateDto {
  @IsBoolean() isActive: boolean;
}

class TenantQuery {
  @IsOptional() @IsUUID() tenantId?: string;
}

class ShareListQuery extends PageQuery {
  @IsUUID() facilityId: string;
  @IsOptional() @QueryBoolean() @IsBoolean() open?: boolean;
}

class ResolveDto {
  /** Existing patient to use; omit to register a new one. */
  @IsOptional() @IsUUID() patientId?: string;
}

@ApiTags('scan-share')
@ApiBearerAuth()
@Controller({ path: 'abdm', version: '1' })
export class ScanShareController {
  constructor(
    private readonly shares: ScanShareService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: AbdmSettings,
  ) {}

  /** Facilities with their ABDM mapping, counters and counter QR links. */
  @Get('scan-share/config')
  async config(@Query() q: TenantQuery, @CurrentUser() user: AuthUser) {
    const allowed = [PERMISSIONS.ABDM_FACILITY_LINK, PERMISSIONS.ABDM_COUNTER_MANAGE, PERMISSIONS.SCANSHARE_MANAGE];
    if (!allowed.some((p) => user.permissions.includes(p))) throw new ForbiddenException('Insufficient permissions');
    const tenantId = resolveTenantScope(user, q.tenantId);
    const facilities = (await this.prisma.facility.findMany({ where: { tenantId, deletedAt: null, isActive: true }, orderBy: { name: 'asc' } }))
      .filter((f) => !user.tenantId || canAccessFacility(user, f.id));
    const ids = facilities.map((f) => f.id);
    const [links, counters] = await Promise.all([
      this.prisma.abdmFacility.findMany({ where: { facilityId: { in: ids } } }),
      this.prisma.abdmCounter.findMany({ where: { facilityId: { in: ids } }, orderBy: { code: 'asc' } }),
    ]);
    return {
      mode: this.settings.mode,
      simulated: this.settings.mode === 'mock',
      disabledReason: this.settings.disabledReason ?? null,
      /** NHA's pages give no production address for the counter QR, so it must be configured there. */
      qrUnavailableReason: this.settings.phrShareUrl ? null : 'ABDM_PHR_SHARE_URL is not configured, so counter QR codes cannot be built',
      facilities: facilities.map((f) => {
        const link = links.find((l) => l.facilityId === f.id);
        return {
          id: f.id, name: f.name, hipId: link?.hipId ?? null, linkActive: link?.isActive ?? false,
          counters: counters.filter((c) => c.facilityId === f.id).map((c) => ({
            id: c.id, code: c.code, name: c.name, isActive: c.isActive,
            qrUrl: link?.isActive && c.isActive && this.settings.phrShareUrl
              ? `${this.settings.phrShareUrl}?hip-id=${encodeURIComponent(link.hipId)}&counter-id=${encodeURIComponent(c.code)}`
              : null,
          })),
        };
      }),
    };
  }

  @Put('facilities/:facilityId')
  @RequirePermissions(PERMISSIONS.ABDM_FACILITY_LINK)
  async linkFacility(
    @Param('facilityId', ParseUUIDPipe) facilityId: string, @Body() dto: FacilityLinkDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta,
  ) {
    if (user.tenantId) throw new ForbiddenException('Facility mapping is managed by the platform');
    const facility = await this.prisma.facility.findFirst({ where: { id: facilityId, deletedAt: null } });
    if (!facility) throw new NotFoundException('Facility not found');
    const data = { hipId: dto.hipId, isActive: dto.isActive ?? true, configuredBy: user.id };
    try {
      const link = await this.prisma.abdmFacility.upsert({
        where: { facilityId }, create: { tenantId: facility.tenantId, facilityId, ...data }, update: data,
      });
      await this.audit.record(
        { action: 'abdm.facility.link', resourceType: 'Facility', resourceId: facilityId, tenantId: facility.tenantId, userId: user.id, metadata: { hipId: dto.hipId } },
        meta,
      );
      return { facilityId, hipId: link.hipId, isActive: link.isActive };
    } catch (e) {
      if (isUnique(e)) throw new ConflictException('This facility id is already mapped to another facility');
      throw e;
    }
  }

  @Post('counters')
  @RequirePermissions(PERMISSIONS.ABDM_COUNTER_MANAGE)
  async createCounter(@Body() dto: CounterDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const facility = await requireFacility(this.prisma, user, dto.facilityId);
    try {
      const counter = await this.prisma.abdmCounter.create({
        data: { tenantId: facility.tenantId, facilityId: facility.id, code: dto.code, name: dto.name.trim() },
      });
      await this.audit.record({ action: 'abdm.counter.create', resourceType: 'AbdmCounter', resourceId: counter.id, tenantId: facility.tenantId, userId: user.id }, meta);
      return counter;
    } catch (e) {
      if (isUnique(e)) throw new ConflictException('This counter code already exists at the facility');
      throw e;
    }
  }

  @Put('counters/:id')
  @RequirePermissions(PERMISSIONS.ABDM_COUNTER_MANAGE)
  async setCounter(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CounterStateDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const counter = await this.prisma.abdmCounter.findFirst({ where: { id, tenantId: user.tenantId ?? undefined } });
    if (!counter) throw new NotFoundException('Counter not found');
    await requireFacility(this.prisma, user, counter.facilityId);
    await this.audit.record({ action: 'abdm.counter.update', resourceType: 'AbdmCounter', resourceId: id, tenantId: counter.tenantId, userId: user.id }, meta);
    return this.prisma.abdmCounter.update({ where: { id }, data: { isActive: dto.isActive } });
  }

  /** Metadata only. Hospital admins see their own hospital; the platform sees everything. */
  @Get('logs')
  async logs(@Query() q: PageQuery, @CurrentUser() user: AuthUser) {
    if (!user.permissions.includes(PERMISSIONS.ABDM_FACILITY_LINK) && !user.permissions.includes(PERMISSIONS.ABDM_COUNTER_MANAGE)) {
      throw new ForbiddenException('Insufficient permissions');
    }
    const where = user.tenantId ? { tenantId: user.tenantId } : {};
    const [items, total] = await Promise.all([
      this.prisma.abdmLog.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(q) }),
      this.prisma.abdmLog.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  @Get('scan-share/requests')
  @RequirePermissions(PERMISSIONS.SCANSHARE_MANAGE)
  list(@Query() q: ShareListQuery, @CurrentUser() user: AuthUser) {
    return this.shares.list(user, q);
  }

  @Get('scan-share/requests/:id')
  @RequirePermissions(PERMISSIONS.SCANSHARE_MANAGE)
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.shares.get(user, id);
  }

  @Post('scan-share/requests/:id/resolve')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SCANSHARE_MANAGE)
  resolve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolveDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.shares.resolve(user, meta, id, dto.patientId);
  }

  @Post('scan-share/requests/:id/review')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SCANSHARE_MANAGE)
  review(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.shares.review(user, meta, id);
  }

  @Post('scan-share/requests/:id/close')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SCANSHARE_MANAGE)
  close(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.shares.close(user, meta, id);
  }

  @Post('scan-share/requests/:id/retry-ack')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.SCANSHARE_MANAGE)
  retry(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.shares.retryAcknowledgement(user, meta, id);
  }
}
