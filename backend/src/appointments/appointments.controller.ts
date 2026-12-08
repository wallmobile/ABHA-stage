import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Headers, HttpCode, Inject,
  NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { canAccessFacility, requireFacility } from '../common/facility-scope';
import { localParts } from '../common/local-time';
import { PERMISSIONS } from '../common/permissions';
import { PageQuery, pageArgs } from '../common/tenant-scope';
import type { AppointmentStatus, Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TRANSITIONS, matchSlot } from './scheduling';

class BookDto {
  @ApiProperty() @IsUUID() patientId: string;
  @ApiProperty() @IsUUID() doctorId: string;
  @ApiProperty() @IsUUID() facilityId: string;
  @ApiProperty({ description: 'Exact slot start (ISO 8601). Must lie on the doctor\'s schedule grid.' }) @IsDateString() startsAt: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) reason?: string;
}

class RescheduleDto {
  @ApiProperty() @IsDateString() startsAt: string;
  @ApiProperty({ description: 'Version last read by the client; guards against concurrent edits.' }) @Type(() => Number) @IsInt() @Min(1) version: number;
}

class CancelDto {
  @ApiProperty() @IsString() @MaxLength(300) reason: string;
}

class ListQuery extends PageQuery {
  @IsOptional() @IsUUID() facilityId?: string;
  @IsOptional() @IsUUID() doctorId?: string;
  @IsOptional() @IsUUID() patientId?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' }) date?: string;
  @IsOptional() @IsIn(['BOOKED', 'CHECKED_IN', 'IN_CONSULTATION', 'COMPLETED', 'CANCELLED', 'NO_SHOW']) status?: AppointmentStatus;
}

class QueueQuery {
  @IsUUID() facilityId: string;
  @IsOptional() @IsUUID() doctorId?: string;
}

const include = {
  patient: { select: { id: true, uhid: true, fullName: true } },
  doctor: { select: { id: true, fullName: true } },
} satisfies Prisma.AppointmentInclude;

const isUnique = (e: unknown) => (e as { code?: string }).code === 'P2002';

@ApiTags('appointments')
@ApiBearerAuth()
@Controller({ path: 'appointments', version: '1' })
export class AppointmentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Post()
  @ApiHeader({ name: 'Idempotency-Key', required: false, description: 'Retrying with the same key returns the original booking.' })
  @RequirePermissions(PERMISSIONS.APPOINTMENT_MANAGE)
  async book(
    @Body() dto: BookDto,
    @Headers('idempotency-key') idemKey: string | undefined,
    @CurrentUser() user: AuthUser,
    @Meta() meta: RequestMeta,
  ) {
    if (idemKey !== undefined && !/^[\w-]{8,100}$/.test(idemKey)) throw new BadRequestException('Invalid Idempotency-Key');
    const facility = await requireFacility(this.prisma, user, dto.facilityId);
    const tenantId = facility.tenantId;

    if (idemKey) {
      const prior = await this.prisma.appointment.findFirst({ where: { tenantId, idempotencyKey: idemKey }, include });
      if (prior) {
        const same = prior.patientId === dto.patientId && prior.doctorId === dto.doctorId && prior.startsAt.toISOString() === new Date(dto.startsAt).toISOString();
        if (!same) throw new ConflictException('Idempotency-Key was already used for a different request');
        return prior;
      }
    }

    const [patient, schedules] = await Promise.all([
      this.prisma.patient.findFirst({ where: { id: dto.patientId, tenantId, deletedAt: null }, select: { id: true } }),
      this.loadSchedules(dto.doctorId, facility.id, tenantId),
    ]);
    if (!patient) throw new NotFoundException('Patient not found');
    if (!schedules) throw new NotFoundException('Doctor not found at this facility');

    const slot = this.validateSlot(schedules, new Date(dto.startsAt), facility.timezone);
    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const a = await tx.appointment.create({
          data: {
            tenantId, facilityId: facility.id, patientId: patient.id, doctorId: dto.doctorId,
            startsAt: slot.startsAt, endsAt: slot.endsAt, visitDate: new Date(`${slot.visitDate}T00:00:00Z`),
            reason: dto.reason?.trim(), idempotencyKey: idemKey, createdById: user.id,
          },
          include,
        });
        await tx.appointmentHistory.create({ data: { appointmentId: a.id, toStatus: 'BOOKED', changedById: user.id } });
        return a;
      });
      await this.audit.record({ action: 'appointment.book', resourceType: 'Appointment', resourceId: created.id, tenantId, userId: user.id }, meta);
      return created;
    } catch (e) {
      if (isUnique(e)) throw new ConflictException('That slot is no longer available, or the patient already has an appointment at that time');
      throw e;
    }
  }

  @Get()
  @RequirePermissions(PERMISSIONS.APPOINTMENT_READ)
  async list(@Query() q: ListQuery, @CurrentUser() user: AuthUser) {
    const tenantId = this.tenantOf(user);
    const where: Prisma.AppointmentWhereInput = { tenantId };
    if (q.facilityId) {
      await requireFacility(this.prisma, user, q.facilityId);
      where.facilityId = q.facilityId;
    } else if (!user.roles.includes('HOSPITAL_ADMIN')) {
      where.facilityId = { in: user.facilityIds };
    }
    if (q.doctorId) where.doctorId = q.doctorId;
    if (q.patientId) where.patientId = q.patientId;
    if (q.status) where.status = q.status;
    if (q.date) where.visitDate = new Date(`${q.date}T00:00:00Z`);

    const [items, total] = await Promise.all([
      this.prisma.appointment.findMany({ where, include, orderBy: { startsAt: 'asc' }, ...pageArgs(q) }),
      this.prisma.appointment.count({ where }),
    ]);
    return { items, total, page: q.page, pageSize: q.pageSize };
  }

  /** Today's OPD queue for a facility (facility-local day), ordered by token. */
  @Get('queue/today')
  @RequirePermissions(PERMISSIONS.APPOINTMENT_READ)
  async queue(@Query() q: QueueQuery, @CurrentUser() user: AuthUser) {
    const facility = await requireFacility(this.prisma, user, q.facilityId);
    const today = localParts(this.clock.now(), facility.timezone).date;
    const items = await this.prisma.appointment.findMany({
      where: {
        tenantId: facility.tenantId, facilityId: facility.id, visitDate: new Date(`${today}T00:00:00Z`),
        status: { in: ['CHECKED_IN', 'IN_CONSULTATION'] }, ...(q.doctorId ? { doctorId: q.doctorId } : {}),
      },
      include,
      orderBy: [{ doctorId: 'asc' }, { tokenNumber: 'asc' }],
    });
    return { date: today, items };
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.APPOINTMENT_READ)
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    const a = await this.findScoped(id, user, { ...include, history: { orderBy: { createdAt: 'asc' } } });
    return a;
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.APPOINTMENT_MANAGE)
  async reschedule(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RescheduleDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const current = await this.findScoped(id, user);
    if (current.status !== 'BOOKED') throw new ConflictException(`Only BOOKED appointments can be rescheduled (is ${current.status})`);
    const facility = await requireFacility(this.prisma, user, current.facilityId);
    const schedules = await this.loadSchedules(current.doctorId, facility.id, facility.tenantId);
    if (!schedules) throw new NotFoundException('Doctor not found at this facility');
    const slot = this.validateSlot(schedules, new Date(dto.startsAt), facility.timezone);

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        // Optimistic concurrency: only succeeds if nobody changed the row since the client read it.
        const claimed = await tx.appointment.updateMany({
          where: { id, version: dto.version, status: 'BOOKED' },
          data: { startsAt: slot.startsAt, endsAt: slot.endsAt, visitDate: new Date(`${slot.visitDate}T00:00:00Z`), version: { increment: 1 } },
        });
        if (claimed.count !== 1) throw new ConflictException('This appointment was changed by someone else. Reload and try again.');
        await tx.appointmentHistory.create({
          data: { appointmentId: id, fromStatus: 'BOOKED', toStatus: 'BOOKED', changedById: user.id, note: 'rescheduled' },
        });
        return tx.appointment.findUniqueOrThrow({ where: { id }, include });
      });
      await this.audit.record({ action: 'appointment.reschedule', resourceType: 'Appointment', resourceId: id, tenantId: facility.tenantId, userId: user.id }, meta);
      return result;
    } catch (e) {
      if (isUnique(e)) throw new ConflictException('That slot is no longer available, or the patient already has an appointment at that time');
      throw e;
    }
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.APPOINTMENT_MANAGE)
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CancelDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const current = await this.findScoped(id, user);
    this.assertTransition(current.status, 'CANCELLED');
    return this.transition(current, 'CANCELLED', user, meta, { cancelReason: dto.reason.trim() }, dto.reason.trim());
  }

  @Post(':id/check-in')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.APPOINTMENT_MANAGE)
  async checkIn(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const current = await this.findScoped(id, user);
    this.assertTransition(current.status, 'CHECKED_IN');
    const facility = await requireFacility(this.prisma, user, current.facilityId);
    const today = localParts(this.clock.now(), facility.timezone).date;
    if (current.visitDate.toISOString().slice(0, 10) !== today) {
      throw new ConflictException('Check-in is only possible on the day of the appointment');
    }

    // Token = next number for this doctor/facility/day. The partial unique index makes a race
    // fail loudly (P2002) rather than hand out duplicate tokens, so we simply retry.
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const updated = await this.prisma.$transaction(async (tx) => {
          const max = await tx.appointment.aggregate({
            where: { facilityId: current.facilityId, doctorId: current.doctorId, visitDate: current.visitDate },
            _max: { tokenNumber: true },
          });
          const claimed = await tx.appointment.updateMany({
            where: { id, status: 'BOOKED' },
            data: { status: 'CHECKED_IN', tokenNumber: (max._max.tokenNumber ?? 0) + 1, version: { increment: 1 } },
          });
          if (claimed.count !== 1) throw new ConflictException('Appointment status changed; reload and try again');
          await tx.appointmentHistory.create({ data: { appointmentId: id, fromStatus: 'BOOKED', toStatus: 'CHECKED_IN', changedById: user.id } });
          return tx.appointment.findUniqueOrThrow({ where: { id }, include });
        });
        await this.audit.record({ action: 'appointment.check-in', resourceType: 'Appointment', resourceId: id, tenantId: current.tenantId, userId: user.id }, meta);
        return updated;
      } catch (e) {
        if (!isUnique(e)) throw e;
      }
    }
    throw new ConflictException('Could not allocate a token; please retry');
  }

  @Post(':id/start')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.QUEUE_ADVANCE)
  async start(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const current = await this.findScoped(id, user);
    if (current.doctorId !== user.id) throw new ForbiddenException('Only the assigned doctor can start this consultation');
    this.assertTransition(current.status, 'IN_CONSULTATION');
    return this.transition(current, 'IN_CONSULTATION', user, meta);
  }

  @Post(':id/no-show')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.APPOINTMENT_MANAGE)
  async noShow(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const current = await this.findScoped(id, user);
    this.assertTransition(current.status, 'NO_SHOW');
    if (current.startsAt > this.clock.now()) throw new ConflictException('Cannot mark no-show before the appointment time');
    return this.transition(current, 'NO_SHOW', user, meta);
  }

  // ---- helpers -------------------------------------------------------------------------------

  private tenantOf(user: AuthUser): string {
    if (!user.tenantId) throw new NotFoundException('Not found');
    return user.tenantId;
  }

  private async findScoped<I extends Prisma.AppointmentInclude | undefined = undefined>(id: string, user: AuthUser, inc?: I) {
    const a = await this.prisma.appointment.findFirst({ where: { id, tenantId: this.tenantOf(user) }, ...(inc ? { include: inc } : {}) });
    if (!a || !canAccessFacility(user, a.facilityId)) throw new NotFoundException('Appointment not found');
    return a;
  }

  private assertTransition(from: AppointmentStatus, to: AppointmentStatus) {
    if (!TRANSITIONS[from].includes(to)) throw new ConflictException(`Cannot change appointment from ${from} to ${to}`);
  }

  private async transition(
    current: { id: string; status: AppointmentStatus; tenantId: string },
    to: AppointmentStatus,
    user: AuthUser,
    meta: RequestMeta,
    extra: Prisma.AppointmentUpdateManyMutationInput = {},
    note?: string,
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.appointment.updateMany({
        where: { id: current.id, status: current.status },
        data: { ...extra, status: to, version: { increment: 1 } },
      });
      if (claimed.count !== 1) throw new ConflictException('Appointment status changed; reload and try again');
      await tx.appointmentHistory.create({
        data: { appointmentId: current.id, fromStatus: current.status, toStatus: to, changedById: user.id, note },
      });
      return tx.appointment.findUniqueOrThrow({ where: { id: current.id }, include });
    });
    await this.audit.record(
      { action: `appointment.${to.toLowerCase().replace(/_/g, '-')}`, resourceType: 'Appointment', resourceId: current.id, tenantId: current.tenantId, userId: user.id },
      meta,
    );
    return result;
  }

  private async loadSchedules(doctorId: string, facilityId: string, tenantId: string) {
    const doctor = await this.prisma.user.findFirst({
      where: {
        id: doctorId, tenantId, deletedAt: null, isActive: true,
        roles: { some: { role: { name: 'DOCTOR' } } },
        facilities: { some: { facilityId } },
      },
      select: { id: true },
    });
    if (!doctor) return null;
    return this.prisma.doctorSchedule.findMany({ where: { tenantId, facilityId, doctorId, isActive: true } });
  }

  private validateSlot(schedules: Parameters<typeof matchSlot>[0], startsAt: Date, tz: string) {
    if (Number.isNaN(startsAt.getTime())) throw new BadRequestException('Invalid startsAt');
    if (startsAt <= this.clock.now()) throw new BadRequestException('Appointments must be in the future');
    const slot = matchSlot(schedules, startsAt, tz);
    if (!slot) throw new BadRequestException('The requested time is not an available slot in the doctor\'s schedule');
    return slot;
  }
}
