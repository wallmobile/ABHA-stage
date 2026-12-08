import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { PERMISSIONS } from '../common/permissions';
import { CreateTenantDto, TenantListQuery, UpdateTenantDto, UpdateTenantStatusDto } from './tenants.dto';
import { TenantsService } from './tenants.service';

@ApiTags('tenants')
@ApiBearerAuth()
@Controller({ path: 'tenants', version: '1' })
export class TenantsController {
  constructor(private readonly tenants: TenantsService) {}

  @Post()
  @RequirePermissions(PERMISSIONS.TENANT_MANAGE)
  create(@Body() dto: CreateTenantDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    return this.tenants.create(dto, user, meta);
  }

  @Get()
  @RequirePermissions(PERMISSIONS.TENANT_READ)
  list(@Query() q: TenantListQuery) {
    return this.tenants.list(q);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.TENANT_READ)
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.tenants.get(id);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.TENANT_MANAGE)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTenantDto,
    @CurrentUser() user: AuthUser,
    @Meta() meta: RequestMeta,
  ) {
    return this.tenants.update(id, dto, user, meta);
  }

  @Patch(':id/status')
  @RequirePermissions(PERMISSIONS.TENANT_MANAGE)
  setStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTenantStatusDto,
    @CurrentUser() user: AuthUser,
    @Meta() meta: RequestMeta,
  ) {
    return this.tenants.setStatus(id, dto.status, user, meta);
  }
}
