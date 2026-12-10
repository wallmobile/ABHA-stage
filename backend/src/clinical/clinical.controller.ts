import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Inject,
  NotFoundException, Param, ParseUUIDPipe, Post, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { CLOCK, type Clock } from '../common/clock';
import { canAccessFacility } from '../common/facility-scope';
import { facilityToday } from '../common/local-time';
import { isUnique, tenantOf } from '../common/http';
import { PERMISSIONS } from '../common/permissions';
import { PageQuery, pageArgs } from '../common/tenant-scope';
import { PrismaService } from '../prisma/prisma.service';
import { FhirDocumentsService } from '../fhir/fhir-documents.service';
import { CareContextsService } from '../abdm/hip/care-contexts.service';
import {
  AmendDiagnosisDto, AmendNoteDto, CancelDto, CompleteEncounterDto, CreateDiagnosisDto, CreateNoteDto,
  CreatePrescriptionDto, HistoryQuery, RecordVitalsDto, StartEncounterDto, VoidVitalDto,
} from './clinical.dto';
import { rxItems } from '../emr/prescriptions.controller';
import { attachmentSummary } from '../files/attachments.controller';

/** Body mass index to one decimal, from the same reading's weight and height. */
export const bmiOf = (weightKg: number | null, heightCm: number | null) =>
  weightKg && heightCm ? Math.round((weightKg / (heightCm / 100) ** 2) * 10) / 10 : null;

@ApiTags('clinical')
@ApiBearerAuth()
@Controller({ version: '1' })
export class ClinicalController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly fhir: FhirDocumentsService,
    private readonly careContexts: CareContextsService,
  ) {}

  // ---- encounters ----------------------------------------------------------------------------

  @Post('encounters')
  @RequirePermissions(PERMISSIONS.ENCOUNTER_MANAGE)
  async start(@Body() dto: StartEncounterDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = tenantOf(user);
    const appt = await this.prisma.appointment.findFirst({ where: { id: dto.appointmentId, tenantId } });
    if (!appt || !canAccessFacility(user, appt.facilityId)) throw new NotFoundException('Appointment not found');
    if (appt.doctorId !== user.id) throw new ForbiddenException('Only the appointment\'s doctor can start the encounter');
    if (appt.status !== 'CHECKED_IN' && appt.status !== 'IN_CONSULTATION') {
      throw new ConflictException(`The patient must be checked in first (appointment is ${appt.status})`);
    }

    if (dto.departmentId) await this.requireDepartment(dto.departmentId, tenantId, appt.facilityId);

    try {
      const encounter = await this.prisma.$transaction(async (tx) => {
        const e = await tx.encounter.create({
          data: {
            tenantId, facilityId: appt.facilityId, patientId: appt.patientId, doctorId: user.id, appointmentId: appt.id,
            startedAt: this.clock.now(), departmentId: dto.departmentId,
          },
        });
        // The visit ABDM will know: created with the encounter, so it exists before any record does.
        await this.careContexts.ensure('OPD', e.id, tx);
        if (appt.status === 'CHECKED_IN') {
          const claimed = await tx.appointment.updateMany({
            where: { id: appt.id, status: 'CHECKED_IN' },
            data: { status: 'IN_CONSULTATION', version: { increment: 1 } },
          });
          if (claimed.count !== 1) throw new ConflictException('Appointment status changed; reload and try again');
          await tx.appointmentHistory.create({
            data: { appointmentId: appt.id, fromStatus: 'CHECKED_IN', toStatus: 'IN_CONSULTATION', changedById: user.id, note: 'encounter started' },
          });
        }
        return e;
      });
      await this.audit.record({ action: 'encounter.start', resourceType: 'Encounter', resourceId: encounter.id, tenantId, userId: user.id }, meta);
      return encounter;
    } catch (e) {
      if (isUnique(e)) throw new ConflictException('An encounter already exists for this appointment');
      throw e;
    }
  }

  /** Lets clinical staff open the encounter behind a queue entry. 404 means the consultation has not started. */
  @Get('encounters/by-appointment/:appointmentId')
  @RequirePermissions(PERMISSIONS.CLINICAL_READ)
  async byAppointment(@Param('appointmentId', ParseUUIDPipe) appointmentId: string, @CurrentUser() user: AuthUser) {
    const enc = await this.prisma.encounter.findFirst({
      where: { appointmentId, tenantId: tenantOf(user) },
      select: { id: true, status: true, facilityId: true, doctorId: true },
    });
    if (!enc || !canAccessFacility(user, enc.facilityId)) throw new NotFoundException('Encounter not found');
    return { id: enc.id, status: enc.status, doctorId: enc.doctorId };
  }

  @Get('encounters/:id')
  @RequirePermissions(PERMISSIONS.CLINICAL_READ)
  async get(@Param('id', ParseUUIDPipe) id: string, @Query() q: HistoryQuery, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const enc = await this.loadEncounter(id, user);
    const live = q.includeHistory ? {} : { supersededAt: null };
    const full = await this.prisma.encounter.findUniqueOrThrow({
      where: { id },
      include: {
        patient: { select: { id: true, uhid: true, fullName: true, dateOfBirth: true, gender: true } },
        department: { select: { id: true, name: true } },
        vitals: { orderBy: { recordedAt: 'asc' } },
        notes: { where: live, orderBy: { createdAt: 'asc' } },
        diagnoses: { where: live, orderBy: { createdAt: 'asc' } },
        prescriptions: { include: { items: { orderBy: { position: 'asc' } } }, orderBy: { createdAt: 'asc' } },
        labOrders: {
          orderBy: { createdAt: 'asc' },
          include: {
            results: { where: { supersededAt: null }, include: { components: { orderBy: { position: 'asc' } } } },
            attachments: { where: { removedAt: null }, select: attachmentSummary, orderBy: { createdAt: 'asc' } },
          },
        },
        attachments: { where: { removedAt: null }, select: attachmentSummary, orderBy: { createdAt: 'asc' } },
        consultation: { where: live, orderBy: { createdAt: 'asc' } },
      },
    });
    // Unapproved lab results are not clinical facts yet; clinicians only see approved ones.
    for (const o of full.labOrders) {
      if (o.status !== 'APPROVED') {
        o.results = [];
        o.attachments = [];
      }
    }
    await this.audit.record({ action: 'encounter.read', resourceType: 'Encounter', resourceId: id, tenantId: enc.tenantId, userId: user.id }, meta);
    // Added fields only, so existing clients keep working: BMI per reading, and the consultation findings.
    const { consultation, ...rest } = full;
    return {
      ...rest,
      vitals: full.vitals.map((v) => ({ ...v, bmi: bmiOf(v.weightKg, v.heightCm) })),
      consultation: q.includeHistory ? null : (consultation.at(-1) ?? null),
      ...(q.includeHistory ? { consultationHistory: consultation } : {}),
    };
  }

  @Get('patients/:patientId/encounters')
  @RequirePermissions(PERMISSIONS.CLINICAL_READ)
  async history(@Param('patientId', ParseUUIDPipe) patientId: string, @Query() q: PageQuery, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = tenantOf(user);
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, tenantId, deletedAt: null }, select: { id: true } });
    if (!patient) throw new NotFoundException('Patient not found');
    const where = {
      tenantId, patientId,
      ...(user.roles.includes('HOSPITAL_ADMIN') ? {} : { facilityId: { in: user.facilityIds } }),
    };
    const [items, total] = await Promise.all([
      this.prisma.encounter.findMany({
        where, orderBy: { startedAt: 'desc' }, ...pageArgs(q),
        include: {
          department: { select: { id: true, name: true } },
          diagnoses: { where: { supersededAt: null, enteredInError: false }, select: { description: true, code: true, type: true } },
          // Issued prescriptions only, for printing from the history; drafts are not clinical records yet.
          prescriptions: { where: { status: { not: 'DRAFT' } }, select: { id: true, status: true, version: true, issuedAt: true, supersededAt: true }, orderBy: { createdAt: 'asc' } },
        },
      }),
      this.prisma.encounter.count({ where }),
    ]);
    await this.audit.record({ action: 'patient.history.read', resourceType: 'Patient', resourceId: patientId, tenantId, userId: user.id }, meta);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  @Post('encounters/:id/complete')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ENCOUNTER_MANAGE)
  async complete(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CompleteEncounterDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const enc = await this.ownOpenEncounter(id, user);
    const state = await this.completionState(enc, dto.departmentId);
    if (state.blockers.length) throw new ConflictException(state.blockers[0]!.message);
    if (dto.departmentId) await this.requireDepartment(dto.departmentId, enc.tenantId, enc.facilityId);
    if (dto.followUpDate) {
      // "Today" is the facility's calendar day, not the server's UTC day.
      const facility = await this.prisma.facility.findUniqueOrThrow({ where: { id: enc.facilityId }, select: { timezone: true } });
      if (new Date(`${dto.followUpDate}T00:00:00Z`) < facilityToday(this.clock.now(), facility.timezone)) {
        throw new BadRequestException('followUpDate cannot be in the past');
      }
    }

    const done = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.encounter.updateMany({
        where: { id, status: 'OPEN', version: enc.version },
        data: {
          status: 'COMPLETED', completedAt: this.clock.now(), version: { increment: 1 },
          followUpInstructions: dto.followUpInstructions?.trim(),
          followUpDate: dto.followUpDate ? new Date(`${dto.followUpDate}T00:00:00Z`) : undefined,
          departmentId: dto.departmentId,
        },
      });
      if (claimed.count !== 1) throw new ConflictException('Encounter changed; reload and try again');
      if (enc.appointmentId) {
        const moved = await tx.appointment.updateMany({
          where: { id: enc.appointmentId, status: 'IN_CONSULTATION' },
          data: { status: 'COMPLETED', version: { increment: 1 } },
        });
        if (moved.count === 1) {
          await tx.appointmentHistory.create({
            data: { appointmentId: enc.appointmentId, fromStatus: 'IN_CONSULTATION', toStatus: 'COMPLETED', changedById: user.id, note: 'encounter completed' },
          });
        }
      }
      // The consultation document is generated once the encounter is committed as completed.
      await this.fhir.enqueue('ENCOUNTER', id, tx);
      return tx.encounter.findUniqueOrThrow({ where: { id } });
    });
    await this.audit.record({ action: 'encounter.complete', resourceType: 'Encounter', resourceId: id, tenantId: enc.tenantId, userId: user.id }, meta);
    // Added field only: what was not recorded. Completion is never blocked by these.
    return { ...done, warnings: state.warnings };
  }

  /** What stops this encounter from being completed, and what is merely missing. Same rules the completion uses. */
  @Get('encounters/:id/completion-check')
  @RequirePermissions(PERMISSIONS.ENCOUNTER_MANAGE)
  async completionCheck(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    const enc = await this.ownOpenEncounter(id, user);
    const state = await this.completionState(enc);
    return { ready: state.blockers.length === 0, ...state };
  }

  // ---- vitals --------------------------------------------------------------------------------

  @Post('encounters/:id/vitals')
  @RequirePermissions(PERMISSIONS.VITALS_RECORD)
  async recordVitals(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RecordVitalsDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const enc = await this.loadEncounter(id, user);
    if (enc.status !== 'OPEN') throw new ConflictException('This encounter is closed');
    if (!Object.values(dto).some((v) => v !== undefined)) throw new BadRequestException('Provide at least one measurement');
    if (dto.systolic !== undefined && dto.diastolic !== undefined && dto.diastolic >= dto.systolic) {
      throw new BadRequestException('diastolic must be lower than systolic');
    }
    const vital = await this.prisma.vital.create({
      data: { ...dto, tenantId: enc.tenantId, encounterId: id, recordedById: user.id, recordedAt: this.clock.now() },
    });
    await this.audit.record({ action: 'vitals.record', resourceType: 'Vital', resourceId: vital.id, tenantId: enc.tenantId, userId: user.id }, meta);
    return vital;
  }

  /** Wrong readings are voided (kept, flagged), never edited or deleted. */
  @Post('vitals/:id/void')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.VITALS_RECORD)
  async voidVital(@Param('id', ParseUUIDPipe) id: string, @Body() dto: VoidVitalDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = tenantOf(user);
    const v = await this.prisma.vital.findFirst({ where: { id, tenantId }, include: { encounter: true } });
    if (!v || !canAccessFacility(user, v.encounter.facilityId)) throw new NotFoundException('Vital not found');
    if (v.recordedById !== user.id) throw new ForbiddenException('Only the person who recorded a reading can void it');
    const claimed = await this.prisma.vital.updateMany({
      where: { id, voidedAt: null },
      data: { voidedAt: this.clock.now(), voidedById: user.id, voidReason: dto.reason.trim() },
    });
    if (claimed.count !== 1) throw new ConflictException('Reading is already voided');
    await this.audit.record({ action: 'vitals.void', resourceType: 'Vital', resourceId: id, tenantId, userId: user.id }, meta);
    return this.prisma.vital.findUniqueOrThrow({ where: { id } });
  }

  // ---- notes ---------------------------------------------------------------------------------

  @Post('encounters/:id/notes')
  @RequirePermissions(PERMISSIONS.ENCOUNTER_MANAGE)
  async addConsultationNote(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateNoteDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const enc = await this.ownOpenEncounter(id, user);
    const note = await this.prisma.clinicalNote.create({
      data: { tenantId: enc.tenantId, encounterId: id, kind: 'CONSULTATION', authorId: user.id, text: dto.text.trim() },
    });
    await this.audit.record({ action: 'note.create', resourceType: 'ClinicalNote', resourceId: note.id, tenantId: enc.tenantId, userId: user.id }, meta);
    return note;
  }

  @Post('encounters/:id/nursing-notes')
  @RequirePermissions(PERMISSIONS.NURSING_NOTE)
  async addNursingNote(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateNoteDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const enc = await this.loadEncounter(id, user);
    if (enc.status !== 'OPEN') throw new ConflictException('This encounter is closed');
    const note = await this.prisma.clinicalNote.create({
      data: { tenantId: enc.tenantId, encounterId: id, kind: 'NURSING', authorId: user.id, text: dto.text.trim() },
    });
    await this.audit.record({ action: 'note.create', resourceType: 'ClinicalNote', resourceId: note.id, tenantId: enc.tenantId, userId: user.id }, meta);
    return note;
  }

  /** Amendment keeps the original: a new version is inserted and the old one is marked superseded. */
  @Post('clinical-notes/:id/amend')
  @RequirePermissions(PERMISSIONS.CLINICAL_READ)
  async amendNote(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AmendNoteDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = tenantOf(user);
    const note = await this.prisma.clinicalNote.findFirst({ where: { id, tenantId }, include: { encounter: true } });
    if (!note || !canAccessFacility(user, note.encounter.facilityId)) throw new NotFoundException('Note not found');
    if (note.authorId !== user.id) throw new ForbiddenException('Only the author can amend a note');
    if (note.supersededAt) throw new ConflictException('This note has already been amended; amend the latest version');

    const created = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.clinicalNote.updateMany({ where: { id, supersededAt: null }, data: { supersededAt: this.clock.now() } });
      if (claimed.count !== 1) throw new ConflictException('This note was amended by someone else');
      return tx.clinicalNote.create({
        data: {
          tenantId, encounterId: note.encounterId, kind: note.kind, authorId: user.id, text: dto.text.trim(),
          supersedesId: id, amendmentReason: dto.reason.trim(),
        },
      });
    });
    await this.audit.record({ action: 'note.amend', resourceType: 'ClinicalNote', resourceId: created.id, tenantId, userId: user.id, metadata: { supersedes: id } }, meta);
    return created;
  }

  // ---- diagnoses -----------------------------------------------------------------------------

  @Post('encounters/:id/diagnoses')
  @RequirePermissions(PERMISSIONS.DIAGNOSIS_RECORD)
  async addDiagnosis(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateDiagnosisDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const enc = await this.ownOpenEncounter(id, user);
    if (dto.codingSystem && !dto.code) throw new BadRequestException('A coding system needs a code');
    const d = await this.prisma.diagnosis.create({
      data: {
        tenantId: enc.tenantId, encounterId: id, authorId: user.id, type: dto.type, code: dto.code, description: dto.description.trim(),
        codingSystem: dto.code ? (dto.codingSystem ?? 'ICD10') : undefined, // codes are validated as ICD-10-shaped, so that is the default
      },
    });
    await this.audit.record({ action: 'diagnosis.create', resourceType: 'Diagnosis', resourceId: d.id, tenantId: enc.tenantId, userId: user.id }, meta);
    return d;
  }

  @Post('diagnoses/:id/amend')
  @RequirePermissions(PERMISSIONS.DIAGNOSIS_RECORD)
  async amendDiagnosis(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AmendDiagnosisDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = tenantOf(user);
    const d = await this.prisma.diagnosis.findFirst({ where: { id, tenantId }, include: { encounter: true } });
    if (!d || !canAccessFacility(user, d.encounter.facilityId)) throw new NotFoundException('Diagnosis not found');
    if (d.encounter.doctorId !== user.id) throw new ForbiddenException('Only the encounter\'s doctor can amend diagnoses');
    if (d.supersededAt) throw new ConflictException('This diagnosis has already been amended; amend the latest version');
    if (!dto.description && !dto.code && !dto.codingSystem && !dto.type && dto.enteredInError === undefined) {
      throw new BadRequestException('Nothing to change');
    }
    if (dto.codingSystem && !(dto.code ?? d.code)) throw new BadRequestException('A coding system needs a code');

    const created = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.diagnosis.updateMany({ where: { id, supersededAt: null }, data: { supersededAt: this.clock.now() } });
      if (claimed.count !== 1) throw new ConflictException('This diagnosis was amended by someone else');
      return tx.diagnosis.create({
        data: {
          tenantId, encounterId: d.encounterId, authorId: user.id,
          type: dto.type ?? d.type, code: dto.code ?? d.code, codingSystem: dto.codingSystem ?? d.codingSystem, description: dto.description?.trim() ?? d.description,
          enteredInError: dto.enteredInError ?? d.enteredInError,
          supersedesId: id, amendmentReason: dto.reason.trim(),
        },
      });
    });
    await this.audit.record({ action: 'diagnosis.amend', resourceType: 'Diagnosis', resourceId: created.id, tenantId, userId: user.id, metadata: { supersedes: id } }, meta);
    if (d.encounter.status === 'COMPLETED') await this.fhir.enqueue('ENCOUNTER', d.encounterId);
    return created;
  }

  // ---- prescriptions -------------------------------------------------------------------------

  @Post('encounters/:id/prescriptions')
  @RequirePermissions(PERMISSIONS.PRESCRIPTION_CREATE)
  async prescribe(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreatePrescriptionDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const enc = await this.ownOpenEncounter(id, user);
    const catalogueIds = [...new Set(dto.items.map((i) => i.inventoryItemId).filter((x): x is string => !!x))];
    if (catalogueIds.length) {
      const found = await this.prisma.inventoryItem.count({ where: { id: { in: catalogueIds }, tenantId: enc.tenantId, isActive: true } });
      if (found !== catalogueIds.length) throw new BadRequestException('One or more medicines are not in the catalogue');
    }
    const rx = await this.prisma.prescription.create({
      data: {
        tenantId: enc.tenantId, facilityId: enc.facilityId, encounterId: id, patientId: enc.patientId, doctorId: user.id,
        status: dto.draft ? 'DRAFT' : 'ACTIVE', issuedAt: dto.draft ? null : this.clock.now(), advice: dto.advice?.trim() || null,
        items: { create: rxItems(dto.items) },
      },
      include: { items: { orderBy: { position: 'asc' } } },
    });
    await this.audit.record({
      action: dto.draft ? 'prescription.draft.create' : 'prescription.create', resourceType: 'Prescription', resourceId: rx.id,
      tenantId: enc.tenantId, userId: user.id, metadata: { items: rx.items.length },
    }, meta);
    if (!dto.draft) await this.fhir.enqueue('PRESCRIPTION', rx.id);
    return rx;
  }

  @Post('prescriptions/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.PRESCRIPTION_CREATE)
  async cancelPrescription(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = tenantOf(user);
    const rx = await this.prisma.prescription.findFirst({ where: { id, tenantId } });
    if (!rx || !canAccessFacility(user, rx.facilityId)) throw new NotFoundException('Prescription not found');
    if (rx.doctorId !== user.id) throw new ForbiddenException('Only the prescribing doctor can cancel it');
    // Atomic: loses the race against a pharmacist who just dispensed part of it.
    const claimed = await this.prisma.prescription.updateMany({
      where: { id, status: 'ACTIVE' },
      data: { status: 'CANCELLED', cancelReason: dto.reason.trim() },
    });
    if (claimed.count !== 1) throw new ConflictException('Only a prescription that has not been dispensed can be cancelled');
    await this.audit.record({ action: 'prescription.cancel', resourceType: 'Prescription', resourceId: id, tenantId, userId: user.id }, meta);
    await this.fhir.enqueue('PRESCRIPTION', id); // withdraws its document
    return this.prisma.prescription.findUniqueOrThrow({ where: { id }, include: { items: true } });
  }

  // ---- helpers -------------------------------------------------------------------------------

  private async loadEncounter(id: string, user: AuthUser) {
    const enc = await this.prisma.encounter.findFirst({ where: { id, tenantId: tenantOf(user) } });
    if (!enc || !canAccessFacility(user, enc.facilityId)) throw new NotFoundException('Encounter not found');
    return enc;
  }

  private async requireDepartment(departmentId: string, tenantId: string, facilityId: string) {
    const d = await this.prisma.department.findFirst({ where: { id: departmentId, tenantId, facilityId, isActive: true }, select: { id: true } });
    if (!d) throw new BadRequestException('Department not found in this facility');
  }

  private async completionState(enc: { id: string; departmentId: string | null }, departmentId?: string) {
    const [diagnoses, drafts, consultation, vitals, pending] = await Promise.all([
      this.prisma.diagnosis.findMany({ where: { encounterId: enc.id, supersededAt: null, enteredInError: false }, select: { code: true } }),
      this.prisma.prescription.count({ where: { encounterId: enc.id, status: 'DRAFT' } }),
      this.prisma.consultationRecord.findFirst({ where: { encounterId: enc.id, supersededAt: null }, select: { chiefComplaints: true, examination: true } }),
      this.prisma.vital.count({ where: { encounterId: enc.id, voidedAt: null } }),
      this.prisma.labOrder.count({ where: { encounterId: enc.id, status: { in: ['ORDERED', 'SAMPLE_COLLECTED', 'IN_PROCESS', 'RESULT_ENTERED'] } } }),
    ]);
    const blockers: { code: string; message: string }[] = [];
    if (diagnoses.length === 0) blockers.push({ code: 'NO_DIAGNOSIS', message: 'Record at least one diagnosis before completing the encounter' });
    if (drafts) blockers.push({ code: 'DRAFT_PRESCRIPTION', message: 'Issue or discard the draft prescription before completing the encounter' });

    const warnings: { code: string; message: string }[] = [];
    const complaints = Array.isArray(consultation?.chiefComplaints) ? consultation.chiefComplaints.length : 0;
    if (!complaints) warnings.push({ code: 'NO_CHIEF_COMPLAINT', message: 'No chief complaint recorded' });
    if (!consultation?.examination) warnings.push({ code: 'NO_EXAMINATION', message: 'No physical examination recorded' });
    if (!vitals) warnings.push({ code: 'NO_VITALS', message: 'No vitals recorded' });
    if (diagnoses.length && diagnoses.every((d) => !d.code)) warnings.push({ code: 'UNCODED_DIAGNOSIS', message: 'No diagnosis has a code' });
    if (!enc.departmentId && !departmentId) warnings.push({ code: 'NO_DEPARTMENT', message: 'No department recorded' });
    if (pending) warnings.push({ code: 'PENDING_INVESTIGATIONS', message: `${pending} ordered investigation${pending > 1 ? 's are' : ' is'} not approved yet` });
    return { blockers, warnings };
  }

  private async ownOpenEncounter(id: string, user: AuthUser) {
    const enc = await this.loadEncounter(id, user);
    if (enc.doctorId !== user.id) throw new ForbiddenException('Only the encounter\'s doctor can do this');
    if (enc.status !== 'OPEN') throw new ConflictException('This encounter is closed; use an amendment instead');
    return enc;
  }
}
