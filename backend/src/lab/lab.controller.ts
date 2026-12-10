import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Inject,
  NotFoundException, Param, ParseUUIDPipe, Post, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested,
} from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { CLOCK, type Clock } from '../common/clock';
import { canAccessFacility, requireFacility } from '../common/facility-scope';
import { tenantOf } from '../common/http';
import { PERMISSIONS } from '../common/permissions';
import { PageQuery, pageArgs } from '../common/tenant-scope';
import type { LabStatus, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FhirDocumentsService } from '../fhir/fhir-documents.service';
import { attachmentSummary } from '../files/attachments.controller';

class TestDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(120) testName: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) testCode?: string;
  @ApiPropertyOptional({ enum: ['ROUTINE', 'URGENT', 'STAT'] }) @IsOptional() @IsIn(['ROUTINE', 'URGENT', 'STAT']) priority?: 'ROUTINE' | 'URGENT' | 'STAT';
  @ApiPropertyOptional({ enum: ['LABORATORY', 'IMAGING', 'OTHER'], description: 'Defaults to LABORATORY.' })
  @IsOptional() @IsIn(['LABORATORY', 'IMAGING', 'OTHER']) category?: 'LABORATORY' | 'IMAGING' | 'OTHER';
}

class CreateLabOrdersDto {
  @ApiProperty() @IsUUID() encounterId: string;
  @ApiProperty({ type: [TestDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => TestDto) tests: TestDto[];
}

const FLAGS = ['NORMAL', 'LOW', 'HIGH', 'CRITICAL'];

class ComponentDto {
  @ApiProperty({ example: 'Haemoglobin' }) @IsString() @MinLength(1) @MaxLength(120) name: string;
  @ApiPropertyOptional({ example: '718-7', description: 'LOINC code' }) @IsOptional() @Matches(/^\d{1,7}-\d$/, { message: 'code must be a LOINC code like 718-7' }) code?: string;
  @ApiProperty({ example: '13.5' }) @IsString() @MinLength(1) @MaxLength(200) value: string;
  @ApiPropertyOptional({ example: 'g/dL' }) @IsOptional() @IsString() @MaxLength(30) unit?: string;
  @ApiPropertyOptional({ example: '12-15' }) @IsOptional() @IsString() @MaxLength(60) referenceRange?: string;
  @ApiPropertyOptional({ enum: FLAGS }) @IsOptional() @IsIn(FLAGS) flag?: string;
}

/**
 * A result is a single value (the original form), a set of measured parameters, a narrative report
 * (conclusion), or a combination. At least one of them is required.
 */
class ResultDto {
  @ApiPropertyOptional({ description: 'Single value. When left out, a summary of the parameters or report is stored here for older clients.' })
  @IsOptional() @IsString() @MinLength(1) @MaxLength(500) value?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) unit?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) referenceRange?: string;
  @ApiPropertyOptional({ enum: FLAGS }) @IsOptional() @IsIn(FLAGS) flag?: string;
  @ApiPropertyOptional({ type: [ComponentDto] })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => ComponentDto) components?: ComponentDto[];
  @ApiPropertyOptional({ description: 'Narrative report or impression, e.g. for imaging.' }) @IsOptional() @IsString() @MaxLength(8000) conclusion?: string;
}

/** The stored row for a result: keeps `value` filled for clients that only read it, and lets a critical parameter flag the whole result. */
function resultData(dto: ResultDto) {
  const components = (dto.components ?? []).map((c, position) => ({
    position, name: c.name.trim(), code: c.code ?? null, value: c.value.trim(), unit: c.unit?.trim() || null,
    referenceRange: c.referenceRange?.trim() || null, flag: c.flag ?? null,
  }));
  const conclusion = dto.conclusion?.trim() || null;
  if (!dto.value?.trim() && !components.length && !conclusion) throw new BadRequestException('Enter a value, the measured parameters, or the report text');
  const summary = components.length
    ? components.map((c) => `${c.name} ${c.value}${c.unit ? ` ${c.unit}` : ''}${c.flag && c.flag !== 'NORMAL' ? ` (${c.flag})` : ''}`).join('; ')
    : conclusion!;
  const value = dto.value?.trim() || (summary.length > 500 ? `${summary.slice(0, 497)}...` : summary);
  const flag = components.some((c) => c.flag === 'CRITICAL') ? 'CRITICAL' : (dto.flag ?? null);
  return { value, unit: dto.unit, referenceRange: dto.referenceRange, flag, conclusion, components: components.length ? { create: components } : undefined };
}

class AmendResultDto extends ResultDto {
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

class ReasonDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(300) reason: string;
}

class LabListQuery extends PageQuery {
  @IsOptional() @IsUUID() facilityId?: string;
  @IsOptional() @IsUUID() encounterId?: string;
  @IsOptional() @IsUUID() patientId?: string;
  @IsOptional() @IsIn(['ORDERED', 'SAMPLE_COLLECTED', 'IN_PROCESS', 'RESULT_ENTERED', 'APPROVED', 'CANCELLED']) status?: LabStatus;
}

const orderInclude = {
  results: { where: { supersededAt: null }, include: { components: { orderBy: { position: 'asc' } } } },
  attachments: { where: { removedAt: null }, select: attachmentSummary, orderBy: { createdAt: 'asc' } },
  encounter: { select: { patient: { select: { id: true, uhid: true, fullName: true } } } },
} satisfies Prisma.LabOrderInclude;

@ApiTags('laboratory')
@ApiBearerAuth()
@Controller({ path: 'lab-orders', version: '1' })
export class LabController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly fhir: FhirDocumentsService,
  ) {}

  @Post()
  @RequirePermissions(PERMISSIONS.LAB_ORDER_CREATE)
  async create(@Body() dto: CreateLabOrdersDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = tenantOf(user);
    const enc = await this.prisma.encounter.findFirst({ where: { id: dto.encounterId, tenantId } });
    if (!enc || !canAccessFacility(user, enc.facilityId)) throw new NotFoundException('Encounter not found');
    if (enc.doctorId !== user.id) throw new ForbiddenException('Only the encounter\'s doctor can order tests');
    if (enc.status !== 'OPEN') throw new ConflictException('This encounter is closed');

    const orders = await this.prisma.$transaction(
      dto.tests.map((t) =>
        this.prisma.labOrder.create({
          data: {
            tenantId, facilityId: enc.facilityId, encounterId: enc.id, patientId: enc.patientId, orderedById: user.id,
            testName: t.testName.trim(), testCode: t.testCode, priority: t.priority ?? 'ROUTINE', category: t.category ?? 'LABORATORY',
          },
        }),
      ),
    );
    await this.audit.record({ action: 'lab.order', resourceType: 'Encounter', resourceId: enc.id, tenantId, userId: user.id, metadata: { tests: orders.length } }, meta);
    return { items: orders };
  }

  @Get()
  @RequirePermissions(PERMISSIONS.LAB_ORDER_READ)
  async list(@Query() q: LabListQuery, @CurrentUser() user: AuthUser) {
    const tenantId = tenantOf(user);
    const where: Prisma.LabOrderWhereInput = { tenantId };
    if (q.facilityId) {
      await requireFacility(this.prisma, user, q.facilityId);
      where.facilityId = q.facilityId;
    } else if (!user.roles.includes('HOSPITAL_ADMIN')) {
      where.facilityId = { in: user.facilityIds };
    }
    if (q.encounterId) where.encounterId = q.encounterId;
    if (q.patientId) where.patientId = q.patientId;
    if (q.status) where.status = q.status;

    const [rows, total] = await Promise.all([
      this.prisma.labOrder.findMany({ where, include: orderInclude, orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }], ...pageArgs(q) }),
      this.prisma.labOrder.count({ where }),
    ]);
    return { items: rows.map((r) => this.present(r, user)), total, page: q.page, pageSize: q.pageSize };
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.LAB_ORDER_READ)
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.present(await this.find(id, user), user);
  }

  @Post(':id/collect-sample')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.LAB_RESULT_RECORD)
  async collect(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const o = await this.find(id, user);
    await this.move(o.id, 'ORDERED', 'SAMPLE_COLLECTED', {
      sampleCollectedAt: this.clock.now(), sampleCollectedById: user.id,
    });
    return this.after('lab.collect-sample', id, o.tenantId, user, meta);
  }

  @Post(':id/start-processing')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.LAB_RESULT_RECORD)
  async startProcessing(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const o = await this.find(id, user);
    await this.move(o.id, 'SAMPLE_COLLECTED', 'IN_PROCESS');
    return this.after('lab.start-processing', id, o.tenantId, user, meta);
  }

  @Post(':id/result')
  @RequirePermissions(PERMISSIONS.LAB_RESULT_RECORD)
  async enterResult(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ResultDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const o = await this.find(id, user);
    const data = resultData(dto);
    await this.prisma.$transaction(async (tx) => {
      await this.move(o.id, 'IN_PROCESS', 'RESULT_ENTERED', {}, tx);
      await tx.labResult.create({ data: { tenantId: o.tenantId, labOrderId: o.id, enteredById: user.id, ...data } });
    });
    return this.after('lab.result-entered', id, o.tenantId, user, meta);
  }

  /** Four-eyes: whoever entered the result cannot be the one who approves it. */
  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.LAB_RESULT_APPROVE)
  async approve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const o = await this.find(id, user);
    const result = o.results[0];
    if (!result) throw new ConflictException('There is no result to approve');
    if (result.enteredById === user.id) throw new ForbiddenException('A result must be approved by someone other than the person who entered it');

    await this.prisma.$transaction(async (tx) => {
      await this.move(o.id, 'RESULT_ENTERED', 'APPROVED', {}, tx);
      await tx.labResult.update({ where: { id: result.id }, data: { approvedById: user.id, approvedAt: this.clock.now() } });
    });
    await this.fhir.enqueue('LAB_ORDER', id);
    await this.fhir.enqueue('ENCOUNTER', o.encounterId); // the order's status appears in the consultation document
    return this.after('lab.approve', id, o.tenantId, user, meta);
  }

  /** Corrects an approved result: keeps the old version, inserts a new unapproved one, and needs re-approval. */
  @Post(':id/amend-result')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.LAB_RESULT_RECORD)
  async amend(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AmendResultDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const o = await this.find(id, user);
    const prev = o.results[0];
    if (o.status !== 'APPROVED' || !prev) throw new ConflictException('Only an approved result can be amended');
    const data = resultData(dto);

    await this.prisma.$transaction(async (tx) => {
      await this.move(o.id, 'APPROVED', 'RESULT_ENTERED', {}, tx);
      await tx.labResult.update({ where: { id: prev.id }, data: { supersededAt: this.clock.now() } });
      await tx.labResult.create({
        data: { tenantId: o.tenantId, labOrderId: o.id, enteredById: user.id, ...data, supersedesId: prev.id, amendmentReason: dto.reason.trim() },
      });
    });
    // Back to awaiting approval: the report's document is withdrawn until it is approved again.
    await this.fhir.enqueue('LAB_ORDER', id);
    await this.fhir.enqueue('ENCOUNTER', o.encounterId);
    return this.after('lab.amend-result', id, o.tenantId, user, meta);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.LAB_ORDER_CREATE)
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const o = await this.find(id, user);
    if (o.orderedById !== user.id) throw new ForbiddenException('Only the ordering doctor can cancel a test');
    const claimed = await this.prisma.labOrder.updateMany({
      where: { id, status: { in: ['ORDERED', 'SAMPLE_COLLECTED'] } },
      data: { status: 'CANCELLED', cancelReason: dto.reason.trim() },
    });
    if (claimed.count !== 1) throw new ConflictException('This test can no longer be cancelled');
    return this.after('lab.cancel', id, o.tenantId, user, meta);
  }

  // ---- helpers -------------------------------------------------------------------------------

  private async find(id: string, user: AuthUser) {
    const o = await this.prisma.labOrder.findFirst({ where: { id, tenantId: tenantOf(user) }, include: orderInclude });
    if (!o || !canAccessFacility(user, o.facilityId)) throw new NotFoundException('Lab order not found');
    return o;
  }

  /** Guarded transition: fails with 409 if another user moved the order first. */
  private async move(
    id: string, from: LabStatus, to: LabStatus, extra: Prisma.LabOrderUpdateManyMutationInput = {},
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const claimed = await tx.labOrder.updateMany({ where: { id, status: from }, data: { ...extra, status: to } });
    if (claimed.count !== 1) throw new ConflictException(`Lab order is not in the ${from} state`);
  }

  private async after(action: string, id: string, tenantId: string, user: AuthUser, meta: RequestMeta) {
    await this.audit.record({ action, resourceType: 'LabOrder', resourceId: id, tenantId, userId: user.id }, meta);
    return this.present(await this.find(id, user), user);
  }

  /** Clinicians only see approved results and their files; lab staff see work in progress. */
  private present<T extends { status: LabStatus; results: unknown[]; attachments: unknown[] }>(o: T, user: AuthUser) {
    const isLab = user.permissions.includes(PERMISSIONS.LAB_RESULT_RECORD);
    if (!isLab && o.status !== 'APPROVED') return { ...o, results: [], attachments: [] };
    return o;
  }
}
