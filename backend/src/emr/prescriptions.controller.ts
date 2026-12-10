import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Inject,
  NotFoundException, Param, ParseUUIDPipe, Post, Put, Res, StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { CLOCK, type Clock } from '../common/clock';
import { canAccessFacility } from '../common/facility-scope';
import { tenantOf } from '../common/http';
import { PERMISSIONS } from '../common/permissions';
import { PrismaService } from '../prisma/prisma.service';
import { FhirDocumentsService } from '../fhir/fhir-documents.service';
import { DraftPrescriptionDto, PrescriptionItemDto, RevisePrescriptionDto } from '../clinical/clinical.dto';
import { renderPrescriptionPdf } from './prescription-pdf';

export const rxItems = (list: PrescriptionItemDto[]) =>
  list.map((i, position) => ({
    position,
    medicineName: i.medicineName.trim(), inventoryItemId: i.inventoryItemId ?? null, dose: i.dose.trim(), frequency: i.frequency.trim(),
    durationDays: i.durationDays, quantity: i.quantity, instructions: i.instructions?.trim() || null, route: i.route ?? null, timing: i.timing ?? null,
  }));

/**
 * Prescription drafts, revisions and the printable copy. Creating and cancelling stay in ClinicalController
 * (POST /encounters/:id/prescriptions still issues directly, as the pharmacy and existing clients expect).
 *
 * - A draft is invisible to the pharmacy; it can be edited, issued or discarded until the encounter is completed.
 * - A revision replaces an issued prescription that has not been dispensed: the old version is cancelled and the
 *   new one points to it. A partly dispensed prescription cannot be revised.
 */
@ApiTags('prescriptions')
@ApiBearerAuth()
@Controller({ version: '1' })
export class PrescriptionsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly fhir: FhirDocumentsService,
  ) {}

  @Put('prescriptions/:id/draft')
  @RequirePermissions(PERMISSIONS.PRESCRIPTION_CREATE)
  async updateDraft(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DraftPrescriptionDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const rx = await this.ownDraft(id, user);
    await this.checkCatalogue(rx.tenantId, dto.items);
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.prescription.updateMany({ where: { id, status: 'DRAFT' }, data: { advice: dto.advice?.trim() || null } });
      if (claimed.count !== 1) throw new ConflictException('This prescription is no longer a draft');
      await tx.prescriptionItem.deleteMany({ where: { prescriptionId: id } });
      await tx.prescriptionItem.createMany({ data: rxItems(dto.items).map((i) => ({ ...i, prescriptionId: id })) });
    });
    await this.audit.record({ action: 'prescription.draft.update', resourceType: 'Prescription', resourceId: id, tenantId: rx.tenantId, userId: user.id, metadata: { items: dto.items.length } }, meta);
    return this.load(id);
  }

  @Post('prescriptions/:id/issue')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.PRESCRIPTION_CREATE)
  async issue(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const rx = await this.ownDraft(id, user);
    if (!(await this.prisma.prescriptionItem.count({ where: { prescriptionId: id } }))) throw new BadRequestException('Add at least one medicine first');
    const claimed = await this.prisma.prescription.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'ACTIVE', issuedAt: this.clock.now() } });
    if (claimed.count !== 1) throw new ConflictException('This prescription is no longer a draft');
    await this.audit.record({ action: 'prescription.issue', resourceType: 'Prescription', resourceId: id, tenantId: rx.tenantId, userId: user.id }, meta);
    await this.fhir.enqueue('PRESCRIPTION', id);
    return this.load(id);
  }

  @Delete('prescriptions/:id/draft')
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.PRESCRIPTION_CREATE)
  async discard(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const rx = await this.ownDraft(id, user);
    // A draft was never valid, so it is removed rather than kept as cancelled. The audit log keeps the fact.
    const gone = await this.prisma.prescription.deleteMany({ where: { id, status: 'DRAFT' } });
    if (gone.count !== 1) throw new ConflictException('This prescription is no longer a draft');
    await this.audit.record({ action: 'prescription.draft.discard', resourceType: 'Prescription', resourceId: id, tenantId: rx.tenantId, userId: user.id }, meta);
  }

  @Post('prescriptions/:id/revise')
  @RequirePermissions(PERMISSIONS.PRESCRIPTION_CREATE)
  async revise(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RevisePrescriptionDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const rx = await this.find(id, user);
    if (rx.doctorId !== user.id) throw new ForbiddenException('Only the prescribing doctor can revise it');
    if (rx.supersededAt) throw new ConflictException('This version has already been revised; revise the latest version');
    if (rx.status !== 'ACTIVE') {
      throw new ConflictException(
        rx.status === 'DRAFT' ? 'A draft is edited, not revised' : `A ${rx.status.toLowerCase().replace('_', ' ')} prescription cannot be revised; write a new one`,
      );
    }
    await this.checkCatalogue(rx.tenantId, dto.items);
    const now = this.clock.now();
    const reason = dto.reason.trim();
    const created = await this.prisma.$transaction(async (tx) => {
      // Loses the race against a pharmacist dispensing the old version at the same moment.
      const claimed = await tx.prescription.updateMany({
        where: { id, status: 'ACTIVE', supersededAt: null },
        data: { status: 'CANCELLED', supersededAt: now, cancelReason: `Replaced by a revision: ${reason}` },
      });
      if (claimed.count !== 1) throw new ConflictException('This prescription changed (dispensed or revised); reload and try again');
      return tx.prescription.create({
        data: {
          tenantId: rx.tenantId, facilityId: rx.facilityId, encounterId: rx.encounterId, patientId: rx.patientId, doctorId: user.id,
          status: 'ACTIVE', issuedAt: now, version: rx.version + 1, supersedesId: id, amendmentReason: reason,
          advice: dto.advice === undefined ? rx.advice : dto.advice.trim() || null,
          items: { create: rxItems(dto.items) },
        },
      });
    });
    await this.audit.record({ action: 'prescription.revise', resourceType: 'Prescription', resourceId: created.id, tenantId: rx.tenantId, userId: user.id, metadata: { supersedes: id } }, meta);
    // New document for the revision, the replaced one withdrawn, and the visit's consultation document refreshed.
    for (const [type, sid] of [['PRESCRIPTION', created.id], ['PRESCRIPTION', id], ['ENCOUNTER', rx.encounterId]] as const) await this.fhir.enqueue(type, sid);
    return this.load(created.id);
  }

  /** The printable copy. Clinical staff and the pharmacy can print it; drafts cannot be printed. */
  @Get('prescriptions/:id/pdf')
  @ApiProduces('application/pdf')
  async pdf(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    if (![PERMISSIONS.CLINICAL_READ, PERMISSIONS.PRESCRIPTION_READ].some((p) => user.permissions.includes(p))) {
      throw new ForbiddenException('Insufficient permissions');
    }
    const rx = await this.prisma.prescription.findFirst({
      where: { id, tenantId: tenantOf(user) },
      include: {
        items: { orderBy: { position: 'asc' } },
        revisedBy: { select: { id: true } },
        encounter: {
          include: {
            patient: true,
            diagnoses: { where: { supersededAt: null, enteredInError: false }, orderBy: { createdAt: 'asc' } },
          },
        },
      },
    });
    if (!rx || !canAccessFacility(user, rx.facilityId)) throw new NotFoundException('Prescription not found');
    if (rx.status === 'DRAFT' || !rx.issuedAt) throw new ConflictException('A draft cannot be printed; issue it first');

    const [facility, tenant, doctor, profile, allergies] = await Promise.all([
      this.prisma.facility.findUniqueOrThrow({ where: { id: rx.facilityId } }),
      this.prisma.tenant.findUniqueOrThrow({ where: { id: rx.tenantId } }),
      this.prisma.user.findUniqueOrThrow({ where: { id: rx.doctorId }, select: { fullName: true } }),
      this.prisma.practitionerProfile.findUnique({ where: { userId: rx.doctorId } }),
      this.prisma.allergy.findMany({ where: { patientId: rx.patientId, tenantId: rx.tenantId, supersededAt: null, status: 'ACTIVE' }, orderBy: { recordedAt: 'asc' } }),
    ]);
    const pdf = renderPrescriptionPdf({
      hospitalName: tenant.name,
      facility: { name: facility.name, address: facility.address, timezone: facility.timezone },
      doctor: { fullName: doctor.fullName, ...profile },
      patient: rx.encounter.patient,
      rx: {
        id: rx.id, version: rx.version, status: rx.status, issuedAt: rx.issuedAt, advice: rx.advice, amendmentReason: rx.amendmentReason,
        cancelReason: rx.cancelReason, replaced: !!rx.revisedBy,
      },
      items: rx.items,
      diagnoses: rx.encounter.diagnoses.map((d) => (d.code ? `${d.description} (${d.code})` : d.description)),
      allergies: allergies.map((a) => (a.reaction ? `${a.substance} (${a.reaction})` : a.substance)),
      followUp: { date: rx.encounter.followUpDate, instructions: rx.encounter.followUpInstructions },
    });
    await this.audit.record({ action: 'prescription.print', resourceType: 'Prescription', resourceId: id, tenantId: rx.tenantId, userId: user.id }, meta);
    res.setHeader('Content-Disposition', `inline; filename="prescription-${rx.encounter.patient.uhid}-v${rx.version}.pdf"`);
    return new StreamableFile(pdf, { type: 'application/pdf' });
  }

  // ---- helpers -------------------------------------------------------------------------------

  private async find(id: string, user: AuthUser) {
    const rx = await this.prisma.prescription.findFirst({ where: { id, tenantId: tenantOf(user) }, include: { encounter: { select: { status: true } } } });
    if (!rx || !canAccessFacility(user, rx.facilityId)) throw new NotFoundException('Prescription not found');
    return rx;
  }

  private async ownDraft(id: string, user: AuthUser) {
    const rx = await this.find(id, user);
    if (rx.doctorId !== user.id) throw new ForbiddenException('Only the prescribing doctor can change it');
    if (rx.status !== 'DRAFT') throw new ConflictException('This prescription is no longer a draft');
    if (rx.encounter.status !== 'OPEN') throw new ConflictException('This encounter is closed');
    return rx;
  }

  private async checkCatalogue(tenantId: string, list: PrescriptionItemDto[]) {
    const ids = [...new Set(list.map((i) => i.inventoryItemId).filter((x): x is string => !!x))];
    if (!ids.length) return;
    const found = await this.prisma.inventoryItem.count({ where: { id: { in: ids }, tenantId, isActive: true } });
    if (found !== ids.length) throw new BadRequestException('One or more medicines are not in the catalogue');
  }

  private load(id: string) {
    return this.prisma.prescription.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { position: 'asc' } } } });
  }
}
