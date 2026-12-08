import { Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { QueryBoolean } from '../common/query-transforms';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { PERMISSIONS } from '../common/permissions';
import { PageQuery, pageArgs, resolveTenantScope } from '../common/tenant-scope';
import { PrismaService } from '../prisma/prisma.service';
import { CreateFacilityDto, UpdateFacilityDto } from './facilities.dto';

class FacilityListQuery extends PageQuery {
  @IsOptional() @IsUUID() tenantId?: string;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @QueryBoolean() @IsBoolean() isActive?: boolean;
}

@ApiTags('facilities')
@ApiBearerAuth()
@Controller({ path: 'facilities', version: '1' })
export class FacilitiesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Post()
  @RequirePermissions(PERMISSIONS.FACILITY_MANAGE)
  async create(@Body() dto: CreateFacilityDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = resolveTenantScope(user, dto.tenantId);
    const tenant = await this.prisma.tenant.findFirst({ where: { id: tenantId, deletedAt: null } });
    if (!tenant) throw new NotFoundException('Not found');
    try {
      const f = await this.prisma.facility.create({
        data: { tenantId, name: dto.name.trim(), code: dto.code, address: dto.address },
      });
      await this.audit.record({ action: 'facility.create', resourceType: 'Facility', resourceId: f.id, tenantId, userId: user.id }, meta);
      return f;
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Facility code already in use');
      throw e;
    }
  }

  @Get()
  @RequirePermissions(PERMISSIONS.FACILITY_READ)
  async list(@Query() q: FacilityListQuery, @CurrentUser() user: AuthUser) {
    const tenantId = resolveTenantScope(user, q.tenantId);
    const where = {
      tenantId,
      deletedAt: null,
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' as const } }, { code: { contains: q.q.toUpperCase() } }] } : {}),
      ...(q.isActive !== undefined ? { isActive: q.isActive } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.facility.findMany({ where, orderBy: { name: 'asc' }, ...pageArgs(q) }),
      this.prisma.facility.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.FACILITY_READ)
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.findScoped(id, user);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.FACILITY_MANAGE)
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateFacilityDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const f = await this.findScoped(id, user);
    const updated = await this.prisma.facility.update({ where: { id: f.id }, data: dto });
    await this.audit.record({ action: 'facility.update', resourceType: 'Facility', resourceId: id, tenantId: f.tenantId, userId: user.id }, meta);
    return updated;
  }

  /** Tenant users only see their own tenant's facilities; foreign IDs are indistinguishable from missing ones. */
  private async findScoped(id: string, user: AuthUser) {
    const f = await this.prisma.facility.findFirst({
      where: { id, deletedAt: null, ...(user.tenantId ? { tenantId: user.tenantId } : {}) },
    });
    if (!f) throw new NotFoundException('Facility not found');
    return f;
  }
}
