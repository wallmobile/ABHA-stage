import { createHash } from 'node:crypto';
import {
  BadRequestException, Body, ConflictException, Controller, Get, Headers, HttpCode, Inject, NotFoundException,
  Param, ParseUUIDPipe, Post, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min,
  MinLength, ValidateNested,
} from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { CLOCK, type Clock } from '../common/clock';
import { canAccessFacility, requireFacility } from '../common/facility-scope';
import { isUnique, parseIdempotencyKey, tenantOf } from '../common/http';
import { facilityToday, parseCalendarDate } from '../common/local-time';
import { PERMISSIONS } from '../common/permissions';
import { PageQuery, pageArgs } from '../common/tenant-scope';
import type { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const NEAR_EXPIRY_DAYS = 30;

/** Same prescription and same lines (in any order) give the same fingerprint. */
const dispenseFingerprint = (prescriptionId: string, lines: { prescriptionItemId: string; inventoryItemId: string; quantity: number }[]) =>
  createHash('sha256')
    .update(JSON.stringify([prescriptionId, lines.map((l) => [l.prescriptionItemId, l.inventoryItemId, l.quantity]).sort()]))
    .digest('hex');

class CreateMedicineDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(120) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) strength?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) form?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) unit?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1_000_000) reorderLevel?: number;
  @ApiPropertyOptional({ description: 'Minor units (paise).' }) @IsOptional() @IsInt() @Min(0) @Max(100_000_000) unitPrice?: number;
}

class ReceiveStockDto {
  @ApiProperty() @IsUUID() facilityId: string;
  @ApiProperty() @IsUUID() inventoryItemId: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(40) batchNumber: string;
  @ApiProperty({ example: '2031-03-31' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) expiryDate: string;
  @ApiProperty() @IsInt() @Min(1) @Max(1_000_000) quantity: number;
}

class AdjustStockDto {
  @ApiProperty() @IsUUID() batchId: string;
  @ApiProperty({ description: 'Signed change; negative removes stock (damage, loss, expiry write-off).' }) @IsInt() @Min(-1_000_000) @Max(1_000_000) delta: number;
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

class DispenseLineDto {
  @ApiProperty() @IsUUID() prescriptionItemId: string;
  @ApiProperty() @IsUUID() inventoryItemId: string;
  @ApiProperty() @IsInt() @Min(1) @Max(1000) quantity: number;
}

class DispenseDto {
  @ApiProperty({ type: [DispenseLineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => DispenseLineDto) lines: DispenseLineDto[];
}

class FacilityPage extends PageQuery {
  @IsUUID() facilityId: string;
  @IsOptional() @IsUUID() inventoryItemId?: string;
}

class RxQuery extends PageQuery {
  @IsOptional() @IsUUID() facilityId?: string;
  @IsOptional() @IsIn(['ACTIVE', 'PARTIALLY_DISPENSED', 'DISPENSED', 'CANCELLED']) status?: 'ACTIVE' | 'PARTIALLY_DISPENSED' | 'DISPENSED' | 'CANCELLED';
}

class MedicineQuery extends PageQuery {
  @IsOptional() @IsString() @MaxLength(80) q?: string;
  @IsOptional() @IsUUID() facilityId?: string;
}

@ApiTags('pharmacy')
@ApiBearerAuth()
@Controller({ version: '1' })
export class PharmacyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---- catalogue -----------------------------------------------------------------------------

  @Post('pharmacy/medicines')
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  async createMedicine(@Body() dto: CreateMedicineDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = tenantOf(user);
    try {
      const item = await this.prisma.inventoryItem.create({
        data: { tenantId, name: dto.name.trim(), strength: dto.strength?.trim() ?? '', form: dto.form?.trim() ?? '',
          unit: dto.unit ?? 'unit', reorderLevel: dto.reorderLevel ?? 0, unitPrice: dto.unitPrice ?? 0 },
      });
      await this.audit.record({ action: 'medicine.create', resourceType: 'InventoryItem', resourceId: item.id, tenantId, userId: user.id }, meta);
      return item;
    } catch (e) {
      if (isUnique(e)) throw new ConflictException('This medicine (name, strength and form) already exists');
      throw e;
    }
  }

  @Get('pharmacy/medicines')
  @RequirePermissions(PERMISSIONS.MEDICINE_READ)
  async medicines(@Query() q: MedicineQuery, @CurrentUser() user: AuthUser) {
    const tenantId = tenantOf(user);
    const where: Prisma.InventoryItemWhereInput = { tenantId, isActive: true };
    if (q.q?.trim()) where.name = { contains: q.q.trim(), mode: 'insensitive' };
    const [items, total] = await Promise.all([
      this.prisma.inventoryItem.findMany({ where, orderBy: { name: 'asc' }, ...pageArgs(q) }),
      this.prisma.inventoryItem.count({ where }),
    ]);

    let onHand = new Map<string, number>();
    if (q.facilityId) {
      const facility = await requireFacility(this.prisma, user, q.facilityId);
      const sums = await this.prisma.stockBatch.groupBy({
        by: ['inventoryItemId'],
        where: { tenantId, facilityId: q.facilityId, inventoryItemId: { in: items.map((i) => i.id) }, expiryDate: { gte: this.today(facility.timezone) } },
        _sum: { quantityOnHand: true },
      });
      onHand = new Map(sums.map((s) => [s.inventoryItemId, s._sum.quantityOnHand ?? 0]));
    }
    return {
      items: items.map((i) => ({ ...i, ...(q.facilityId ? { onHand: onHand.get(i.id) ?? 0 } : {}) })),
      total, page: q.page, pageSize: q.pageSize,
    };
  }

  // ---- stock ---------------------------------------------------------------------------------

  @Post('pharmacy/stock/receipts')
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  async receive(@Body() dto: ReceiveStockDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const facility = await requireFacility(this.prisma, user, dto.facilityId);
    const expiry = parseCalendarDate(dto.expiryDate);
    if (!expiry) throw new BadRequestException('expiryDate is not a valid calendar date');
    if (expiry <= this.today(facility.timezone)) throw new BadRequestException('Cannot receive stock that is already expired');
    const item = await this.prisma.inventoryItem.findFirst({ where: { id: dto.inventoryItemId, tenantId: facility.tenantId, isActive: true } });
    if (!item) throw new NotFoundException('Medicine not found');

    const batch = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.stockBatch.findUnique({
        where: { facilityId_inventoryItemId_batchNumber: { facilityId: facility.id, inventoryItemId: item.id, batchNumber: dto.batchNumber.trim() } },
      });
      // A batch number identifies one physical lot; the same lot cannot have two expiry dates.
      if (existing && existing.expiryDate.getTime() !== expiry.getTime()) {
        throw new ConflictException('This batch number already exists with a different expiry date');
      }
      const b = existing
        ? await tx.stockBatch.update({ where: { id: existing.id }, data: { quantityOnHand: { increment: dto.quantity } } })
        : await tx.stockBatch.create({
            data: { tenantId: facility.tenantId, facilityId: facility.id, inventoryItemId: item.id,
              batchNumber: dto.batchNumber.trim(), expiryDate: expiry, quantityOnHand: dto.quantity, receivedAt: this.clock.now() },
          });
      await tx.stockMovement.create({
        data: { tenantId: facility.tenantId, facilityId: facility.id, batchId: b.id, type: 'RECEIPT', quantityDelta: dto.quantity, actorId: user.id },
      });
      return b;
    });
    await this.audit.record({ action: 'stock.receive', resourceType: 'StockBatch', resourceId: batch.id, tenantId: facility.tenantId, userId: user.id, metadata: { quantity: dto.quantity } }, meta);
    return batch;
  }

  @Post('pharmacy/stock/adjustments')
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  async adjust(@Body() dto: AdjustStockDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    if (dto.delta === 0) throw new BadRequestException('delta must not be zero');
    const tenantId = tenantOf(user);
    const batch = await this.prisma.stockBatch.findFirst({ where: { id: dto.batchId, tenantId } });
    if (!batch || !canAccessFacility(user, batch.facilityId)) throw new NotFoundException('Batch not found');

    const updated = await this.prisma.$transaction(async (tx) => {
      // Atomic guard: the row only changes if it would not go below zero.
      const claimed = await tx.stockBatch.updateMany({
        where: { id: batch.id, ...(dto.delta < 0 ? { quantityOnHand: { gte: -dto.delta } } : {}) },
        data: { quantityOnHand: { increment: dto.delta } },
      });
      if (claimed.count !== 1) throw new ConflictException('Adjustment would make stock negative');
      await tx.stockMovement.create({
        data: { tenantId, facilityId: batch.facilityId, batchId: batch.id, type: 'ADJUSTMENT', quantityDelta: dto.delta, reason: dto.reason.trim(), actorId: user.id },
      });
      return tx.stockBatch.findUniqueOrThrow({ where: { id: batch.id } });
    });
    await this.audit.record({ action: 'stock.adjust', resourceType: 'StockBatch', resourceId: batch.id, tenantId, userId: user.id, metadata: { delta: dto.delta } }, meta);
    return updated;
  }

  @Get('pharmacy/batches')
  @RequirePermissions(PERMISSIONS.MEDICINE_READ)
  async batches(@Query() q: FacilityPage, @CurrentUser() user: AuthUser) {
    const facility = await requireFacility(this.prisma, user, q.facilityId);
    const where: Prisma.StockBatchWhereInput = { tenantId: facility.tenantId, facilityId: facility.id, ...(q.inventoryItemId ? { inventoryItemId: q.inventoryItemId } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.stockBatch.findMany({ where, include: { item: { select: { name: true, strength: true, form: true } } }, orderBy: [{ expiryDate: 'asc' }], ...pageArgs(q) }),
      this.prisma.stockBatch.count({ where }),
    ]);
    const today = this.today(facility.timezone).getTime();
    return {
      items: rows.map((b) => {
        const days = Math.floor((b.expiryDate.getTime() - today) / 86_400_000);
        return { ...b, daysToExpiry: days, expired: days < 0, nearExpiry: days >= 0 && days <= NEAR_EXPIRY_DAYS };
      }),
      total, page: q.page, pageSize: q.pageSize,
    };
  }

  @Get('pharmacy/low-stock')
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  async lowStock(@Query() q: FacilityPage, @CurrentUser() user: AuthUser) {
    const facility = await requireFacility(this.prisma, user, q.facilityId);
    const items = await this.prisma.inventoryItem.findMany({ where: { tenantId: facility.tenantId, isActive: true }, orderBy: { name: 'asc' } });
    const sums = await this.prisma.stockBatch.groupBy({
      by: ['inventoryItemId'],
      where: { facilityId: facility.id, expiryDate: { gte: this.today(facility.timezone) } },
      _sum: { quantityOnHand: true },
    });
    const onHand = new Map(sums.map((s) => [s.inventoryItemId, s._sum.quantityOnHand ?? 0]));
    return {
      items: items
        .map((i) => ({ id: i.id, name: i.name, strength: i.strength, form: i.form, reorderLevel: i.reorderLevel, onHand: onHand.get(i.id) ?? 0 }))
        .filter((i) => i.onHand <= i.reorderLevel),
    };
  }

  @Get('pharmacy/stock-movements')
  @RequirePermissions(PERMISSIONS.INVENTORY_MANAGE)
  async movements(@Query() q: FacilityPage, @CurrentUser() user: AuthUser) {
    const facility = await requireFacility(this.prisma, user, q.facilityId);
    const where: Prisma.StockMovementWhereInput = { tenantId: facility.tenantId, facilityId: facility.id };
    const [items, total] = await Promise.all([
      this.prisma.stockMovement.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(q) }),
      this.prisma.stockMovement.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  // ---- prescriptions and dispensing ----------------------------------------------------------

  @Get('prescriptions')
  @RequirePermissions(PERMISSIONS.PRESCRIPTION_READ)
  async prescriptions(@Query() q: RxQuery, @CurrentUser() user: AuthUser) {
    const tenantId = tenantOf(user);
    const where: Prisma.PrescriptionWhereInput = { tenantId, status: q.status ?? { in: ['ACTIVE', 'PARTIALLY_DISPENSED'] } };
    if (q.facilityId) {
      await requireFacility(this.prisma, user, q.facilityId);
      where.facilityId = q.facilityId;
    } else if (!user.roles.includes('HOSPITAL_ADMIN')) {
      where.facilityId = { in: user.facilityIds };
    }
    const [rows, total] = await Promise.all([
      this.prisma.prescription.findMany({
        where, orderBy: { createdAt: 'asc' }, ...pageArgs(q),
        include: { items: { include: { dispensed: { select: { quantity: true } } } }, encounter: { select: { patient: { select: { id: true, uhid: true, fullName: true } } } } },
      }),
      this.prisma.prescription.count({ where }),
    ]);
    return { items: rows.map((r) => this.presentRx(r)), total, page: q.page, pageSize: q.pageSize };
  }

  @Get('prescriptions/:id')
  @RequirePermissions(PERMISSIONS.PRESCRIPTION_READ)
  async prescription(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    const rx = await this.prisma.prescription.findFirst({
      where: { id, tenantId: tenantOf(user), status: { not: 'DRAFT' } },
      include: { items: { include: { dispensed: { select: { quantity: true } } }, orderBy: { position: 'asc' } }, encounter: { select: { patient: { select: { id: true, uhid: true, fullName: true } } } } },
    });
    if (!rx || !canAccessFacility(user, rx.facilityId)) throw new NotFoundException('Prescription not found');
    return this.presentRx(rx);
  }

  @Post('prescriptions/:id/dispense')
  @HttpCode(201)
  @ApiHeader({ name: 'Idempotency-Key', required: false, description: 'Retrying with the same key returns the original dispense instead of dispensing again.' })
  @RequirePermissions(PERMISSIONS.DISPENSE)
  async dispense(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DispenseDto,
    @Headers('idempotency-key') rawKey: string | undefined,
    @CurrentUser() user: AuthUser,
    @Meta() meta: RequestMeta,
  ) {
    const key = parseIdempotencyKey(rawKey);
    const tenantId = tenantOf(user);
    const rxHead = await this.prisma.prescription.findFirst({ where: { id, tenantId }, select: { id: true, facilityId: true } });
    if (!rxHead || !canAccessFacility(user, rxHead.facilityId)) throw new NotFoundException('Prescription not found');

    // A retried request (same key, same prescription, same lines) gets the original result; medicine is never
    // handed out twice because the network dropped the first answer.
    const requestHash = key ? dispenseFingerprint(id, dto.lines) : null;
    const replay = async (db: Prisma.TransactionClient | PrismaService) => {
      if (!key) return null;
      const prior = await db.dispensingRecord.findFirst({ where: { tenantId, idempotencyKey: key }, include: { items: true } });
      if (prior && (prior.prescriptionId !== id || prior.requestHash !== requestHash)) {
        throw new ConflictException('Idempotency-Key was already used for a different dispense');
      }
      return prior;
    };
    const earlier = await replay(this.prisma);
    if (earlier) return earlier;

    let outcome: { record: Awaited<ReturnType<typeof replay>> & object; replayed: boolean };
    try {
      outcome = await this.prisma.$transaction(async (tx) => {
        // Serialise dispensing per prescription so "remaining quantity" cannot be double-counted.
        await tx.$queryRaw`SELECT id FROM "Prescription" WHERE id = ${id}::uuid FOR UPDATE`;
        // A twin of this request may have finished while we waited for the lock.
        const twin = await replay(tx);
        if (twin) return { record: twin, replayed: true };
        const rx = await tx.prescription.findUniqueOrThrow({
          where: { id }, include: { items: { include: { dispensed: { select: { quantity: true } } } } },
        });
        // Allow-list: a draft (or any future status) is never dispensable.
        if (rx.status !== 'ACTIVE' && rx.status !== 'PARTIALLY_DISPENSED') throw new ConflictException(`Prescription is ${rx.status}`);

        const rec = await tx.dispensingRecord.create({
          data: { tenantId, facilityId: rx.facilityId, prescriptionId: id, dispensedById: user.id, idempotencyKey: key, requestHash },
        });
        const { timezone } = await tx.facility.findUniqueOrThrow({ where: { id: rx.facilityId }, select: { timezone: true } });
        const today = this.today(timezone);

        for (const line of dto.lines) {
          const item = rx.items.find((i) => i.id === line.prescriptionItemId);
          if (!item) throw new BadRequestException('Item does not belong to this prescription');
          if (item.inventoryItemId && item.inventoryItemId !== line.inventoryItemId) {
            throw new BadRequestException(`"${item.medicineName}" must be dispensed from the prescribed catalogue item`);
          }
          const already = item.dispensed.reduce((s, d) => s + d.quantity, 0);
          // `already` includes lines for this item processed earlier in this request (see the push below).
          const remaining = item.quantity - already;
          if (line.quantity > remaining) throw new ConflictException(`Only ${remaining} of "${item.medicineName}" remain to be dispensed`);

          const stockItem = await tx.inventoryItem.findFirst({ where: { id: line.inventoryItemId, tenantId, isActive: true } });
          if (!stockItem) throw new NotFoundException('Medicine not found');

          // FEFO: earliest-expiring, unexpired batches first.
          const batches = await tx.stockBatch.findMany({
            where: { facilityId: rx.facilityId, inventoryItemId: stockItem.id, quantityOnHand: { gt: 0 }, expiryDate: { gte: today } },
            orderBy: [{ expiryDate: 'asc' }, { receivedAt: 'asc' }],
          });
          let needed = line.quantity;
          for (const b of batches) {
            if (needed === 0) break;
            const take = Math.min(needed, b.quantityOnHand);
            // The row-level guard makes a concurrent dispense from another prescription fail cleanly.
            const claimed = await tx.stockBatch.updateMany({
              where: { id: b.id, quantityOnHand: { gte: take } },
              data: { quantityOnHand: { decrement: take } },
            });
            if (claimed.count !== 1) continue;
            await tx.dispensingItem.create({ data: { dispensingRecordId: rec.id, prescriptionItemId: item.id, batchId: b.id, quantity: take } });
            await tx.stockMovement.create({
              data: { tenantId, facilityId: rx.facilityId, batchId: b.id, type: 'DISPENSE', quantityDelta: -take, refType: 'Prescription', refId: id, actorId: user.id },
            });
            needed -= take;
          }
          if (needed > 0) throw new ConflictException(`Insufficient unexpired stock for "${stockItem.name}"`);
          // Refresh the in-memory tally so a second line for the same item sees this one.
          item.dispensed.push({ quantity: line.quantity });
        }

        const fresh = await tx.prescriptionItem.findMany({ where: { prescriptionId: id }, include: { dispensed: { select: { quantity: true } } } });
        const complete = fresh.every((i) => i.dispensed.reduce((s, d) => s + d.quantity, 0) >= i.quantity);
        await tx.prescription.update({ where: { id }, data: { status: complete ? 'DISPENSED' : 'PARTIALLY_DISPENSED' } });
        return { record: await tx.dispensingRecord.findUniqueOrThrow({ where: { id: rec.id }, include: { items: true } }), replayed: false };
      });
    } catch (e) {
      // The twin committed between our check and our insert: answer with its result.
      const twin = isUnique(e) ? await replay(this.prisma) : null;
      if (twin) return twin;
      throw e;
    }

    if (!outcome.replayed) {
      await this.audit.record({ action: 'pharmacy.dispense', resourceType: 'Prescription', resourceId: id, tenantId, userId: user.id, metadata: { lines: dto.lines.length } }, meta);
    }
    return outcome.record;
  }

  /**
   * Stock is good through its expiry date in the facility's own time zone. Using the UTC date instead let a batch
   * that expired yesterday (IST) still be dispensed between midnight and 05:30.
   */
  private today(timezone: string) {
    return facilityToday(this.clock.now(), timezone);
  }

  private presentRx<T extends { items: { quantity: number; dispensed: { quantity: number }[] }[] }>(rx: T) {
    return {
      ...rx,
      items: rx.items.map(({ dispensed, ...i }) => {
        const done = dispensed.reduce((s, d) => s + d.quantity, 0);
        return { ...i, dispensedQuantity: done, remainingQuantity: i.quantity - done };
      }),
    };
  }
}
