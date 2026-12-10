import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Inject,
  NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { CLOCK, type Clock } from '../common/clock';
import { canAccessFacility, requireFacility } from '../common/facility-scope';
import { isUnique, tenantOf } from '../common/http';
import { facilityToday } from '../common/local-time';
import { PERMISSIONS } from '../common/permissions';
import { pageArgs } from '../common/tenant-scope';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FhirDocumentsService } from '../fhir/fhir-documents.service';
import { CareContextsService } from '../abdm/hip/care-contexts.service';
import {
  AdmissionGetQuery, AdmissionListQuery, AdmitDto, AmendDischargeSummaryDto, CancelAdmissionDto, DischargeSummaryDto, UpdateAdmissionDto,
} from './admissions.dto';
import { renderDischargePdf, type DischargeMedication } from './discharge-summary-pdf';

const LATE_ENTRY_MS = 7 * 24 * 3600_000;

/** Summary fields as stored; `undefined` keys are left out so an amendment keeps the earlier value. */
function summaryData(dto: DischargeSummaryDto) {
  const text = (v: string | undefined) => (v === undefined ? undefined : v.trim() || null);
  return {
    presentingComplaints: text(dto.presentingComplaints),
    finalDiagnosis: text(dto.finalDiagnosis),
    hospitalCourse: text(dto.hospitalCourse),
    procedures: text(dto.procedures),
    investigations: text(dto.investigations),
    conditionAtDischarge: dto.conditionAtDischarge,
    disposition: dto.disposition,
    medications: dto.medications?.map((m) => ({
      medicineName: m.medicineName.trim(), dose: m.dose.trim(), frequency: m.frequency.trim(), durationDays: m.durationDays ?? null,
      route: m.route ?? null, timing: m.timing ?? null, instructions: m.instructions?.trim() || null,
    })) as Prisma.InputJsonValue | undefined,
    advice: text(dto.advice),
    followUpDate: dto.followUpDate === undefined ? undefined : new Date(`${dto.followUpDate}T00:00:00Z`),
    followUpInstructions: text(dto.followUpInstructions),
  };
}

/** What a final summary must contain. Checked on discharge and on every amendment. */
function missingForFinal(s: { finalDiagnosis: string | null; hospitalCourse: string | null; disposition: string | null; conditionAtDischarge: string | null }) {
  const missing: string[] = [];
  if (!s.finalDiagnosis) missing.push('final diagnosis');
  if (!s.hospitalCourse) missing.push('course in hospital');
  if (!s.disposition) missing.push('how the patient left (disposition)');
  if (s.disposition !== 'DECEASED' && !s.conditionAtDischarge) missing.push('condition at discharge');
  return missing;
}

const listInclude = {
  patient: { select: { id: true, uhid: true, fullName: true, gender: true, dateOfBirth: true } },
  department: { select: { id: true, name: true } },
  summaries: { where: { supersededAt: null }, select: { id: true, status: true, version: true }, orderBy: { createdAt: 'desc' }, take: 1 },
} satisfies Prisma.AdmissionInclude;

/**
 * Basic inpatient episode: admit, transfer (ward, bed, attending doctor), discharge with a summary.
 * There is no bed management, nursing chart or inpatient billing.
 *
 * - The census (who is admitted, where) needs `admission:read`; the summary's clinical content needs `clinical:read`.
 * - Only the attending doctor writes the summary. Discharge finalises it; afterwards it changes only by amendment,
 *   which creates the next version and keeps the earlier one.
 */
@ApiTags('admissions')
@ApiBearerAuth()
@Controller({ version: '1' })
export class AdmissionsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly fhir: FhirDocumentsService,
    private readonly careContexts: CareContextsService,
  ) {}

  @Post('admissions')
  @RequirePermissions(PERMISSIONS.ADMISSION_MANAGE)
  async admit(@Body() dto: AdmitDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const facility = await requireFacility(this.prisma, user, dto.facilityId);
    const patient = await this.prisma.patient.findFirst({ where: { id: dto.patientId, tenantId: facility.tenantId, deletedAt: null }, select: { id: true } });
    if (!patient) throw new NotFoundException('Patient not found');
    await this.requireDoctor(dto.attendingDoctorId, facility.id, facility.tenantId);
    if (dto.departmentId) await this.requireDepartment(dto.departmentId, facility.tenantId, facility.id);

    const now = this.clock.now();
    const admittedAt = dto.admittedAt ? new Date(dto.admittedAt) : now;
    if (admittedAt.getTime() > now.getTime() + 5 * 60_000) throw new BadRequestException('admittedAt cannot be in the future');
    if (admittedAt.getTime() < now.getTime() - LATE_ENTRY_MS) throw new BadRequestException('admittedAt can be at most 7 days in the past');

    try {
      const a = await this.prisma.admission.create({
        data: {
          tenantId: facility.tenantId, facilityId: facility.id, patientId: patient.id, attendingDoctorId: dto.attendingDoctorId,
          departmentId: dto.departmentId, admittedById: user.id, admittedAt, reason: dto.reason.trim(),
          ward: dto.ward?.trim() || null, bed: dto.bed?.trim() || null,
        },
        include: listInclude,
      });
      await this.careContexts.ensure('IPD', a.id);
      await this.audit.record({ action: 'admission.create', resourceType: 'Admission', resourceId: a.id, tenantId: a.tenantId, userId: user.id }, meta);
      return this.present(a);
    } catch (e) {
      if (isUnique(e)) throw new ConflictException('This patient is already admitted');
      throw e;
    }
  }

  @Get('admissions')
  @RequirePermissions(PERMISSIONS.ADMISSION_READ)
  async list(@Query() q: AdmissionListQuery, @CurrentUser() user: AuthUser) {
    const tenantId = tenantOf(user);
    const where: Prisma.AdmissionWhereInput = { tenantId };
    if (q.facilityId) {
      await requireFacility(this.prisma, user, q.facilityId);
      where.facilityId = q.facilityId;
    } else if (!user.roles.includes('HOSPITAL_ADMIN')) {
      where.facilityId = { in: user.facilityIds };
    }
    if (q.patientId) where.patientId = q.patientId;
    if (q.status) where.status = q.status;
    const [rows, total] = await Promise.all([
      this.prisma.admission.findMany({ where, include: listInclude, orderBy: { admittedAt: 'desc' }, ...pageArgs(q) }),
      this.prisma.admission.count({ where }),
    ]);
    const doctors = await this.doctorNames(rows.map((r) => r.attendingDoctorId));
    return { items: rows.map((r) => this.present(r, doctors)), total, page: q.page, pageSize: q.pageSize };
  }

  @Get('admissions/:id')
  @RequirePermissions(PERMISSIONS.ADMISSION_READ)
  async get(@Param('id', ParseUUIDPipe) id: string, @Query() q: AdmissionGetQuery, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const a = await this.load(id, user);
    const doctors = await this.doctorNames([a.attendingDoctorId]);
    const base = this.present(a, doctors);
    if (!user.permissions.includes(PERMISSIONS.CLINICAL_READ)) return base;
    // Clinical content: the current summary (a draft only to the attending doctor), and earlier versions on request.
    const summaries = await this.prisma.dischargeSummary.findMany({ where: { admissionId: id }, orderBy: { createdAt: 'asc' } });
    const visible = summaries.filter((s) => s.status === 'FINAL' || a.attendingDoctorId === user.id);
    await this.audit.record({ action: 'admission.read', resourceType: 'Admission', resourceId: id, tenantId: a.tenantId, userId: user.id }, meta);
    return {
      ...base,
      summary: visible.find((s) => !s.supersededAt) ?? null,
      ...(q.includeHistory ? { summaryHistory: visible.filter((s) => s.supersededAt) } : {}),
    };
  }

  @Patch('admissions/:id')
  @RequirePermissions(PERMISSIONS.ADMISSION_MANAGE)
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAdmissionDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const a = await this.load(id, user);
    if (a.status !== 'ADMITTED') throw new ConflictException('Only a current admission can be changed');
    if (dto.attendingDoctorId) await this.requireDoctor(dto.attendingDoctorId, a.facilityId, a.tenantId);
    if (dto.departmentId) await this.requireDepartment(dto.departmentId, a.tenantId, a.facilityId);
    const data = {
      attendingDoctorId: dto.attendingDoctorId, departmentId: dto.departmentId,
      ward: dto.ward === undefined ? undefined : dto.ward.trim() || null, bed: dto.bed === undefined ? undefined : dto.bed.trim() || null,
    };
    const changed = Object.entries(data).filter(([, v]) => v !== undefined).map(([k]) => k);
    if (!changed.length) throw new BadRequestException('Nothing to change');
    const claimed = await this.prisma.admission.updateMany({ where: { id, status: 'ADMITTED', version: a.version }, data: { ...data, version: { increment: 1 } } });
    if (claimed.count !== 1) throw new ConflictException('Admission changed; reload and try again');
    await this.audit.record({ action: 'admission.update', resourceType: 'Admission', resourceId: id, tenantId: a.tenantId, userId: user.id, metadata: { changed: changed.join(',') } }, meta);
    const fresh = await this.load(id, user);
    return this.present(fresh, await this.doctorNames([fresh.attendingDoctorId]));
  }

  /** For an admission recorded in error. A real stay ends with a discharge instead. */
  @Post('admissions/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ADMISSION_MANAGE)
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelAdmissionDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const a = await this.load(id, user);
    if (a.status !== 'ADMITTED') throw new ConflictException('Only a current admission can be cancelled');
    const claimed = await this.prisma.admission.updateMany({
      where: { id, status: 'ADMITTED', version: a.version },
      data: { status: 'CANCELLED', cancelledAt: this.clock.now(), cancelReason: dto.reason.trim(), version: { increment: 1 } },
    });
    if (claimed.count !== 1) throw new ConflictException('Admission changed; reload and try again');
    await this.audit.record({ action: 'admission.cancel', resourceType: 'Admission', resourceId: id, tenantId: a.tenantId, userId: user.id }, meta);
    await this.careContexts.deactivate('IPD', id);
    return this.present(await this.load(id, user));
  }

  /** Creates or replaces the draft. All fields are sent each time; a missing field is cleared. */
  @Put('admissions/:id/discharge-summary')
  @RequirePermissions(PERMISSIONS.DISCHARGE_WRITE)
  async saveDraft(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DischargeSummaryDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const a = await this.ownCurrentAdmission(id, user);
    await this.checkFollowUp(dto.followUpDate, a.facilityId);
    const blank = { presentingComplaints: null, finalDiagnosis: null, hospitalCourse: null, procedures: null, investigations: null,
      conditionAtDischarge: null, disposition: null, medications: [], advice: null, followUpDate: null, followUpInstructions: null };
    const data = { ...blank, ...Object.fromEntries(Object.entries(summaryData(dto)).filter(([, v]) => v !== undefined)) };
    const draft = await this.prisma.dischargeSummary.findFirst({ where: { admissionId: id, status: 'DRAFT' } });
    try {
      const saved = draft
        ? await this.prisma.dischargeSummary.update({ where: { id: draft.id }, data: { ...data, authorId: user.id } })
        : await this.prisma.dischargeSummary.create({ data: { ...data, tenantId: a.tenantId, admissionId: id, authorId: user.id } });
      await this.audit.record({ action: 'discharge.draft', resourceType: 'DischargeSummary', resourceId: saved.id, tenantId: a.tenantId, userId: user.id }, meta);
      return saved;
    } catch (e) {
      if (isUnique(e)) throw new ConflictException('A draft was saved at the same time; reload and try again');
      throw e;
    }
  }

  @Delete('admissions/:id/discharge-summary')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.DISCHARGE_WRITE)
  async discardDraft(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const a = await this.ownCurrentAdmission(id, user);
    const gone = await this.prisma.dischargeSummary.deleteMany({ where: { admissionId: id, status: 'DRAFT' } });
    if (gone.count === 0) throw new NotFoundException('No draft to discard');
    await this.audit.record({ action: 'discharge.discard', resourceType: 'Admission', resourceId: id, tenantId: a.tenantId, userId: user.id }, meta);
  }

  /** Finalises the draft summary and ends the stay, together. */
  @Post('admissions/:id/discharge')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.DISCHARGE_WRITE)
  async discharge(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const a = await this.ownCurrentAdmission(id, user);
    const draft = await this.prisma.dischargeSummary.findFirst({ where: { admissionId: id, status: 'DRAFT' } });
    if (!draft) throw new ConflictException('Write the discharge summary first');
    const missing = missingForFinal(draft);
    if (missing.length) throw new BadRequestException(`The discharge summary needs: ${missing.join(', ')}`);
    if (draft.followUpDate) await this.checkFollowUp(draft.followUpDate.toISOString().slice(0, 10), a.facilityId);

    const now = this.clock.now();
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.admission.updateMany({
        where: { id, status: 'ADMITTED', version: a.version },
        data: { status: 'DISCHARGED', dischargedAt: now, version: { increment: 1 } },
      });
      if (claimed.count !== 1) throw new ConflictException('Admission changed; reload and try again');
      const final = await tx.dischargeSummary.updateMany({ where: { id: draft.id, status: 'DRAFT' }, data: { status: 'FINAL', finalizedAt: now } });
      if (final.count !== 1) throw new ConflictException('The draft changed; reload and try again');
      await this.fhir.enqueue('DISCHARGE_SUMMARY', id, tx);
    });
    await this.audit.record({ action: 'admission.discharge', resourceType: 'Admission', resourceId: id, tenantId: a.tenantId, userId: user.id, metadata: { summary: draft.id } }, meta);
    return this.get(id, {}, user, meta);
  }

  /** Changes a final summary by creating its next version. The attending doctor or the summary's author may amend. */
  @Post('discharge-summaries/:id/amend')
  @RequirePermissions(PERMISSIONS.DISCHARGE_WRITE)
  async amend(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AmendDischargeSummaryDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const s = await this.prisma.dischargeSummary.findFirst({ where: { id, tenantId: tenantOf(user) }, include: { admission: true } });
    if (!s || !canAccessFacility(user, s.admission.facilityId)) throw new NotFoundException('Discharge summary not found');
    if (s.admission.attendingDoctorId !== user.id && s.authorId !== user.id) {
      throw new ForbiddenException('Only the attending doctor or the author can amend this summary');
    }
    if (s.status !== 'FINAL') throw new ConflictException('A draft is edited, not amended');
    if (s.supersededAt) throw new ConflictException('This version has already been amended; amend the latest version');
    const { reason, ...fields } = dto;
    const changes = Object.fromEntries(Object.entries(summaryData(fields)).filter(([, v]) => v !== undefined));
    if (!Object.keys(changes).length) throw new BadRequestException('Nothing to change');
    if (fields.followUpDate) await this.checkFollowUp(fields.followUpDate, s.admission.facilityId);

    const next = {
      presentingComplaints: s.presentingComplaints, finalDiagnosis: s.finalDiagnosis, hospitalCourse: s.hospitalCourse, procedures: s.procedures,
      investigations: s.investigations, conditionAtDischarge: s.conditionAtDischarge, disposition: s.disposition,
      medications: (s.medications ?? []) as Prisma.InputJsonValue, advice: s.advice, followUpDate: s.followUpDate, followUpInstructions: s.followUpInstructions,
      ...changes,
    };
    const missing = missingForFinal(next as Parameters<typeof missingForFinal>[0]);
    if (missing.length) throw new BadRequestException(`The discharge summary needs: ${missing.join(', ')}`);

    const now = this.clock.now();
    const created = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.dischargeSummary.updateMany({ where: { id, supersededAt: null }, data: { supersededAt: now } });
      if (claimed.count !== 1) throw new ConflictException('This summary was amended by someone else');
      return tx.dischargeSummary.create({
        data: {
          ...(next as Prisma.DischargeSummaryUncheckedCreateInput), tenantId: s.tenantId, admissionId: s.admissionId, authorId: user.id,
          status: 'FINAL', finalizedAt: now, version: s.version + 1, supersedesId: id, amendmentReason: reason.trim(),
        },
      });
    });
    await this.audit.record({ action: 'discharge.amend', resourceType: 'DischargeSummary', resourceId: created.id, tenantId: s.tenantId, userId: user.id, metadata: { supersedes: id } }, meta);
    await this.fhir.enqueue('DISCHARGE_SUMMARY', s.admissionId);
    return created;
  }

  @Get('discharge-summaries/:id/pdf')
  @ApiProduces('application/pdf')
  @RequirePermissions(PERMISSIONS.CLINICAL_READ)
  async pdf(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const s = await this.prisma.dischargeSummary.findFirst({
      where: { id, tenantId: tenantOf(user) },
      include: { admission: { include: { patient: true, department: { select: { name: true } } } } },
    });
    if (!s || !canAccessFacility(user, s.admission.facilityId)) throw new NotFoundException('Discharge summary not found');
    const dischargedAt = s.admission.dischargedAt;
    if (s.status !== 'FINAL' || !dischargedAt) throw new ConflictException('A draft cannot be printed; discharge the patient first');
    const a = s.admission;
    const [facility, tenant, doctor, profile, allergies] = await Promise.all([
      this.prisma.facility.findUniqueOrThrow({ where: { id: a.facilityId } }),
      this.prisma.tenant.findUniqueOrThrow({ where: { id: a.tenantId } }),
      this.prisma.user.findUniqueOrThrow({ where: { id: s.authorId }, select: { fullName: true } }),
      this.prisma.practitionerProfile.findUnique({ where: { userId: s.authorId } }),
      this.prisma.allergy.findMany({ where: { patientId: a.patientId, tenantId: a.tenantId, supersededAt: null, status: 'ACTIVE' }, orderBy: { recordedAt: 'asc' } }),
    ]);
    const pdf = renderDischargePdf({
      hospitalName: tenant.name,
      facility: { name: facility.name, address: facility.address, timezone: facility.timezone },
      doctor: { fullName: doctor.fullName, ...profile },
      patient: a.patient,
      admission: { admittedAt: a.admittedAt, dischargedAt, reason: a.reason, ward: a.ward, bed: a.bed, department: a.department?.name ?? null },
      summary: { ...s, replaced: !!s.supersededAt, medications: (s.medications ?? []) as unknown as DischargeMedication[] },
      allergies: allergies.map((x) => (x.reaction ? `${x.substance} (${x.reaction})` : x.substance)),
    });
    await this.audit.record({ action: 'discharge.print', resourceType: 'DischargeSummary', resourceId: id, tenantId: s.tenantId, userId: user.id }, meta);
    res.setHeader('Content-Disposition', `inline; filename="discharge-${a.patient.uhid}-v${s.version}.pdf"`);
    return new StreamableFile(pdf, { type: 'application/pdf' });
  }

  // ---- helpers -------------------------------------------------------------------------------

  private async load(id: string, user: AuthUser) {
    const a = await this.prisma.admission.findFirst({ where: { id, tenantId: tenantOf(user) }, include: listInclude });
    if (!a || !canAccessFacility(user, a.facilityId)) throw new NotFoundException('Admission not found');
    return a;
  }

  private async ownCurrentAdmission(id: string, user: AuthUser) {
    const a = await this.load(id, user);
    if (a.attendingDoctorId !== user.id) throw new ForbiddenException('Only the attending doctor can write the discharge summary');
    if (a.status !== 'ADMITTED') throw new ConflictException('This admission has ended; amend the final summary instead');
    return a;
  }

  private present(a: Prisma.AdmissionGetPayload<{ include: typeof listInclude }>, doctors?: Map<string, string>) {
    const { summaries, ...rest } = a;
    return {
      ...rest,
      attendingDoctor: { id: a.attendingDoctorId, fullName: doctors?.get(a.attendingDoctorId) ?? null },
      // Status only (no clinical text), so the census can show whether a summary exists.
      currentSummary: summaries[0] ?? null,
    };
  }

  private async doctorNames(ids: string[]) {
    const users = await this.prisma.user.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, fullName: true } });
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  private async requireDoctor(doctorId: string, facilityId: string, tenantId: string) {
    const doctor = await this.prisma.user.findFirst({
      where: { id: doctorId, tenantId, deletedAt: null, isActive: true, roles: { some: { role: { name: 'DOCTOR' } } }, facilities: { some: { facilityId } } },
      select: { id: true },
    });
    if (!doctor) throw new BadRequestException('Attending doctor not found at this facility');
  }

  private async requireDepartment(departmentId: string, tenantId: string, facilityId: string) {
    const d = await this.prisma.department.findFirst({ where: { id: departmentId, tenantId, facilityId, isActive: true }, select: { id: true } });
    if (!d) throw new BadRequestException('Department not found in this facility');
  }

  private async checkFollowUp(date: string | undefined, facilityId: string) {
    if (!date) return;
    const facility = await this.prisma.facility.findUniqueOrThrow({ where: { id: facilityId }, select: { timezone: true } });
    if (new Date(`${date}T00:00:00Z`) < facilityToday(this.clock.now(), facility.timezone)) {
      throw new BadRequestException('followUpDate cannot be in the past');
    }
  }
}
