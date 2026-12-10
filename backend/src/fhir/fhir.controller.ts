import { Body, ConflictException, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { canAccessFacility } from '../common/facility-scope';
import { tenantOf } from '../common/http';
import { PERMISSIONS } from '../common/permissions';
import type { FhirSourceType, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CONSTRAINTS_SOURCE } from './conformance';
import { FhirDocumentsService } from './fhir-documents.service';

const SOURCES = ['ENCOUNTER', 'PRESCRIPTION', 'LAB_ORDER', 'DISCHARGE_SUMMARY'] as const;

class DocumentListQuery {
  @IsOptional() @IsUUID() patientId?: string;
  @IsOptional() @IsIn(SOURCES) sourceType?: FhirSourceType;
  @IsOptional() @IsUUID() sourceId?: string;
}
class GenerateDto {
  @IsIn(SOURCES) sourceType: FhirSourceType;
  @IsUUID() sourceId: string;
}

const summary = {
  id: true, facilityId: true, patientId: true, sourceType: true, sourceId: true, profile: true, version: true, bundleId: true, sizeBytes: true,
  precheck: true, precheckIssues: true, validation: true, validationIssues: true, validatedAt: true, createdAt: true, supersededAt: true, withdrawnReason: true,
} satisfies Prisma.FhirDocumentSelect;

/**
 * NRCeS FHIR documents generated from finalised records. Reading a bundle shows clinical data, so it needs
 * clinical:read and is audited. These documents are not shared with anyone yet: care contexts, linking and
 * consent-based transfer are later steps.
 */
@ApiTags('fhir')
@ApiBearerAuth()
@Controller({ path: 'fhir-documents', version: '1' })
export class FhirController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly docs: FhirDocumentsService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.CLINICAL_READ)
  async list(@Query() q: DocumentListQuery, @CurrentUser() user: AuthUser) {
    if (!q.patientId && !q.sourceId) throw new NotFoundException('Give a patientId or a sourceId');
    const where: Prisma.FhirDocumentWhereInput = { tenantId: tenantOf(user), patientId: q.patientId, sourceType: q.sourceType, sourceId: q.sourceId };
    if (!user.roles.includes('HOSPITAL_ADMIN')) where.facilityId = { in: user.facilityIds };
    const items = await this.prisma.fhirDocument.findMany({ where, select: summary, orderBy: [{ createdAt: 'desc' }, { version: 'desc' }], take: 200 });
    return { items, validator: { configured: !!this.docs.validatorConfig }, precheckRules: CONSTRAINTS_SOURCE };
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.CLINICAL_READ)
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const doc = await this.prisma.fhirDocument.findFirst({ where: { id, tenantId: tenantOf(user) } });
    if (!doc || !canAccessFacility(user, doc.facilityId)) throw new NotFoundException('Document not found');
    const bundle = this.docs.read(doc);
    await this.audit.record({ action: 'fhir.read', resourceType: 'FhirDocument', resourceId: id, tenantId: doc.tenantId, userId: user.id }, meta);
    const { contentEnc: _c, inputHash: _h, ...rest } = doc;
    return { ...rest, bundle };
  }

  /** Generates now instead of waiting for the queue. Nothing changes if the source data has not changed. */
  @Post('generate')
  @RequirePermissions(PERMISSIONS.CLINICAL_READ)
  async generate(@Body() dto: GenerateDto, @CurrentUser() user: AuthUser) {
    await this.requireSource(dto.sourceType, dto.sourceId, user);
    const out = await this.docs.generate(dto.sourceType, dto.sourceId);
    if (!out.document) throw new ConflictException(`No document: ${out.notFinal}`);
    const { contentEnc: _c, inputHash: _h, ...rest } = out.document;
    return rest;
  }

  /** The source must belong to the caller's hospital and facilities. */
  private async requireSource(type: FhirSourceType, id: string, user: AuthUser) {
    const tenantId = tenantOf(user);
    const where = { id, tenantId };
    const row =
      type === 'ENCOUNTER' ? await this.prisma.encounter.findFirst({ where, select: { facilityId: true } })
        : type === 'PRESCRIPTION' ? await this.prisma.prescription.findFirst({ where, select: { facilityId: true } })
          : type === 'LAB_ORDER' ? await this.prisma.labOrder.findFirst({ where, select: { facilityId: true } })
            : await this.prisma.admission.findFirst({ where, select: { facilityId: true } });
    if (!row || !canAccessFacility(user, row.facilityId)) throw new NotFoundException('Record not found');
  }
}
