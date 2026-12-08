import {
  BadRequestException, Body, Controller, Get, Inject, NotFoundException, Param, ParseUUIDPipe, Put, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsString, IsUUID, Matches, Max, Min, ValidateNested } from 'class-validator';
import { AuditService } from '../audit/audit.service';
import { generateSlots, hasOverlap, parseHHMM } from '../appointments/scheduling';
import { CLOCK, type Clock } from '../common/clock';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { requireFacility } from '../common/facility-scope';
import { PERMISSIONS } from '../common/permissions';
import { PrismaService } from '../prisma/prisma.service';

class FacilityQuery {
  @IsUUID() facilityId: string;
}

class AvailabilityQuery extends FacilityQuery {
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be YYYY-MM-DD' }) date: string;
}

class ScheduleEntryDto {
  @IsInt() @Min(0) @Max(6) dayOfWeek: number;
  @IsString() start: string;
  @IsString() end: string;
  @IsInt() @Min(5) @Max(240) slotMinutes: number;
}

class ReplaceSchedulesDto {
  @IsUUID() facilityId: string;
  @IsArray() @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => ScheduleEntryDto) entries: ScheduleEntryDto[];
}

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

@ApiTags('doctors')
@ApiBearerAuth()
@Controller({ path: 'doctors', version: '1' })
export class DoctorsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.APPOINTMENT_READ)
  async list(@Query() q: FacilityQuery, @CurrentUser() user: AuthUser) {
    await requireFacility(this.prisma, user, q.facilityId);
    const doctors = await this.prisma.user.findMany({
      where: {
        tenantId: user.tenantId, deletedAt: null, isActive: true,
        roles: { some: { role: { name: 'DOCTOR' } } },
        facilities: { some: { facilityId: q.facilityId } },
      },
      select: { id: true, fullName: true },
      orderBy: { fullName: 'asc' },
    });
    return { items: doctors };
  }

  @Get(':doctorId/schedules')
  @RequirePermissions(PERMISSIONS.APPOINTMENT_READ)
  async schedules(@Param('doctorId', ParseUUIDPipe) doctorId: string, @Query() q: FacilityQuery, @CurrentUser() user: AuthUser) {
    await requireFacility(this.prisma, user, q.facilityId);
    const rows = await this.prisma.doctorSchedule.findMany({
      where: { tenantId: user.tenantId!, facilityId: q.facilityId, doctorId, isActive: true },
      orderBy: [{ dayOfWeek: 'asc' }, { startMinute: 'asc' }],
    });
    return {
      items: rows.map((r) => ({ dayOfWeek: r.dayOfWeek, start: hhmm(r.startMinute), end: hhmm(r.endMinute), slotMinutes: r.slotMinutes })),
    };
  }

  @Put(':doctorId/schedules')
  @RequirePermissions(PERMISSIONS.SCHEDULE_MANAGE)
  async replaceSchedules(
    @Param('doctorId', ParseUUIDPipe) doctorId: string,
    @Body() dto: ReplaceSchedulesDto,
    @CurrentUser() user: AuthUser,
    @Meta() meta: RequestMeta,
  ) {
    const facility = await requireFacility(this.prisma, user, dto.facilityId);
    await this.requireDoctor(doctorId, facility.id, facility.tenantId);

    const entries = dto.entries.map((e) => {
      const startMinute = parseHHMM(e.start);
      const endMinute = parseHHMM(e.end);
      if (startMinute === null || endMinute === null || endMinute <= startMinute) {
        throw new BadRequestException(`Invalid time window ${e.start}-${e.end}`);
      }
      if ((endMinute - startMinute) < e.slotMinutes) throw new BadRequestException('Window is shorter than one slot');
      return { dayOfWeek: e.dayOfWeek, startMinute, endMinute, slotMinutes: e.slotMinutes };
    });
    if (hasOverlap(entries)) throw new BadRequestException('Schedule windows overlap on the same day');

    // Existing appointments are untouched: changing availability never silently cancels bookings.
    await this.prisma.$transaction([
      this.prisma.doctorSchedule.deleteMany({ where: { tenantId: facility.tenantId, facilityId: facility.id, doctorId } }),
      this.prisma.doctorSchedule.createMany({
        data: entries.map((e) => ({ ...e, tenantId: facility.tenantId, facilityId: facility.id, doctorId })),
      }),
    ]);
    await this.audit.record(
      { action: 'schedule.replace', resourceType: 'DoctorSchedule', resourceId: doctorId, tenantId: facility.tenantId, userId: user.id, metadata: { windows: entries.length } },
      meta,
    );
    return { items: dto.entries };
  }

  @Get(':doctorId/availability')
  @RequirePermissions(PERMISSIONS.APPOINTMENT_READ)
  async availability(@Param('doctorId', ParseUUIDPipe) doctorId: string, @Query() q: AvailabilityQuery, @CurrentUser() user: AuthUser) {
    const facility = await requireFacility(this.prisma, user, q.facilityId);
    await this.requireDoctor(doctorId, facility.id, facility.tenantId);
    const schedules = await this.prisma.doctorSchedule.findMany({
      where: { tenantId: facility.tenantId, facilityId: facility.id, doctorId, isActive: true },
    });
    const slots = generateSlots(schedules, q.date, facility.timezone);
    const taken = await this.prisma.appointment.findMany({
      where: { doctorId, visitDate: new Date(`${q.date}T00:00:00Z`), status: { notIn: ['CANCELLED', 'NO_SHOW'] } },
      select: { startsAt: true },
    });
    const takenSet = new Set(taken.map((t) => t.startsAt.getTime()));
    const now = this.clock.now().getTime();
    return {
      date: q.date,
      timezone: facility.timezone,
      slots: slots.map((s) => ({
        startsAt: s.startsAt.toISOString(),
        endsAt: s.endsAt.toISOString(),
        available: !takenSet.has(s.startsAt.getTime()) && s.startsAt.getTime() > now,
      })),
    };
  }

  private async requireDoctor(doctorId: string, facilityId: string, tenantId: string) {
    const doctor = await this.prisma.user.findFirst({
      where: {
        id: doctorId, tenantId, deletedAt: null, isActive: true,
        roles: { some: { role: { name: 'DOCTOR' } } },
        facilities: { some: { facilityId } },
      },
      select: { id: true },
    });
    if (!doctor) throw new NotFoundException('Doctor not found at this facility');
  }
}
