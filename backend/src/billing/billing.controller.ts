import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Headers, HttpCode,
  NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength,
  ValidateNested,
} from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { canAccessFacility, requireFacility } from '../common/facility-scope';
import { isUnique, parseIdempotencyKey, tenantOf } from '../common/http';
import { PERMISSIONS } from '../common/permissions';
import { PageQuery, pageArgs } from '../common/tenant-scope';
import type { InvoiceStatus, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const MAX_UNIT_PRICE = 100_000_00; // INR 1,00,000 in paise per line unit
/**
 * INR 1,00,00,000 in paise. Money columns are 32-bit integers (largest about INR 2.1 crore), so a larger line or
 * invoice used to fail with a server error. Raising this needs the money columns widened to BIGINT first.
 */
const MAX_INVOICE_TOTAL = 1_00_00_000_00;

class LineDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(200) description: string;
  @ApiProperty() @IsInt() @Min(1) @Max(1000) quantity: number;
  @ApiProperty({ description: 'Minor units (paise).' }) @IsInt() @Min(0) @Max(MAX_UNIT_PRICE) unitPrice: number;
}

class CreateInvoiceDto {
  @ApiProperty() @IsUUID() facilityId: string;
  @ApiProperty() @IsUUID() patientId: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() encounterId?: string;
  @ApiProperty({ type: [LineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => LineDto) items: LineDto[];
}

class ReplaceItemsDto {
  @ApiProperty() @IsInt() @Min(1) version: number;
  @ApiProperty({ type: [LineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => LineDto) items: LineDto[];
}

class PaymentDto {
  @ApiProperty({ description: 'Minor units (paise).' }) @IsInt() @Min(1) @Max(1_000_000_000) amount: number;
  @ApiProperty({ enum: ['CASH', 'CARD', 'UPI'] }) @IsIn(['CASH', 'CARD', 'UPI']) method: 'CASH' | 'CARD' | 'UPI';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) reference?: string;
}

class ReasonDto {
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

class RefundRequestDto extends ReasonDto {
  @ApiProperty() @IsInt() @Min(1) @Max(1_000_000_000) amount: number;
}

class DecisionDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) note?: string;
}

class RefundListQuery extends PageQuery {
  @IsOptional() @IsUUID() facilityId?: string;
  @IsOptional() @IsIn(['REQUESTED', 'APPROVED', 'REJECTED']) status?: 'REQUESTED' | 'APPROVED' | 'REJECTED';
}

class InvoiceListQuery extends PageQuery {
  @IsOptional() @IsUUID() facilityId?: string;
  @IsOptional() @IsUUID() patientId?: string;
  @IsOptional() @IsIn(['DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID', 'CANCELLED']) status?: InvoiceStatus;
}

const detail = {
  items: true,
  payments: { orderBy: { createdAt: 'asc' } },
  refunds: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.InvoiceInclude;

const pad = (n: number, w = 6) => String(n).padStart(w, '0');

@ApiTags('billing')
@ApiBearerAuth()
@Controller({ version: '1' })
export class BillingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ---- invoices ------------------------------------------------------------------------------

  @Post('invoices')
  @RequirePermissions(PERMISSIONS.INVOICE_MANAGE)
  async create(@Body() dto: CreateInvoiceDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const facility = await requireFacility(this.prisma, user, dto.facilityId);
    const patient = await this.prisma.patient.findFirst({ where: { id: dto.patientId, tenantId: facility.tenantId, deletedAt: null }, select: { id: true } });
    if (!patient) throw new NotFoundException('Patient not found');
    if (dto.encounterId) {
      const enc = await this.prisma.encounter.findFirst({ where: { id: dto.encounterId, tenantId: facility.tenantId, patientId: patient.id }, select: { id: true } });
      if (!enc) throw new NotFoundException('Encounter not found for this patient');
    }
    const items = this.lines(dto.items);
    const invoice = await this.prisma.invoice.create({
      data: {
        tenantId: facility.tenantId, facilityId: facility.id, patientId: patient.id, encounterId: dto.encounterId,
        createdById: user.id, total: items.reduce((s, i) => s + i.lineTotal, 0), items: { create: items },
      },
      include: detail,
    });
    await this.audit.record({ action: 'invoice.create', resourceType: 'Invoice', resourceId: invoice.id, tenantId: facility.tenantId, userId: user.id }, meta);
    return this.present(invoice);
  }

  @Get('invoices')
  @RequirePermissions(PERMISSIONS.INVOICE_MANAGE)
  async list(@Query() q: InvoiceListQuery, @CurrentUser() user: AuthUser) {
    const tenantId = tenantOf(user);
    const where: Prisma.InvoiceWhereInput = { tenantId };
    if (q.facilityId) {
      await requireFacility(this.prisma, user, q.facilityId);
      where.facilityId = q.facilityId;
    } else if (!user.roles.includes('HOSPITAL_ADMIN')) {
      where.facilityId = { in: user.facilityIds };
    }
    if (q.patientId) where.patientId = q.patientId;
    if (q.status) where.status = q.status;
    const [rows, total] = await Promise.all([
      this.prisma.invoice.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(q) }),
      this.prisma.invoice.count({ where }),
    ]);
    return { items: rows.map((r) => ({ ...r, balance: r.total - r.amountPaid })), total, page: q.page, pageSize: q.pageSize };
  }

  @Get('invoices/:id')
  @RequirePermissions(PERMISSIONS.INVOICE_MANAGE)
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.present(await this.find(id, user));
  }

  @Patch('invoices/:id')
  @RequirePermissions(PERMISSIONS.INVOICE_MANAGE)
  async replaceItems(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReplaceItemsDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const inv = await this.find(id, user);
    if (inv.status !== 'DRAFT') throw new ConflictException('Only draft invoices can be edited; issued invoices are final');
    const items = this.lines(dto.items);
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.invoice.updateMany({
        where: { id, status: 'DRAFT', version: dto.version },
        data: { total: items.reduce((s, i) => s + i.lineTotal, 0), version: { increment: 1 } },
      });
      if (claimed.count !== 1) throw new ConflictException('Invoice changed; reload and try again');
      await tx.invoiceItem.deleteMany({ where: { invoiceId: id } });
      await tx.invoiceItem.createMany({ data: items.map((i) => ({ ...i, invoiceId: id })) });
    });
    await this.audit.record({ action: 'invoice.edit', resourceType: 'Invoice', resourceId: id, tenantId: inv.tenantId, userId: user.id }, meta);
    return this.present(await this.find(id, user));
  }

  @Post('invoices/:id/issue')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.INVOICE_MANAGE)
  async issue(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const inv = await this.find(id, user);
    if (inv.status !== 'DRAFT') throw new ConflictException('Invoice is not a draft');
    if (inv.total <= 0) throw new BadRequestException('An invoice with a zero total cannot be issued');

    await this.prisma.$transaction(async (tx) => {
      const seq = await this.nextNumber(tx, inv.tenantId, 'invoice');
      const claimed = await tx.invoice.updateMany({
        where: { id, status: 'DRAFT' },
        data: { status: 'ISSUED', number: `INV-${pad(seq)}`, issuedAt: new Date(), version: { increment: 1 } },
      });
      if (claimed.count !== 1) throw new ConflictException('Invoice changed; reload and try again');
    });
    await this.audit.record({ action: 'invoice.issue', resourceType: 'Invoice', resourceId: id, tenantId: inv.tenantId, userId: user.id }, meta);
    return this.present(await this.find(id, user));
  }

  @Post('invoices/:id/cancel')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.INVOICE_MANAGE)
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const inv = await this.find(id, user);
    // Cancelling money that was taken would hide it; that has to go through refunds.
    const claimed = await this.prisma.invoice.updateMany({
      where: { id, status: { in: ['DRAFT', 'ISSUED'] }, amountPaid: 0 },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: dto.reason.trim(), version: { increment: 1 } },
    });
    if (claimed.count !== 1) throw new ConflictException('Only unpaid draft or issued invoices can be cancelled; refund payments first');
    await this.audit.record({ action: 'invoice.cancel', resourceType: 'Invoice', resourceId: id, tenantId: inv.tenantId, userId: user.id }, meta);
    return this.present(await this.find(id, user));
  }

  // ---- payments ------------------------------------------------------------------------------

  @Post('invoices/:id/payments')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @RequirePermissions(PERMISSIONS.PAYMENT_RECORD)
  async pay(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PaymentDto,
    @Headers('idempotency-key') rawKey: string | undefined,
    @CurrentUser() user: AuthUser,
    @Meta() meta: RequestMeta,
  ) {
    const key = parseIdempotencyKey(rawKey);
    const inv = await this.find(id, user);

    if (key) {
      const prior = await this.prisma.payment.findFirst({ where: { tenantId: inv.tenantId, idempotencyKey: key } });
      if (prior) {
        if (prior.invoiceId !== id || prior.amount !== dto.amount || prior.method !== dto.method) {
          throw new ConflictException('Idempotency-Key was already used for a different payment');
        }
        return prior; // a retried request must never charge twice
      }
    }

    try {
      const payment = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${id}::uuid FOR UPDATE`;
        const locked = await tx.invoice.findUniqueOrThrow({ where: { id } });
        if (locked.status !== 'ISSUED' && locked.status !== 'PARTIALLY_PAID') {
          throw new ConflictException(`Payments cannot be recorded on a ${locked.status} invoice`);
        }
        const balance = locked.total - locked.amountPaid;
        if (dto.amount > balance) throw new ConflictException(`Payment exceeds the outstanding balance of ${balance}`);

        const seq = await this.nextNumber(tx, locked.tenantId, 'receipt');
        const p = await tx.payment.create({
          data: {
            tenantId: locked.tenantId, invoiceId: id, amount: dto.amount, method: dto.method, reference: dto.reference?.trim(),
            receiptNumber: `RCP-${pad(seq)}`, receivedById: user.id, idempotencyKey: key,
          },
        });
        const paid = locked.amountPaid + dto.amount;
        await tx.invoice.update({
          where: { id },
          data: { amountPaid: paid, status: paid === locked.total ? 'PAID' : 'PARTIALLY_PAID', version: { increment: 1 } },
        });
        return p;
      });
      await this.audit.record(
        { action: 'payment.record', resourceType: 'Payment', resourceId: payment.id, tenantId: inv.tenantId, userId: user.id, metadata: { amount: dto.amount, method: dto.method } },
        meta,
      );
      return payment;
    } catch (e) {
      if (isUnique(e) && key) {
        const prior = await this.prisma.payment.findFirst({ where: { tenantId: inv.tenantId, idempotencyKey: key } });
        if (prior) return prior;
      }
      throw e;
    }
  }

  @Get('payments/:id/receipt')
  @RequirePermissions(PERMISSIONS.PAYMENT_RECORD)
  async receipt(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    const p = await this.prisma.payment.findFirst({
      where: { id, tenantId: tenantOf(user) },
      include: { invoice: { include: { items: true } }, refunds: { where: { status: 'APPROVED' } } },
    });
    if (!p || !canAccessFacility(user, p.invoice.facilityId)) throw new NotFoundException('Payment not found');
    const patient = await this.prisma.patient.findUnique({ where: { id: p.invoice.patientId }, select: { uhid: true, fullName: true } });
    return {
      receiptNumber: p.receiptNumber, paidAt: p.createdAt, amount: p.amount, method: p.method, reference: p.reference,
      refundedAmount: p.refunds.reduce((s, r) => s + r.amount, 0),
      invoice: { number: p.invoice.number, total: p.invoice.total, amountPaid: p.invoice.amountPaid, items: p.invoice.items },
      patient, currency: 'INR',
    };
  }

  // ---- refunds -------------------------------------------------------------------------------

  @Post('payments/:id/refunds')
  @RequirePermissions(PERMISSIONS.REFUND_REQUEST)
  async requestRefund(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RefundRequestDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = tenantOf(user);
    const refund = await this.prisma.$transaction(async (tx) => {
      const p = await tx.payment.findFirst({ where: { id, tenantId }, include: { invoice: true } });
      if (!p || !canAccessFacility(user, p.invoice.facilityId)) throw new NotFoundException('Payment not found');
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${id}::uuid FOR UPDATE`;
      const open = await tx.refund.aggregate({ where: { paymentId: id, status: { in: ['REQUESTED', 'APPROVED'] } }, _sum: { amount: true } });
      const available = p.amount - (open._sum.amount ?? 0);
      if (dto.amount > available) throw new ConflictException(`Only ${available} of this payment can still be refunded`);
      return tx.refund.create({
        data: { tenantId, invoiceId: p.invoiceId, paymentId: id, amount: dto.amount, reason: dto.reason.trim(), requestedById: user.id },
      });
    });
    await this.audit.record({ action: 'refund.request', resourceType: 'Refund', resourceId: refund.id, tenantId, userId: user.id, metadata: { amount: dto.amount } }, meta);
    return refund;
  }

  @Get('refunds')
  @RequirePermissions(PERMISSIONS.REFUND_REQUEST)
  async listRefunds(@Query() q: RefundListQuery, @CurrentUser() user: AuthUser) {
    const where: Prisma.RefundWhereInput = { tenantId: tenantOf(user), ...(q.status ? { status: q.status } : {}) };
    // Same facility rule as invoices: a refund belongs to its invoice's facility.
    if (q.facilityId) {
      await requireFacility(this.prisma, user, q.facilityId);
      where.invoice = { facilityId: q.facilityId };
    } else if (!user.roles.includes('HOSPITAL_ADMIN')) {
      where.invoice = { facilityId: { in: user.facilityIds } };
    }
    const [items, total] = await Promise.all([
      this.prisma.refund.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(q) }),
      this.prisma.refund.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  /** Four-eyes: the approver must be a different person from the requester. */
  @Post('refunds/:id/approve')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.REFUND_APPROVE)
  async approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecisionDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = tenantOf(user);
    const result = await this.prisma.$transaction(async (tx) => {
      const r = await tx.refund.findFirst({ where: { id, tenantId }, include: { invoice: true } });
      if (!r || !canAccessFacility(user, r.invoice.facilityId)) throw new NotFoundException('Refund not found');
      if (r.requestedById === user.id) throw new ForbiddenException('A refund must be approved by someone other than the requester');
      await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${r.invoiceId}::uuid FOR UPDATE`;
      const claimed = await tx.refund.updateMany({
        where: { id, status: 'REQUESTED' },
        data: { status: 'APPROVED', decidedById: user.id, decidedAt: new Date(), decisionNote: dto.note?.trim() },
      });
      if (claimed.count !== 1) throw new ConflictException('This refund has already been decided');
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id: r.invoiceId } });
      if (inv.amountRefunded + r.amount > inv.amountPaid) throw new ConflictException('Refund would exceed the amount paid');
      await tx.invoice.update({ where: { id: inv.id }, data: { amountRefunded: { increment: r.amount }, version: { increment: 1 } } });
      return tx.refund.findUniqueOrThrow({ where: { id } });
    });
    await this.audit.record({ action: 'refund.approve', resourceType: 'Refund', resourceId: id, tenantId, userId: user.id, metadata: { amount: result.amount } }, meta);
    return result;
  }

  @Post('refunds/:id/reject')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.REFUND_APPROVE)
  async reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecisionDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = tenantOf(user);
    const r = await this.prisma.refund.findFirst({ where: { id, tenantId }, include: { invoice: true } });
    if (!r || !canAccessFacility(user, r.invoice.facilityId)) throw new NotFoundException('Refund not found');
    const claimed = await this.prisma.refund.updateMany({
      where: { id, status: 'REQUESTED' },
      data: { status: 'REJECTED', decidedById: user.id, decidedAt: new Date(), decisionNote: dto.note?.trim() },
    });
    if (claimed.count !== 1) throw new ConflictException('This refund has already been decided');
    await this.audit.record({ action: 'refund.reject', resourceType: 'Refund', resourceId: id, tenantId, userId: user.id }, meta);
    return this.prisma.refund.findUniqueOrThrow({ where: { id } });
  }

  // ---- helpers -------------------------------------------------------------------------------

  /** Totals are always computed here; clients never supply them. */
  private lines(items: LineDto[]) {
    const lines = items.map((i) => ({
      description: i.description.trim(), quantity: i.quantity, unitPrice: i.unitPrice, lineTotal: i.quantity * i.unitPrice,
    }));
    const total = lines.reduce((s, i) => s + i.lineTotal, 0);
    if (total > MAX_INVOICE_TOTAL) {
      throw new BadRequestException('An invoice cannot exceed INR 1,00,00,000. Split it into more than one invoice.');
    }
    return lines;
  }

  private async nextNumber(tx: Prisma.TransactionClient, tenantId: string, name: string) {
    await tx.tenantSequence.createMany({ data: [{ tenantId, name, lastValue: 0 }], skipDuplicates: true });
    const s = await tx.tenantSequence.update({ where: { tenantId_name: { tenantId, name } }, data: { lastValue: { increment: 1 } } });
    return s.lastValue;
  }

  private async find(id: string, user: AuthUser) {
    const inv = await this.prisma.invoice.findFirst({ where: { id, tenantId: tenantOf(user) }, include: detail });
    if (!inv || !canAccessFacility(user, inv.facilityId)) throw new NotFoundException('Invoice not found');
    return inv;
  }

  private present<T extends { total: number; amountPaid: number; amountRefunded: number }>(inv: T) {
    return { ...inv, balance: inv.total - inv.amountPaid, netPaid: inv.amountPaid - inv.amountRefunded, currency: 'INR' };
  }
}
