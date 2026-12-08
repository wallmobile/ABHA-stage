import { Controller, ForbiddenException, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { CurrentUser, type AuthUser } from '../common/auth.types';
import { PERMISSIONS } from '../common/permissions';
import { resolveTenantScope } from '../common/tenant-scope';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

class SummaryQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(7) @Max(90) days: number = 30;
  /** Platform users may narrow the summary to one hospital. Tenant users are always pinned to their own. */
  @IsOptional() @IsUUID() tenantId?: string;
}

const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 5.5 * 3_600_000;

@ApiTags('dashboard')
@ApiBearerAuth()
@Controller({ path: 'dashboard', version: '1' })
export class DashboardController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Aggregate counts only, never patient-level data. Platform admins (tenant:read) see the whole network,
   * hospital admins (report:read) see their own tenant. Anyone else is refused.
   */
  @Get('summary')
  async summary(@Query() q: SummaryQuery, @CurrentUser() user: AuthUser) {
    const isPlatform = !user.tenantId && user.permissions.includes(PERMISSIONS.TENANT_READ);
    const isTenantReporter = !!user.tenantId && user.permissions.includes(PERMISSIONS.REPORT_READ);
    if (!isPlatform && !isTenantReporter) throw new ForbiddenException('Insufficient permissions');

    // Tenant users are pinned (naming another tenant is rejected); platform users may optionally narrow.
    const tenantId = isPlatform ? q.tenantId : resolveTenantScope(user, q.tenantId);
    const scoped = tenantId ? { tenantId } : {};
    const tenantRow = tenantId ? { id: tenantId } : {};

    const now = Date.now();
    const since = new Date(now - q.days * DAY_MS);
    const prevSince = new Date(now - 2 * q.days * DAY_MS);
    const tenantFilter = tenantId ? Prisma.sql`AND "tenantId" = ${tenantId}::uuid` : Prisma.empty;

    const [
      hospitals, activeHospitals, facilities, activeFacilities, users, patients, appointments,
      patientsNow, patientsPrev, apptsNow, apptsPrev, usersNow, usersPrev, trendRows, recentHospitals, activity, typeRows,
    ] = await Promise.all([
      this.prisma.tenant.count({ where: { deletedAt: null, ...tenantRow } }),
      this.prisma.tenant.count({ where: { deletedAt: null, status: 'ACTIVE', ...tenantRow } }),
      this.prisma.facility.count({ where: { deletedAt: null, ...scoped } }),
      this.prisma.facility.count({ where: { deletedAt: null, isActive: true, ...scoped } }),
      this.prisma.user.count({ where: { deletedAt: null, ...scoped } }),
      this.prisma.patient.count({ where: { deletedAt: null, ...scoped } }),
      this.prisma.appointment.count({ where: { ...scoped } }),
      this.prisma.patient.count({ where: { deletedAt: null, ...scoped, createdAt: { gte: since } } }),
      this.prisma.patient.count({ where: { deletedAt: null, ...scoped, createdAt: { gte: prevSince, lt: since } } }),
      this.prisma.appointment.count({ where: { ...scoped, createdAt: { gte: since } } }),
      this.prisma.appointment.count({ where: { ...scoped, createdAt: { gte: prevSince, lt: since } } }),
      this.prisma.user.count({ where: { deletedAt: null, ...scoped, createdAt: { gte: since } } }),
      this.prisma.user.count({ where: { deletedAt: null, ...scoped, createdAt: { gte: prevSince, lt: since } } }),
      this.prisma.$queryRaw<{ day: Date; count: bigint }[]>`
        SELECT date_trunc('day', "createdAt" AT TIME ZONE 'Asia/Kolkata') AS day, COUNT(*)::bigint AS count
        FROM "Patient"
        WHERE "deletedAt" IS NULL AND "createdAt" >= ${since} ${tenantFilter}
        GROUP BY 1 ORDER BY 1`,
      isPlatform
        ? this.prisma.tenant.findMany({
            where: { deletedAt: null, ...tenantRow },
            orderBy: { createdAt: 'desc' },
            take: 5,
            select: {
              id: true, name: true, code: true, status: true, createdAt: true, city: true, state: true, type: true,
              _count: { select: { facilities: true, users: true, patients: true } },
            },
          })
        : Promise.resolve([]),
      this.prisma.auditLog.findMany({
        // Business events only: sign-ins and read-access records would drown the feed.
        where: { ...scoped, NOT: [{ action: { startsWith: 'auth.' } }, { action: { endsWith: '.read' } }] },
        orderBy: { createdAt: 'desc' },
        take: 8,
        select: {
          id: true, action: true, resourceType: true, resourceId: true, createdAt: true,
          user: { select: { fullName: true } },
        },
      }),
      this.prisma.tenant.groupBy({ by: ['type'], where: { deletedAt: null, ...tenantRow }, _count: { _all: true } }),
    ]);

    // date_trunc over a timestamptz AT TIME ZONE yields a local (IST) wall-clock timestamp; read it as UTC.
    const byDay = new Map(trendRows.map((r) => [r.day.toISOString().slice(0, 10), Number(r.count)]));
    const registrationTrend = Array.from({ length: q.days }, (_, i) => {
      const t = now - (q.days - 1 - i) * DAY_MS;
      const key = new Date(t + IST_OFFSET_MS).toISOString().slice(0, 10);
      return { date: key, count: byDay.get(key) ?? 0 };
    });

    return {
      scope: isPlatform ? 'platform' : 'tenant',
      days: q.days,
      generatedAt: new Date(now).toISOString(),
      totals: { hospitals, activeHospitals, facilities, activeFacilities, users, patients, appointments },
      /** New records in the window vs the equally long window before it. */
      changes: {
        patients: { current: patientsNow, previous: patientsPrev },
        appointments: { current: apptsNow, previous: apptsPrev },
        users: { current: usersNow, previous: usersPrev },
      },
      registrationTrend,
      hospitalStatus: { active: activeHospitals, suspended: hospitals - activeHospitals },
      hospitalTypes: typeRows.map((r) => ({ type: r.type, count: r._count._all })),
      recentHospitals: recentHospitals.map((h) => ({
        id: h.id, name: h.name, code: h.code, status: h.status, createdAt: h.createdAt,
        city: h.city, state: h.state, type: h.type,
        facilities: h._count.facilities, users: h._count.users, patients: h._count.patients,
      })),
      recentActivity: activity.map((a) => ({
        id: a.id, action: a.action, resourceType: a.resourceType, resourceId: a.resourceId,
        actor: a.user?.fullName ?? null, createdAt: a.createdAt,
      })),
    };
  }
}
