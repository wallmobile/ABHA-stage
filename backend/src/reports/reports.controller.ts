import { Controller, ForbiddenException, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { CurrentUser, type AuthUser } from '../common/auth.types';
import { PERMISSIONS } from '../common/permissions';
import { resolveTenantScope } from '../common/tenant-scope';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

class ReportQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(7) @Max(90) days: number = 30;
  /** Platform users may narrow the report to one hospital. Tenant users are always pinned to their own. */
  @IsOptional() @IsUUID() tenantId?: string;
}

const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 5.5 * 3_600_000;

@ApiTags('reports')
@ApiBearerAuth()
@Controller({ path: 'reports', version: '1' })
export class ReportsController {
  constructor(private readonly prisma: PrismaService) {}

  /** Aggregate counts and money totals only, never patient-level data. Money is integer paise. */
  @Get('summary')
  async summary(@Query() q: ReportQuery, @CurrentUser() user: AuthUser) {
    const isPlatform = !user.tenantId && user.permissions.includes(PERMISSIONS.TENANT_READ);
    const isTenantReporter = !!user.tenantId && user.permissions.includes(PERMISSIONS.REPORT_READ);
    if (!isPlatform && !isTenantReporter) throw new ForbiddenException('Insufficient permissions');

    const tenantId = isPlatform ? q.tenantId : resolveTenantScope(user, q.tenantId);
    const scoped = tenantId ? { tenantId } : {};
    const now = Date.now();
    const since = new Date(now - q.days * DAY_MS);
    const soon = new Date(now + 30 * DAY_MS);
    const tenantFilter = tenantId ? Prisma.sql`AND "tenantId" = ${tenantId}::uuid` : Prisma.empty;

    const [apptRows, labRows, invoiceRows, paid, refunded, expiring, expired, paymentRows, apptTrendRows] = await Promise.all([
      this.prisma.appointment.groupBy({ by: ['status'], where: { ...scoped, startsAt: { gte: since } }, _count: { _all: true } }),
      this.prisma.labOrder.groupBy({ by: ['status'], where: { ...scoped, createdAt: { gte: since } }, _count: { _all: true } }),
      this.prisma.invoice.groupBy({
        by: ['status'],
        where: { ...scoped, createdAt: { gte: since }, status: { not: 'DRAFT' } },
        _count: { _all: true },
        _sum: { total: true, amountPaid: true },
      }),
      this.prisma.payment.aggregate({ where: { ...scoped, createdAt: { gte: since } }, _sum: { amount: true }, _count: { _all: true } }),
      this.prisma.refund.aggregate({ where: { ...scoped, status: 'APPROVED', createdAt: { gte: since } }, _sum: { amount: true } }),
      this.prisma.stockBatch.count({ where: { ...scoped, quantityOnHand: { gt: 0 }, expiryDate: { gte: new Date(now), lte: soon } } }),
      this.prisma.stockBatch.count({ where: { ...scoped, quantityOnHand: { gt: 0 }, expiryDate: { lt: new Date(now) } } }),
      this.prisma.$queryRaw<{ day: Date; total: bigint }[]>`
        SELECT date_trunc('day', "createdAt" AT TIME ZONE 'Asia/Kolkata') AS day, COALESCE(SUM(amount), 0)::bigint AS total
        FROM "Payment"
        WHERE "createdAt" >= ${since} ${tenantFilter}
        GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<{ day: Date; count: bigint }[]>`
        SELECT date_trunc('day', "startsAt" AT TIME ZONE 'Asia/Kolkata') AS day, COUNT(*)::bigint AS count
        FROM "Appointment"
        WHERE "startsAt" >= ${since} ${tenantFilter}
        GROUP BY 1 ORDER BY 1`,
    ]);

    // date_trunc over a timestamptz AT TIME ZONE yields an IST wall-clock timestamp; read it as UTC.
    const dayKey = (d: Date) => d.toISOString().slice(0, 10);
    const collectedByDay = new Map(paymentRows.map((r) => [dayKey(r.day), Number(r.total)]));
    const apptsByDay = new Map(apptTrendRows.map((r) => [dayKey(r.day), Number(r.count)]));
    const days = Array.from({ length: q.days }, (_, i) => {
      const key = dayKey(new Date(now - (q.days - 1 - i) * DAY_MS + IST_OFFSET_MS));
      return { date: key, appointments: apptsByDay.get(key) ?? 0, collected: collectedByDay.get(key) ?? 0 };
    });

    // A cancelled invoice is void: it was never owed, so it counts in neither invoiced nor outstanding.
    // (Only unpaid invoices can be cancelled, so it holds no collected money either.)
    const live = invoiceRows.filter((r) => r.status !== 'CANCELLED');
    const invoiced = live.reduce((n, r) => n + (r._sum.total ?? 0), 0);
    const invoicePaid = live.reduce((n, r) => n + (r._sum.amountPaid ?? 0), 0);
    const cancelled = invoiceRows.find((r) => r.status === 'CANCELLED');

    return {
      scope: isPlatform ? 'platform' : 'tenant',
      days: q.days,
      generatedAt: new Date(now).toISOString(),
      appointments: apptRows.map((r) => ({ status: r.status, count: r._count._all })),
      laboratory: labRows.map((r) => ({ status: r.status, count: r._count._all })),
      billing: {
        invoices: invoiceRows.map((r) => ({ status: r.status, count: r._count._all, total: r._sum.total ?? 0 })),
        invoiced,
        collected: paid._sum.amount ?? 0,
        payments: paid._count._all,
        refunded: refunded._sum.amount ?? 0,
        outstanding: Math.max(0, invoiced - invoicePaid),
        cancelled: { count: cancelled?._count._all ?? 0, total: cancelled?._sum.total ?? 0 },
      },
      inventory: { batchesExpiringIn30Days: expiring, batchesExpired: expired },
      daily: days,
    };
  }
}
