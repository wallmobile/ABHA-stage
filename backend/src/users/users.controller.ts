import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException,
  Param, ParseUUIDPipe, Patch, Post, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service';
import { assertStrongPassword, hashPassword } from '../auth/password';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { ASSIGNABLE_ROLES, PERMISSIONS, type RoleName } from '../common/permissions';
import { pageArgs, resolveTenantScope } from '../common/tenant-scope';
import { PrismaService } from '../prisma/prisma.service';
import { CreateUserDto, UpdateUserDto, UserListQuery } from './users.dto';

const userSelect = {
  id: true, tenantId: true, email: true, fullName: true, isActive: true, lastLoginAt: true, createdAt: true,
  roles: { select: { role: { select: { name: true } } } },
  facilities: { select: { facilityId: true } },
} as const;

type UserRow = {
  roles: { role: { name: string } }[];
  facilities: { facilityId: string }[];
} & Record<string, unknown>;

const present = (u: UserRow) => ({
  ...u,
  roles: u.roles.map((r) => r.role.name),
  facilities: u.facilities.map((f) => f.facilityId),
});

@ApiTags('users')
@ApiBearerAuth()
@Controller({ path: 'users', version: '1' })
export class UsersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Post()
  @RequirePermissions(PERMISSIONS.USER_MANAGE)
  async create(@Body() dto: CreateUserDto, @CurrentUser() actor: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = resolveTenantScope(actor, dto.tenantId);
    this.assertCanAssign(actor, dto.role);
    assertStrongPassword(dto.password);
    await this.assertTenantExists(tenantId);
    await this.assertFacilitiesInTenant(dto.facilityIds, tenantId);
    const role = await this.systemRole(dto.role);

    try {
      const user = await this.prisma.user.create({
        data: {
          tenantId,
          email: dto.email.trim().toLowerCase(),
          fullName: dto.fullName.trim(),
          passwordHash: await hashPassword(dto.password),
          roles: { create: { roleId: role.id } },
          facilities: { create: (dto.facilityIds ?? []).map((facilityId) => ({ facilityId })) },
        },
        select: userSelect,
      });
      await this.audit.record(
        { action: 'user.create', resourceType: 'User', resourceId: user.id as string, tenantId, userId: actor.id, metadata: { role: dto.role } },
        meta,
      );
      return present(user as unknown as UserRow);
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('A user with this email already exists');
      throw e;
    }
  }

  @Get()
  @RequirePermissions(PERMISSIONS.USER_READ)
  async list(@Query() q: UserListQuery, @CurrentUser() actor: AuthUser) {
    const tenantId = resolveTenantScope(actor, q.tenantId);
    const where = {
      tenantId,
      deletedAt: null,
      ...(q.q ? { OR: [{ fullName: { contains: q.q, mode: 'insensitive' as const } }, { email: { contains: q.q.toLowerCase() } }] } : {}),
      ...(q.role ? { roles: { some: { role: { name: q.role } } } } : {}),
      ...(q.isActive !== undefined ? { isActive: q.isActive } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.user.findMany({ where, select: userSelect, orderBy: { fullName: 'asc' }, ...pageArgs(q) }),
      this.prisma.user.count({ where }),
    ]);
    return { items: items.map((u) => present(u as unknown as UserRow)), total, page: q.page, pageSize: q.pageSize };
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.USER_READ)
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser) {
    return present((await this.findScoped(id, actor)) as unknown as UserRow);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.USER_MANAGE)
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto, @CurrentUser() actor: AuthUser, @Meta() meta: RequestMeta) {
    const target = await this.findScoped(id, actor);
    const targetRoles = (target.roles as { role: { name: string } }[]).map((r) => r.role.name as RoleName);

    // Users can never change their own role or active state (blocks self-elevation and self-lockout abuse).
    if (id === actor.id && (dto.role !== undefined || dto.isActive !== undefined || dto.facilityIds !== undefined)) {
      throw new ForbiddenException('You cannot change your own role, status or facility assignments');
    }
    // The actor must be allowed to manage everything the target currently holds.
    if (id !== actor.id && !targetRoles.every((r) => this.canAssign(actor, r))) {
      throw new ForbiddenException('You cannot manage this user');
    }
    if (dto.role) this.assertCanAssign(actor, dto.role);
    await this.assertFacilitiesInTenant(dto.facilityIds, target.tenantId as string);

    const newRole = dto.role ? await this.systemRole(dto.role) : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id }, data: { fullName: dto.fullName?.trim(), isActive: dto.isActive } });
      if (newRole) {
        await tx.userRole.deleteMany({ where: { userId: id } });
        await tx.userRole.create({ data: { userId: id, roleId: newRole.id } });
      }
      if (dto.facilityIds) {
        await tx.userFacilityAssignment.deleteMany({ where: { userId: id } });
        await tx.userFacilityAssignment.createMany({ data: dto.facilityIds.map((facilityId) => ({ userId: id, facilityId })) });
      }
      // Deactivation or role change must take effect immediately: kill live sessions.
      if (dto.isActive === false || newRole) {
        await tx.refreshTokenSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      }
    });
    await this.audit.record(
      { action: 'user.update', resourceType: 'User', resourceId: id, tenantId: target.tenantId as string, userId: actor.id,
        metadata: { roleChanged: !!newRole, isActive: dto.isActive ?? null } },
      meta,
    );
    return present((await this.findScoped(id, actor)) as unknown as UserRow);
  }

  private canAssign(actor: AuthUser, role: RoleName) {
    return actor.roles.some((r) => ASSIGNABLE_ROLES[r].includes(role));
  }

  private assertCanAssign(actor: AuthUser, role: RoleName) {
    if (!this.canAssign(actor, role)) throw new ForbiddenException(`You are not allowed to assign the ${role} role`);
  }

  private async systemRole(name: RoleName) {
    const role = await this.prisma.role.findFirst({ where: { tenantId: null, name } });
    if (!role) throw new BadRequestException('Unknown role');
    return role;
  }

  private async assertTenantExists(tenantId: string) {
    const t = await this.prisma.tenant.findFirst({ where: { id: tenantId, deletedAt: null } });
    if (!t) throw new NotFoundException('Not found');
  }

  private async assertFacilitiesInTenant(ids: string[] | undefined, tenantId: string) {
    if (!ids?.length) return;
    const count = await this.prisma.facility.count({ where: { id: { in: ids }, tenantId, deletedAt: null } });
    if (count !== new Set(ids).size) throw new BadRequestException('One or more facilities are invalid');
  }

  private async findScoped(id: string, actor: AuthUser) {
    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null, ...(actor.tenantId ? { tenantId: actor.tenantId } : { tenantId: { not: null } }) },
      select: userSelect,
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }
}
