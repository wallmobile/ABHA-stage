import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Inject, NotFoundException,
  Param, ParseUUIDPipe, Post, Put, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { CLOCK, type Clock } from '../common/clock';
import { canAccessFacility } from '../common/facility-scope';
import { isUnique, notFound, tenantOf } from '../common/http';
import { PERMISSIONS } from '../common/permissions';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FhirDocumentsService } from '../fhir/fhir-documents.service';
import { AllergyDto, AmendAllergyDto, AmendHistoryDto, ConsultationDto, EmrQuery, HistoryDto, PractitionerDto } from './emr.dto';

const clean = (v: string | undefined | null) => (v === undefined ? undefined : v === null ? null : v.trim() || null);

/**
 * Electronic medical record: practitioner details, patient history and allergies, and structured consultation
 * findings. Patient history and allergies are hospital-wide (safety information follows the patient across
 * facilities); consultation findings belong to an encounter and follow its facility rules.
 */
@ApiTags('emr')
@ApiBearerAuth()
@Controller({ version: '1' })
export class EmrController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly fhir: FhirDocumentsService,
  ) {}

  // ---- practitioner details ------------------------------------------------------------------

  @Get('users/:id/practitioner')
  @RequirePermissions(PERMISSIONS.USER_READ)
  async getPractitioner(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    const doctor = await this.doctor(id, user);
    // An empty object, not null: Nest sends null as an empty body, which clients cannot parse as JSON.
    return (await this.prisma.practitionerProfile.findUnique({ where: { userId: doctor.id } })) ?? {};
  }

  @Put('users/:id/practitioner')
  @RequirePermissions(PERMISSIONS.USER_MANAGE)
  async setPractitioner(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PractitionerDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const doctor = await this.doctor(id, user);
    const data = {
      qualification: dto.qualification.trim(), registrationNumber: dto.registrationNumber.trim().toUpperCase(),
      registrationCouncil: dto.registrationCouncil.trim(), specialty: clean(dto.specialty) ?? null, hprId: dto.hprId ?? null, updatedById: user.id,
    };
    try {
      const saved = await this.prisma.practitionerProfile.upsert({
        where: { userId: doctor.id }, create: { userId: doctor.id, tenantId: doctor.tenantId!, ...data }, update: data,
      });
      await this.audit.record({ action: 'practitioner.update', resourceType: 'User', resourceId: doctor.id, tenantId: doctor.tenantId, userId: user.id }, meta);
      return saved;
    } catch (e) {
      if (isUnique(e)) throw new ConflictException('Another doctor in this hospital has this registration number');
      throw e;
    }
  }

  // ---- patient record ------------------------------------------------------------------------

  /** Allergies and history, current entries first. With includeHistory, earlier versions too. */
  @Get('patients/:id/emr')
  @RequirePermissions(PERMISSIONS.CLINICAL_READ)
  async record(@Param('id', ParseUUIDPipe) id: string, @Query() q: EmrQuery, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const patient = await this.patient(id, user);
    const where = { tenantId: patient.tenantId, patientId: patient.id, ...(q.includeHistory ? {} : { supersededAt: null }) };
    const [allergies, history] = await Promise.all([
      this.prisma.allergy.findMany({ where, orderBy: { recordedAt: 'desc' } }),
      this.prisma.medicalHistoryEntry.findMany({ where, orderBy: { recordedAt: 'desc' } }),
    ]);
    const byKind = (k: string) => history.filter((h) => h.kind === k);
    await this.audit.record({ action: 'emr.read', resourceType: 'Patient', resourceId: id, tenantId: patient.tenantId, userId: user.id }, meta);
    return {
      patientId: patient.id,
      allergies,
      conditions: byKind('CONDITION'),
      surgeries: byKind('SURGERY'),
      familyHistory: byKind('FAMILY'),
      medications: byKind('MEDICATION'),
    };
  }

  @Post('patients/:id/allergies')
  @RequirePermissions(PERMISSIONS.HISTORY_RECORD)
  async addAllergy(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AllergyDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const patient = await this.patient(id, user);
    if (dto.encounterId) await this.encounterOf(dto.encounterId, patient.id, user);
    const a = await this.prisma.allergy.create({
      data: {
        tenantId: patient.tenantId, patientId: patient.id, substance: dto.substance.trim(), code: dto.code, category: dto.category,
        reaction: clean(dto.reaction), severity: dto.severity, criticality: dto.criticality, note: clean(dto.note),
        encounterId: dto.encounterId, recordedById: user.id, recordedAt: this.clock.now(),
      },
    });
    await this.audit.record({ action: 'allergy.create', resourceType: 'Allergy', resourceId: a.id, tenantId: patient.tenantId, userId: user.id }, meta);
    return a;
  }

  /** Corrections keep the original: a new version is written and the old one marked superseded. */
  @Post('allergies/:id/amend')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.HISTORY_RECORD)
  async amendAllergy(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AmendAllergyDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = tenantOf(user);
    const old = await this.prisma.allergy.findFirst({ where: { id, tenantId } });
    if (!old) throw notFound('Allergy');
    this.assertChange(dto);
    const created = await this.supersede('allergy', id, async (tx) =>
      tx.allergy.create({
        data: {
          tenantId, patientId: old.patientId, encounterId: old.encounterId, recordedById: user.id, recordedAt: this.clock.now(),
          substance: dto.substance?.trim() ?? old.substance, code: dto.code ?? old.code, category: dto.category ?? old.category,
          reaction: dto.reaction !== undefined ? clean(dto.reaction) : old.reaction, severity: dto.severity ?? old.severity,
          criticality: dto.criticality ?? old.criticality, status: dto.status ?? old.status,
          note: dto.note !== undefined ? clean(dto.note) : old.note, supersedesId: id, amendmentReason: dto.reason.trim(),
        },
      }));
    await this.audit.record({ action: 'allergy.amend', resourceType: 'Allergy', resourceId: created.id, tenantId, userId: user.id, metadata: { supersedes: id } }, meta);
    return created;
  }

  @Post('patients/:id/history')
  @RequirePermissions(PERMISSIONS.HISTORY_RECORD)
  async addHistory(@Param('id', ParseUUIDPipe) id: string, @Body() dto: HistoryDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const patient = await this.patient(id, user);
    if (dto.encounterId) await this.encounterOf(dto.encounterId, patient.id, user);
    if (dto.kind === 'FAMILY' && !dto.relationship?.trim()) throw new BadRequestException('Family history needs the relationship, e.g. FATHER');
    const h = await this.prisma.medicalHistoryEntry.create({
      data: {
        tenantId: patient.tenantId, patientId: patient.id, kind: dto.kind, description: dto.description.trim(), code: dto.code,
        onset: clean(dto.onset), relationship: clean(dto.relationship)?.toUpperCase(), status: dto.status, note: clean(dto.note),
        encounterId: dto.encounterId, recordedById: user.id, recordedAt: this.clock.now(),
      },
    });
    await this.audit.record({ action: 'history.create', resourceType: 'MedicalHistoryEntry', resourceId: h.id, tenantId: patient.tenantId, userId: user.id, metadata: { kind: dto.kind } }, meta);
    return h;
  }

  @Post('history/:id/amend')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.HISTORY_RECORD)
  async amendHistory(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AmendHistoryDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = tenantOf(user);
    const old = await this.prisma.medicalHistoryEntry.findFirst({ where: { id, tenantId } });
    if (!old) throw notFound('History entry');
    this.assertChange(dto);
    const created = await this.supersede('history', id, async (tx) =>
      tx.medicalHistoryEntry.create({
        data: {
          tenantId, patientId: old.patientId, kind: old.kind, encounterId: old.encounterId, recordedById: user.id, recordedAt: this.clock.now(),
          description: dto.description?.trim() ?? old.description, code: dto.code ?? old.code,
          onset: dto.onset !== undefined ? clean(dto.onset) : old.onset,
          relationship: dto.relationship !== undefined ? clean(dto.relationship)?.toUpperCase() : old.relationship,
          status: dto.status ?? old.status, note: dto.note !== undefined ? clean(dto.note) : old.note,
          supersedesId: id, amendmentReason: dto.reason.trim(),
        },
      }));
    await this.audit.record({ action: 'history.amend', resourceType: 'MedicalHistoryEntry', resourceId: created.id, tenantId, userId: user.id, metadata: { supersedes: id } }, meta);
    return created;
  }

  // ---- consultation findings -----------------------------------------------------------------

  /**
   * Chief complaints, symptoms, examination, observations and plan for one encounter, by its doctor. Every save is
   * a new version. Once the encounter is completed a save is an amendment and needs a reason.
   */
  @Put('encounters/:id/consultation')
  @RequirePermissions(PERMISSIONS.ENCOUNTER_MANAGE)
  async saveConsultation(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ConsultationDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = tenantOf(user);
    const enc = await this.prisma.encounter.findFirst({ where: { id, tenantId } });
    if (!enc || !canAccessFacility(user, enc.facilityId)) throw notFound('Encounter');
    if (enc.doctorId !== user.id) throw new ForbiddenException('Only the encounter\'s doctor can record its findings');
    const amending = enc.status !== 'OPEN';
    if (amending && !dto.reason?.trim()) throw new BadRequestException('The consultation is completed: give a reason for the amendment');
    const fields = {
      chiefComplaints: dto.chiefComplaints.map((c) => ({ complaint: c.complaint.trim(), ...(c.duration?.trim() ? { duration: c.duration.trim() } : {}) })),
      symptoms: clean(dto.symptoms) ?? null, examination: clean(dto.examination) ?? null,
      observations: clean(dto.observations) ?? null, treatmentPlan: clean(dto.treatmentPlan) ?? null,
    };
    if (!fields.chiefComplaints.length && !fields.symptoms && !fields.examination && !fields.observations && !fields.treatmentPlan) {
      throw new BadRequestException('Nothing to record');
    }
    try {
      const saved = await this.prisma.$transaction(async (tx) => {
        const current = await tx.consultationRecord.findFirst({ where: { encounterId: id, supersededAt: null } });
        if (current) {
          const claimed = await tx.consultationRecord.updateMany({ where: { id: current.id, supersededAt: null }, data: { supersededAt: this.clock.now() } });
          if (claimed.count !== 1) throw new ConflictException('The findings were changed by someone else; reload and try again');
        }
        return tx.consultationRecord.create({
          data: {
            tenantId, encounterId: id, authorId: user.id, createdAt: this.clock.now(), ...fields,
            supersedesId: current?.id, amendmentReason: amending ? dto.reason!.trim() : clean(dto.reason) ?? null,
          },
        });
      });
      await this.audit.record(
        { action: amending ? 'consultation.amend' : 'consultation.save', resourceType: 'Encounter', resourceId: id, tenantId, userId: user.id }, meta,
      );
      if (amending) await this.fhir.enqueue('ENCOUNTER', id);
      return saved;
    } catch (e) {
      if (isUnique(e)) throw new ConflictException('The findings were changed by someone else; reload and try again');
      throw e;
    }
  }

  // ---- helpers -------------------------------------------------------------------------------

  private async doctor(id: string, user: AuthUser) {
    const doctor = await this.prisma.user.findFirst({
      where: { id, deletedAt: null, tenantId: user.tenantId ?? { not: null }, roles: { some: { role: { name: 'DOCTOR' } } } },
      select: { id: true, tenantId: true },
    });
    if (!doctor) throw new NotFoundException('Doctor not found');
    return doctor;
  }

  private async patient(id: string, user: AuthUser) {
    const p = await this.prisma.patient.findFirst({ where: { id, tenantId: tenantOf(user), deletedAt: null }, select: { id: true, tenantId: true } });
    if (!p) throw notFound('Patient');
    return p;
  }

  private async encounterOf(encounterId: string, patientId: string, user: AuthUser) {
    const enc = await this.prisma.encounter.findFirst({ where: { id: encounterId, tenantId: tenantOf(user), patientId } });
    if (!enc || !canAccessFacility(user, enc.facilityId)) throw new BadRequestException('Encounter not found for this patient');
    return enc;
  }

  private assertChange(dto: object) {
    if (!Object.entries(dto).some(([k, v]) => k !== 'reason' && v !== undefined)) throw new BadRequestException('Nothing to change');
  }

  /** Marks the current version superseded and writes the new one, atomically; a second amender loses with 409. */
  private async supersede<T>(table: 'allergy' | 'history', id: string, write: (tx: Prisma.TransactionClient) => Promise<T>) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const delegate = (table === 'allergy' ? tx.allergy : tx.medicalHistoryEntry) as unknown as {
          updateMany(a: { where: object; data: object }): Promise<{ count: number }>;
        };
        const claimed = await delegate.updateMany({ where: { id, supersededAt: null }, data: { supersededAt: this.clock.now() } });
        if (claimed.count !== 1) throw new ConflictException('This entry has already been amended; amend the latest version');
        return write(tx);
      });
    } catch (e) {
      if (isUnique(e)) throw new ConflictException('This entry has already been amended; amend the latest version');
      throw e;
    }
  }
}
