import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, GoneException, HttpCode, Inject,
  NotFoundException, Param, ParseUUIDPipe, Post, Res, StreamableFile, UnsupportedMediaTypeException, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { CLOCK, type Clock } from '../common/clock';
import { canAccessFacility } from '../common/facility-scope';
import { tenantOf } from '../common/http';
import { PERMISSIONS, type PermissionKey } from '../common/permissions';
import type { AttachmentKind } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { FILE_STORE, detectContentType, safeFileName, type FileStore } from './file-store';

/** Largest accepted file. Scanned reports and phone photos fit comfortably; DICOM studies are out of scope. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

interface Upload { buffer: Buffer; originalname: string; size: number }

class UploadDto {
  @ApiPropertyOptional({ description: 'Shown in lists; defaults to the file name.' }) @IsOptional() @IsString() @MaxLength(120) title?: string;
  @ApiPropertyOptional({ enum: ['REPORT', 'IMAGE', 'DOCUMENT'] }) @IsOptional() @IsIn(['REPORT', 'IMAGE', 'DOCUMENT']) kind?: AttachmentKind;
}

class RemoveDto {
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

const uploadBody = {
  schema: {
    type: 'object',
    required: ['file'],
    properties: { file: { type: 'string', format: 'binary' }, title: { type: 'string' }, kind: { type: 'string', enum: ['REPORT', 'IMAGE', 'DOCUMENT'] } },
  },
};

export const attachmentSummary = {
  id: true, kind: true, title: true, fileName: true, contentType: true, sizeBytes: true, createdAt: true, uploadedById: true,
} as const;

/**
 * Report files for lab orders, and documents added during an encounter (for example reports the patient brought).
 *
 * - PDF, PNG and JPEG only, recognised from the bytes; at most 10 MB.
 * - Stored encrypted; served only through this API, never by a public URL.
 * - A lab order's files follow its result: lab staff add them while working on it, clinicians see them only
 *   once the result is approved. After approval they are changed through "amend result", which reopens the order.
 * - Removing a file hides it and records why; the bytes are kept.
 */
@ApiTags('attachments')
@ApiBearerAuth()
@Controller({ version: '1' })
export class AttachmentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(FILE_STORE) private readonly store: FileStore,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Post('lab-orders/:id/attachments')
  @ApiConsumes('multipart/form-data')
  @ApiBody(uploadBody)
  @RequirePermissions(PERMISSIONS.LAB_RESULT_RECORD)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1 } }))
  async uploadToOrder(
    @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Upload | undefined, @Body() dto: UploadDto,
    @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta,
  ) {
    const order = await this.prisma.labOrder.findFirst({ where: { id, tenantId: tenantOf(user) } });
    if (!order || !canAccessFacility(user, order.facilityId)) throw new NotFoundException('Lab order not found');
    if (order.status !== 'IN_PROCESS' && order.status !== 'RESULT_ENTERED') {
      throw new ConflictException(
        order.status === 'APPROVED' ? 'This result is approved; amend the result to change its files' : 'Files can be added once processing has started',
      );
    }
    return this.save(file, dto, user, meta, { tenantId: order.tenantId, facilityId: order.facilityId, patientId: order.patientId, labOrderId: id }, 'REPORT');
  }

  @Post('encounters/:id/attachments')
  @ApiConsumes('multipart/form-data')
  @ApiBody(uploadBody)
  @RequirePermissions(PERMISSIONS.HISTORY_RECORD)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1 } }))
  async uploadToEncounter(
    @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Upload | undefined, @Body() dto: UploadDto,
    @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta,
  ) {
    const enc = await this.prisma.encounter.findFirst({ where: { id, tenantId: tenantOf(user) } });
    if (!enc || !canAccessFacility(user, enc.facilityId)) throw new NotFoundException('Encounter not found');
    if (enc.status !== 'OPEN') throw new ConflictException('This encounter is closed');
    return this.save(file, dto, user, meta, { tenantId: enc.tenantId, facilityId: enc.facilityId, patientId: enc.patientId, encounterId: id }, 'DOCUMENT');
  }

  @Get('attachments/:id')
  async download(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta, @Res({ passthrough: true }) res: Response) {
    const a = await this.visible(id, user);
    if (a.removedAt) throw new GoneException('This file was removed');
    const data = await this.store.get(a.storageKey);
    await this.audit.record({ action: 'attachment.download', resourceType: 'Attachment', resourceId: id, tenantId: a.tenantId, userId: user.id }, meta);
    res.setHeader('Content-Disposition', `inline; filename="${a.fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Opened directly in the browser: no scripts, no requests, whatever the file contains.
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
    return new StreamableFile(data, { type: a.contentType, length: data.length });
  }

  @Post('attachments/:id/remove')
  @HttpCode(200)
  async remove(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RemoveDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const a = await this.visible(id, user);
    if (a.uploadedById !== user.id) throw new ForbiddenException('Only the person who added a file can remove it');
    if (a.labOrder?.status === 'APPROVED') throw new ConflictException('This result is approved; amend the result first');
    if (a.encounter && a.encounter.status !== 'OPEN') throw new ConflictException('This encounter is closed');
    const claimed = await this.prisma.attachment.updateMany({
      where: { id, removedAt: null },
      data: { removedAt: this.clock.now(), removedById: user.id, removedReason: dto.reason.trim() },
    });
    if (claimed.count !== 1) throw new ConflictException('This file was already removed');
    await this.audit.record({ action: 'attachment.remove', resourceType: 'Attachment', resourceId: id, tenantId: a.tenantId, userId: user.id }, meta);
    return this.prisma.attachment.findUniqueOrThrow({ where: { id }, select: { ...attachmentSummary, removedAt: true, removedReason: true } });
  }

  // ---- helpers -------------------------------------------------------------------------------

  private async save(
    file: Upload | undefined, dto: UploadDto, user: AuthUser, meta: RequestMeta,
    owner: { tenantId: string; facilityId: string; patientId: string; labOrderId?: string; encounterId?: string }, defaultKind: AttachmentKind,
  ) {
    if (!file?.buffer?.length) throw new BadRequestException('Choose a file to upload');
    const contentType = detectContentType(file.buffer);
    if (!contentType) throw new UnsupportedMediaTypeException('Only PDF, PNG and JPEG files can be uploaded');
    const fileName = safeFileName(file.originalname, contentType);
    const stored = await this.store.put(file.buffer);
    const a = await this.prisma.attachment.create({
      data: {
        ...owner, kind: dto.kind ?? (contentType === 'application/pdf' ? defaultKind : 'IMAGE'),
        title: dto.title?.trim() || fileName, fileName, contentType, sizeBytes: file.size, sha256: stored.sha256, storageKey: stored.key,
        uploadedById: user.id,
      },
      select: attachmentSummary,
    });
    await this.audit.record({
      action: 'attachment.upload', resourceType: 'Attachment', resourceId: a.id, tenantId: owner.tenantId, userId: user.id,
      metadata: { labOrderId: owner.labOrderId ?? null, encounterId: owner.encounterId ?? null, contentType, sizeBytes: file.size },
    }, meta);
    return a;
  }

  /**
   * Finds a file the user may see. Clinical staff see encounter documents and approved lab files; lab staff see
   * lab files at any stage. Anything else is reported as not found.
   */
  private async visible(id: string, user: AuthUser) {
    const a = await this.prisma.attachment.findFirst({
      where: { id, tenantId: tenantOf(user) },
      include: { labOrder: { select: { status: true } }, encounter: { select: { status: true } } },
    });
    if (!a || !canAccessFacility(user, a.facilityId)) throw new NotFoundException('File not found');
    const has = (p: PermissionKey) => user.permissions.includes(p);
    const allowed = a.labOrder
      ? has(PERMISSIONS.LAB_RESULT_RECORD) || (has(PERMISSIONS.CLINICAL_READ) && a.labOrder.status === 'APPROVED')
      : has(PERMISSIONS.CLINICAL_READ);
    if (!allowed) throw new NotFoundException('File not found');
    return a;
  }
}
