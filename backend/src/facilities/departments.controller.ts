import { Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { requireFacility } from '../common/facility-scope';
import { isUnique } from '../common/http';
import { PERMISSIONS } from '../common/permissions';
import { QueryBoolean } from '../common/query-transforms';
import { PrismaService } from '../prisma/prisma.service';

class DepartmentListQuery {
  @IsUUID() facilityId: string;
  @IsOptional() @QueryBoolean() @IsBoolean() includeInactive?: boolean;
}

class CreateDepartmentDto {
  @IsUUID() facilityId: string;
  @IsString() @MinLength(2) @MaxLength(80) name: string;
}

class UpdateDepartmentDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

/** Clinical departments of a facility. Any staff member of the facility can read them; admins manage them. */
@ApiTags('facilities')
@ApiBearerAuth()
@Controller({ path: 'departments', version: '1' })
export class DepartmentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(@Query() q: DepartmentListQuery, @CurrentUser() user: AuthUser) {
    const facility = await requireFacility(this.prisma, user, q.facilityId);
    const items = await this.prisma.department.findMany({
      where: { tenantId: facility.tenantId, facilityId: facility.id, ...(q.includeInactive ? {} : { isActive: true }) },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, isActive: true, facilityId: true },
    });
    return { items };
  }

  @Post()
  @RequirePermissions(PERMISSIONS.FACILITY_MANAGE)
  async create(@Body() dto: CreateDepartmentDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const facility = await requireFacility(this.prisma, user, dto.facilityId);
    try {
      const d = await this.prisma.department.create({
        data: { tenantId: facility.tenantId, facilityId: facility.id, name: dto.name.trim() },
        select: { id: true, name: true, isActive: true, facilityId: true },
      });
      await this.audit.record({ action: 'department.create', resourceType: 'Department', resourceId: d.id, tenantId: facility.tenantId, userId: user.id }, meta);
      return d;
    } catch (e) {
      if (isUnique(e)) throw new ConflictException('This facility already has a department with that name');
      throw e;
    }
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.FACILITY_MANAGE)
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDepartmentDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const found = await this.prisma.department.findFirst({ where: { id, tenantId: user.tenantId ?? undefined } });
    if (!found || !user.tenantId) throw new NotFoundException('Department not found');
    await requireFacility(this.prisma, user, found.facilityId);
    try {
      const d = await this.prisma.department.update({
        where: { id },
        data: { name: dto.name?.trim(), isActive: dto.isActive },
        select: { id: true, name: true, isActive: true, facilityId: true },
      });
      await this.audit.record({ action: 'department.update', resourceType: 'Department', resourceId: id, tenantId: found.tenantId, userId: user.id }, meta);
      return d;
    } catch (e) {
      if (isUnique(e)) throw new ConflictException('This facility already has a department with that name');
      throw e;
    }
  }
}
