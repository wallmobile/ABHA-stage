import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { RequestMeta } from '../common/auth.types';

export interface AuditEntry {
  action: string;
  resourceType: string;
  resourceId?: string;
  tenantId?: string | null;
  userId?: string | null;
  /** Must never contain passwords, tokens, OTPs or clinical content. */
  metadata?: Record<string, string | number | boolean | null>;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry, meta: RequestMeta = {}) {
    await this.prisma.auditLog.create({
      data: {
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId,
        tenantId: entry.tenantId ?? null,
        userId: entry.userId ?? null,
        correlationId: meta.correlationId,
        ip: meta.ip,
        metadata: entry.metadata,
      },
    });
  }
}
