import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Inject,
  NotFoundException, Param, ParseUUIDPipe, Post, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { CLOCK, type Clock } from '../common/clock';
import { canAccessFacility } from '../common/facility-scope';
import { isUnique, tenantOf } from '../common/http';
import { PERMISSIONS } from '../common/permissions';
import { PageQuery, pageArgs } from '../common/tenant-scope';
import { PrismaService } from '../prisma/prisma.service';
import {
  AmendDiagnosisDto, AmendNoteDto, CancelDto, CompleteEncounterDto, CreateDiagnosisDto, CreateNoteDto,
  CreatePrescriptionDto, HistoryQuery, RecordVitalsDto, StartEncounterDto, VoidVitalDto,
} from './clinical.dto';

@ApiTags('clinical')
@ApiBearerAuth()
@Controller({ version: '1' })
export class ClinicalController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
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

    try {
      const encounter = await this.prisma.$transaction(async (tx) => {
        const e = await tx.encounter.create({
          data: {
            tenantId, facilityId: appt.facilityId, patientId: appt.patientId, doctorId: user.id, appointmentId: appt.id,
            startedAt: this.clock.now(),
          },
        });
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
        vitals: { orderBy: { recordedAt: 'asc' } },
        notes: { where: live, orderBy: { createdAt: 'asc' } },
        diagnoses: { where: live, orderBy: { createdAt: 'asc' } },
        prescriptions: { include: { items: true }, orderBy: { createdAt: 'asc' } },
        labOrders: {
          orderBy: { createdAt: 'asc' },
          include: { results: { where: { supersededAt: null } } },
        },
      },
    });
    // Unapproved lab results are not clinical facts yet; clinicians only see approved ones.
    for (const o of full.labOrders) if (o.status !== 'APPROVED') o.results = [];
    await this.audit.record({ action: 'encounter.read', resourceType: 'Encounter', resourceId: id, tenantId: enc.tenantId, userId: user.id }, meta);
    return full;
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
        include: { diagnoses: { where: { supersededAt: null, enteredInError: false }, select: { description: true, code: true, type: true } } },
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
    const diagnoses = await this.prisma.diagnosis.count({
      where: { encounterId: id, supersededAt: null, enteredInError: false },
    });
    if (diagnoses === 0) throw new ConflictException('Record at least one diagnosis before completing the encounter');
    if (dto.followUpDate && new Date(`${dto.followUpDate}T00:00:00Z`) < new Date(this.clock.now().toISOString().slice(0, 10))) {
      throw new BadRequestException('followUpDate cannot be in the past');
    }

    const done = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.encounter.updateMany({
        where: { id, status: 'OPEN', version: enc.version },
        data: {
          status: 'COMPLETED', completedAt: this.clock.now(), version: { increment: 1 },
          followUpInstructions: dto.followUpInstructions?.trim(),
          followUpDate: dto.followUpDate ? new Date(`${dto.followUpDate}T00:00:00Z`) : undefined,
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
      return tx.encounter.findUniqueOrThrow({ where: { id } });
    });
    await this.audit.record({ action: 'encounter.complete', resourceType: 'Encounter', resourceId: id, tenantId: enc.tenantId, userId: user.id }, meta);
    return done;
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
    const d = await this.prisma.diagnosis.create({
      data: { tenantId: enc.tenantId, encounterId: id, authorId: user.id, type: dto.type, code: dto.code, description: dto.description.trim() },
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
    if (!dto.description && !dto.code && !dto.type && dto.enteredInError === undefined) {
      throw new BadRequestException('Nothing to change');
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.diagnosis.updateMany({ where: { id, supersededAt: null }, data: { supersededAt: this.clock.now() } });
      if (claimed.count !== 1) throw new ConflictException('This diagnosis was amended by someone else');
      return tx.diagnosis.create({
        data: {
          tenantId, encounterId: d.encounterId, authorId: user.id,
          type: dto.type ?? d.type, code: dto.code ?? d.code, description: dto.description?.trim() ?? d.description,
          enteredInError: dto.enteredInError ?? d.enteredInError,
          supersedesId: id, amendmentReason: dto.reason.trim(),
        },
      });
    });
    await this.audit.record({ action: 'diagnosis.amend', resourceType: 'Diagnosis', resourceId: created.id, tenantId, userId: user.id, metadata: { supersedes: id } }, meta);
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
        items: { create: dto.items.map((i) => ({ ...i, medicineName: i.medicineName.trim() })) },
      },
      include: { items: true },
    });
    await this.audit.record({ action: 'prescription.create', resourceType: 'Prescription', resourceId: rx.id, tenantId: enc.tenantId, userId: user.id, metadata: { items: rx.items.length } }, meta);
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
    return this.prisma.prescription.findUniqueOrThrow({ where: { id }, include: { items: true } });
  }

  // ---- helpers -------------------------------------------------------------------------------

  private async loadEncounter(id: string, user: AuthUser) {
    const enc = await this.prisma.encounter.findFirst({ where: { id, tenantId: tenantOf(user) } });
    if (!enc || !canAccessFacility(user, enc.facilityId)) throw new NotFoundException('Encounter not found');
    return enc;
  }

  private async ownOpenEncounter(id: string, user: AuthUser) {
    const enc = await this.loadEncounter(id, user);
    if (enc.doctorId !== user.id) throw new ForbiddenException('Only the encounter\'s doctor can do this');
    if (enc.status !== 'OPEN') throw new ConflictException('This encounter is closed; use an amendment instead');
    return enc;
  }
}
