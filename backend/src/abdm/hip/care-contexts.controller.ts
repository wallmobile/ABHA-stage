import { ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Query, ServiceUnavailableException } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { CurrentUser, type AuthUser } from '../../common/auth.types';
import { requireFacility } from '../../common/facility-scope';
import { tenantOf } from '../../common/http';
import { PERMISSIONS } from '../../common/permissions';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../audit/audit.service';
import { Meta, type RequestMeta } from '../../common/auth.types';
import { FieldCrypto } from '../crypto';
import { AbdmSettings } from '../settings';
import { CareContextsService, SHAREABLE } from './care-contexts.service';
import { HipLinkingService } from './linking.service';

class SummaryQuery {
  @IsUUID() facilityId: string;
}

/**
 * Care contexts: the visits ABDM can find and link. They carry no clinical content (the display is the visit type,
 * date and facility), so ABHA desk staff may see them as well as clinical staff. Linking itself is a later step.
 */
@ApiTags('abdm')
@ApiBearerAuth()
@Controller({ version: '1' })
export class CareContextsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contexts: CareContextsService,
    private readonly linking: HipLinkingService,
    private readonly settings: AbdmSettings,
    private readonly crypto: FieldCrypto,
    private readonly audit: AuditService,
  ) {}

  private allow(user: AuthUser) {
    if (![PERMISSIONS.CLINICAL_READ, PERMISSIONS.ABHA_READ].some((p) => user.permissions.includes(p))) throw new ForbiddenException('Insufficient permissions');
  }

  private scope(user: AuthUser): Prisma.CareContextWhereInput {
    return { tenantId: tenantOf(user), ...(user.roles.includes('HOSPITAL_ADMIN') ? {} : { facilityId: { in: user.facilityIds } }) };
  }

  @Get('patients/:id/care-contexts')
  async forPatient(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    this.allow(user);
    const patient = await this.prisma.patient.findFirst({ where: { id, tenantId: tenantOf(user), deletedAt: null }, select: { id: true } });
    if (!patient) throw new NotFoundException('Patient not found');
    return { items: await this.contexts.forPatient({ ...this.scope(user), patientId: id }) };
  }

  /**
   * Starts linking now instead of waiting for the next record. Returns at once: the outcome arrives on ABDM's
   * callback and shows on the visit. Refuses only what cannot work, with the reason.
   */
  @Post('care-contexts/:id/link')
  @HttpCode(202)
  async link(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    if (![PERMISSIONS.ABHA_MANAGE, PERMISSIONS.CLINICAL_READ].some((p) => user.permissions.includes(p))) throw new ForbiddenException('Insufficient permissions');
    const cc = await this.prisma.careContext.findFirst({ where: { id, ...this.scope(user) } });
    if (!cc) throw new NotFoundException('Visit not found');
    if (this.settings.disabledReason) throw new ServiceUnavailableException(`ABDM is not available: ${this.settings.disabledReason}`);
    if (!cc.isActive) throw new ConflictException('This visit was cancelled and is never linked');
    if (cc.linkStatus === 'LINKED') throw new ConflictException('Already linked with ABDM');
    if (!(await this.prisma.abdmFacility.findFirst({ where: { facilityId: cc.facilityId, isActive: true } }))) {
      throw new ConflictException('This facility is not registered with ABDM (no HFR id mapped), so its visits cannot be linked');
    }
    if (!(await this.prisma.fhirDocument.count({ where: { careContextId: id, ...SHAREABLE } }))) {
      throw new ConflictException('This visit has no shareable record yet; linking it would promise records that do not exist');
    }
    await this.linking.requestLink(id);
    await this.audit.record({ action: 'abdm.link.request', resourceType: 'CareContext', resourceId: id, tenantId: cc.tenantId, userId: user.id }, meta);
    return { queued: true };
  }

  /** The consents ABDM sent for this patient and the transfers made under them. No consent detail, signature or record content. */
  @Get('patients/:id/abdm-consents')
  async consents(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    this.allow(user);
    const tenantId = tenantOf(user);
    const patient = await this.prisma.patient.findFirst({ where: { id, tenantId, deletedAt: null }, select: { id: true } });
    if (!patient) throw new NotFoundException('Patient not found');
    const rows = await this.prisma.consent.findMany({
      where: { patientId: id, tenantId, ...(user.roles.includes('HOSPITAL_ADMIN') ? {} : { facilityId: { in: user.facilityIds } }) }, orderBy: { receivedAt: 'desc' }, take: 50,
      select: {
        id: true, artefactId: true, status: true, signature: true, hiuName: true, purposeText: true, hiTypes: true, accessMode: true,
        rangeFrom: true, rangeTo: true, expiresAt: true, receivedAt: true, statusChangedAt: true, careContextRefs: true,
        transfers: { orderBy: { requestedAt: 'desc' }, select: { id: true, transactionId: true, status: true, reason: true, pageCount: true, pagesSent: true, requestedAt: true, completedAt: true, dataPushHost: true } },
      },
    });
    const now = new Date();
    return {
      consents: rows.map((c) => ({ ...c, careContextRefs: undefined, careContexts: c.careContextRefs.length, effectiveStatus: c.status === 'GRANTED' && c.expiresAt <= now ? 'EXPIRED' : c.status })),
    };
  }

  /** Where linking stands for a patient: their ABHA address, link tokens, and every call with its answer. No token values. */
  @Get('patients/:id/abdm-linking')
  async linkingState(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    this.allow(user);
    const tenantId = tenantOf(user);
    const patient = await this.prisma.patient.findFirst({ where: { id, tenantId, deletedAt: null }, select: { id: true, phone: true } });
    if (!patient) throw new NotFoundException('Patient not found');
    const facilities = user.roles.includes('HOSPITAL_ADMIN') ? undefined : { in: user.facilityIds };
    const [link, address, tokens, requests, inbound] = await Promise.all([
      this.prisma.patientAbha.findUnique({ where: { patientId: id } }),
      this.prisma.patientAbhaAddress.findFirst({ where: { patientId: id, unlinkedAt: null, environment: this.settings.mode }, orderBy: [{ preferred: 'desc' }, { linkedAt: 'desc' }] }),
      this.prisma.linkToken.findMany({
        where: { patientId: id, tenantId, facilityId: facilities }, orderBy: { requestedAt: 'desc' }, take: 10,
        select: { id: true, hipId: true, status: true, requestedAt: true, issuedAt: true, expiresAt: true, errorCode: true, errorMessage: true },
      }),
      this.prisma.hiecmRequest.findMany({
        where: { patientId: id, tenantId, facilityId: facilities }, orderBy: { sentAt: 'desc' }, take: 50,
        select: { id: true, requestId: true, operation: true, hipId: true, status: true, httpStatus: true, errorCode: true, errorMessage: true, careContextIds: true, sentAt: true, answeredAt: true },
      }),
      // Requests ABDM made on the patient's behalf (finding the facility, choosing visits, confirming with an OTP).
      this.prisma.inboundRequest.findMany({
        where: { patientId: id, tenantId, facilityId: facilities }, orderBy: { receivedAt: 'desc' }, take: 20,
        select: { id: true, requestId: true, kind: true, status: true, outcome: true, answerError: true, receivedAt: true, answeredAt: true },
      }),
    ]);
    let abhaAddress: string | null = null;
    if (link && link.environment === this.settings.mode && address && !this.settings.disabledReason) {
      try { abhaAddress = this.crypto.decrypt(address.addressEnc); } catch { abhaAddress = null; }
    }
    return {
      abdm: { mode: this.settings.mode, available: !this.settings.disabledReason, reason: this.settings.disabledReason ?? null },
      abhaAddress,
      // Without an ABHA address the patient is reached by ABDM's SMS on this number.
      smsTo: abhaAddress ? null : patient.phone.replace(/\D/g, '').slice(-10).replace(/^(\d{2})\d{5}/, '$1*****'),
      tokens, requests, inbound,
    };
  }

  @Get('care-contexts/summary')
  async summary(@Query() q: SummaryQuery, @CurrentUser() user: AuthUser) {
    this.allow(user);
    await requireFacility(this.prisma, user, q.facilityId);
    return this.contexts.summary({ tenantId: tenantOf(user), facilityId: q.facilityId });
  }
}
