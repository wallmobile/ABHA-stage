import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { assertStrongPassword, hashPassword } from '../auth/password';
import type { AuthUser, RequestMeta } from '../common/auth.types';
import { pageArgs } from '../common/tenant-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateTenantDto, TenantListQuery, TenantProfileDto, UpdateTenantDto } from './tenants.dto';

const PROFILE_FIELDS = ['type', 'registrationNumber', 'email', 'phone', 'address', 'city', 'state', 'pincode'] as const;

/** Trims text fields and turns blank strings into null so a value can be cleared. Absent keys stay absent. */
function profileData(dto: TenantProfileDto) {
  const out: Record<string, string | null> = {};
  for (const k of PROFILE_FIELDS) {
    const v = dto[k];
    if (v === undefined) continue;
    const t = typeof v === 'string' ? v.trim() : v;
    out[k] = t === '' ? null : t;
  }
  return out as Partial<Record<(typeof PROFILE_FIELDS)[number], never>>;
}

@Injectable()
export class TenantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async create(dto: CreateTenantDto, actor: AuthUser, meta: RequestMeta) {
    assertStrongPassword(dto.admin.password);
    const role = await this.prisma.role.findFirst({ where: { tenantId: null, name: 'HOSPITAL_ADMIN' } });
    if (!role) throw new Error('System roles are not seeded');
    const passwordHash = await hashPassword(dto.admin.password);

    try {
      const tenant = await this.prisma.$transaction(async (tx) => {
        const t = await tx.tenant.create({ data: { name: dto.name.trim(), code: dto.code, ...profileData(dto) } });
        await tx.user.create({
          data: {
            tenantId: t.id,
            email: dto.admin.email.trim().toLowerCase(),
            fullName: dto.admin.fullName.trim(),
            passwordHash,
            roles: { create: { roleId: role.id } },
          },
        });
        return t;
      });
      await this.audit.record({ action: 'tenant.create', resourceType: 'Tenant', resourceId: tenant.id, tenantId: tenant.id, userId: actor.id }, meta);
      return tenant;
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') {
        const target = JSON.stringify((e as { meta?: unknown }).meta ?? '');
        throw new ConflictException(target.includes('registrationNumber') ? 'Registration number already in use' : 'Tenant code already in use');
      }
      throw e;
    }
  }

  async update(id: string, dto: UpdateTenantDto, actor: AuthUser, meta: RequestMeta) {
    await this.get(id);
    const data = { ...(dto.name !== undefined ? { name: dto.name.trim() } : {}), ...profileData(dto) };
    try {
      const tenant = await this.prisma.tenant.update({ where: { id }, data });
      await this.audit.record(
        { action: 'tenant.update', resourceType: 'Tenant', resourceId: id, tenantId: id, userId: actor.id, metadata: { fields: Object.keys(data).join(',') } },
        meta,
      );
      return tenant;
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException('Registration number already in use');
      throw e;
    }
  }

  async list(q: TenantListQuery) {
    const where = {
      deletedAt: null,
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' as const } }, { code: { contains: q.q.toLowerCase() } }] } : {}),
      ...(q.status ? { status: q.status } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.tenant.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(q) }),
      this.prisma.tenant.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  async get(id: string) {
    const t = await this.prisma.tenant.findFirst({ where: { id, deletedAt: null } });
    if (!t) throw new NotFoundException('Tenant not found');
    return t;
  }

  /** Suspending blocks access immediately and revokes live sessions; clinical records are untouched. */
  async setStatus(id: string, status: 'ACTIVE' | 'SUSPENDED', actor: AuthUser, meta: RequestMeta) {
    await this.get(id);
    const tenant = await this.prisma.tenant.update({ where: { id }, data: { status } });
    if (status === 'SUSPENDED') {
      await this.prisma.refreshTokenSession.updateMany({
        where: { user: { tenantId: id }, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    await this.audit.record({ action: `tenant.${status.toLowerCase()}`, resourceType: 'Tenant', resourceId: id, tenantId: id, userId: actor.id }, meta);
    return tenant;
  }
}
