import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isUnique } from '../../common/http';
import type { CareContextKind, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { careContextDisplay } from './care-contexts';

type Db = PrismaService | Prisma.TransactionClient;

/** A document counts as a record of its visit only when it is current and passed its checks. */
export const SHAREABLE: Prisma.FhirDocumentWhereInput = { supersededAt: null, precheck: 'PASSED', validation: { not: 'FAILED' } };

@Injectable()
export class CareContextsService {
  constructor(private readonly prisma: PrismaService) {}

  /** The care context of a visit, created on first use. Safe to call repeatedly and concurrently. */
  async ensure(kind: CareContextKind, sourceId: string, db: Db = this.prisma) {
    const existing = await db.careContext.findUnique({ where: { kind_sourceId: { kind, sourceId } } });
    if (existing) return existing;
    const src = kind === 'OPD'
      ? await db.encounter.findUniqueOrThrow({ where: { id: sourceId }, select: { tenantId: true, facilityId: true, patientId: true, startedAt: true } })
      : await db.admission.findUniqueOrThrow({ where: { id: sourceId }, select: { tenantId: true, facilityId: true, patientId: true, admittedAt: true, status: true } });
    const facility = await db.facility.findUniqueOrThrow({ where: { id: src.facilityId }, select: { name: true, timezone: true } });
    const at = 'startedAt' in src ? src.startedAt : src.admittedAt;
    try {
      return await db.careContext.create({
        data: {
          tenantId: src.tenantId, facilityId: src.facilityId, patientId: src.patientId, kind, sourceId,
          referenceNumber: randomUUID(), display: careContextDisplay(kind, at, facility.timezone, facility.name),
          isActive: !('status' in src) || src.status !== 'CANCELLED',
        },
      });
    } catch (e) {
      if (!isUnique(e)) throw e;
      return db.careContext.findUniqueOrThrow({ where: { kind_sourceId: { kind, sourceId } } });
    }
  }

  /** An admission cancelled as recorded in error is never offered for linking. */
  async deactivate(kind: CareContextKind, sourceId: string) {
    await this.prisma.careContext.updateMany({ where: { kind, sourceId }, data: { isActive: false } });
  }

  async forPatient(where: Prisma.CareContextWhereInput) {
    const rows = await this.prisma.careContext.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        documents: {
          where: { supersededAt: null },
          select: { id: true, hiType: true, profile: true, version: true, precheck: true, validation: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    return rows.map(({ documents, ...c }) => {
      const ok = documents.filter((d) => d.precheck === 'PASSED' && d.validation !== 'FAILED');
      const counts = new Map<string, number>();
      for (const d of ok) if (d.hiType) counts.set(d.hiType, (counts.get(d.hiType) ?? 0) + 1);
      return {
        ...c,
        records: [...counts.entries()].map(([hiType, count]) => ({ hiType, count })),
        problems: documents.length - ok.length,
        // Can be offered for linking: active, has records behind it, and not linked or on its way.
        linkable: c.isActive && ok.length > 0 && ['NOT_LINKED', 'FAILED', 'EXPIRED'].includes(c.linkStatus),
        documents,
      };
    });
  }

  /** The counts that matter: visits, visits with records, and visits with records no other facility can reach yet. */
  async summary(where: Prisma.CareContextWhereInput) {
    const base = { ...where, isActive: true };
    const withRecords = { ...base, documents: { some: SHAREABLE } };
    const [visits, records, notFindable] = await Promise.all([
      this.prisma.careContext.count({ where: base }),
      this.prisma.careContext.count({ where: withRecords }),
      this.prisma.careContext.count({ where: { ...withRecords, linkStatus: { not: 'LINKED' } } }),
    ]);
    return { visits, withRecords: records, withoutRecords: visits - records, notFindableElsewhere: notFindable };
  }
}
