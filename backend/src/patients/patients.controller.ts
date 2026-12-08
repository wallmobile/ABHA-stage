import {
  BadRequestException, Body, ConflictException, Controller, Get, Inject, NotFoundException,
  Param, ParseUUIDPipe, Patch, Post, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service';
import { CLOCK, type Clock } from '../common/clock';
import { CurrentUser, Meta, RequirePermissions, type AuthUser, type RequestMeta } from '../common/auth.types';
import { requireFacility } from '../common/facility-scope';
import { PERMISSIONS } from '../common/permissions';
import { pageArgs } from '../common/tenant-scope';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePatientDto, PatientSearchQuery, UpdatePatientDto } from './patients.dto';

const normalize = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const maskPhone = (p: string) => (p.length <= 4 ? p : `${'*'.repeat(p.length - 4)}${p.slice(-4)}`);

const listSelect = { id: true, uhid: true, fullName: true, dateOfBirth: true, gender: true, phone: true } as const;
const iso = (d: Date) => d.toISOString().slice(0, 10);

@ApiTags('patients')
@ApiBearerAuth()
@Controller({ path: 'patients', version: '1' })
export class PatientsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Post()
  @RequirePermissions(PERMISSIONS.PATIENT_REGISTER)
  async register(@Body() dto: CreatePatientDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const tenantId = this.tenantOf(user);
    this.assertPlausibleDob(dto.dateOfBirth);
    if (dto.facilityId) await requireFacility(this.prisma, user, dto.facilityId);

    const nameKey = normalize(dto.fullName);
    const dob = new Date(`${dto.dateOfBirth}T00:00:00Z`);
    const phone = dto.phone.trim();

    if (!dto.confirmDuplicate) {
      const matches = await this.prisma.patient.findMany({
        where: {
          tenantId,
          deletedAt: null,
          OR: [
            { fullNameNormalized: nameKey, dateOfBirth: dob },
            { fullNameNormalized: nameKey, phone },
            { phone, dateOfBirth: dob },
          ],
        },
        select: listSelect,
        take: 5,
      });
      if (matches.length) {
        // 409 + structured body so the client can show candidates and resubmit with confirmDuplicate.
        throw new ConflictException({
          message: 'Possible duplicate patient',
          code: 'POSSIBLE_DUPLICATE',
          candidates: matches.map((m) => ({ ...m, dateOfBirth: iso(m.dateOfBirth), phone: maskPhone(m.phone) })),
        });
      }
    }

    const patient = await this.prisma.$transaction(async (tx) => {
      await tx.uhidSequence.createMany({ data: [{ tenantId, lastValue: 0 }], skipDuplicates: true });
      // Row-locking UPDATE ... RETURNING semantics: concurrent registrations get distinct numbers.
      const seq = await tx.uhidSequence.update({ where: { tenantId }, data: { lastValue: { increment: 1 } } });
      return tx.patient.create({
        data: {
          tenantId,
          uhid: `UH${String(seq.lastValue).padStart(7, '0')}`,
          fullName: dto.fullName.trim().replace(/\s+/g, ' '),
          fullNameNormalized: nameKey,
          dateOfBirth: dob,
          gender: dto.gender,
          phone,
          email: dto.email?.trim().toLowerCase(),
          address: dto.address?.trim(),
          registeredFacilityId: dto.facilityId,
          createdById: user.id,
        },
      });
    });

    await this.audit.record(
      { action: 'patient.register', resourceType: 'Patient', resourceId: patient.id, tenantId, userId: user.id, metadata: { duplicateConfirmed: !!dto.confirmDuplicate } },
      meta,
    );
    return this.present(patient);
  }

  @Get()
  @RequirePermissions(PERMISSIONS.PATIENT_READ)
  async search(@Query() q: PatientSearchQuery, @CurrentUser() user: AuthUser) {
    const tenantId = this.tenantOf(user);
    const term = q.q?.trim() ?? '';
    const base = { tenantId, deletedAt: null };
    let where: Record<string, unknown> = base;

    if (term) {
      if (/^uh\d+$/i.test(term)) where = { ...base, uhid: term.toUpperCase() };
      else if (/^\+?\d{3,15}$/.test(term)) where = { ...base, phone: { startsWith: term } };
      else if (term.length >= 2) where = { ...base, fullNameNormalized: { contains: normalize(term) } };
      else throw new BadRequestException('Search term must be at least 2 characters');
    }

    const [items, total] = await Promise.all([
      this.prisma.patient.findMany({ where, select: { ...listSelect, createdAt: true }, orderBy: { createdAt: 'desc' }, ...pageArgs(q) }),
      this.prisma.patient.count({ where }),
    ]);
    return {
      items: items.map((p) => ({ ...p, dateOfBirth: iso(p.dateOfBirth) })),
      total,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.PATIENT_READ)
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const patient = await this.find(id, user);
    await this.audit.record({ action: 'patient.read', resourceType: 'Patient', resourceId: id, tenantId: patient.tenantId, userId: user.id }, meta);
    return this.present(patient);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.PATIENT_UPDATE_DEMOGRAPHICS)
  async update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePatientDto, @CurrentUser() user: AuthUser, @Meta() meta: RequestMeta) {
    const existing = await this.find(id, user);
    if (dto.dateOfBirth) this.assertPlausibleDob(dto.dateOfBirth);

    const changed = Object.entries(dto).filter(([, v]) => v !== undefined).map(([k]) => k).sort();
    if (!changed.length) throw new BadRequestException('No fields to update');

    const updated = await this.prisma.patient.update({
      where: { id: existing.id },
      data: {
        fullName: dto.fullName?.trim().replace(/\s+/g, ' '),
        fullNameNormalized: dto.fullName ? normalize(dto.fullName) : undefined,
        dateOfBirth: dto.dateOfBirth ? new Date(`${dto.dateOfBirth}T00:00:00Z`) : undefined,
        gender: dto.gender,
        phone: dto.phone?.trim(),
        email: dto.email?.trim().toLowerCase(),
        address: dto.address?.trim(),
      },
    });
    // Field names only: values are personal data and don't belong in audit metadata.
    await this.audit.record(
      { action: 'patient.update', resourceType: 'Patient', resourceId: id, tenantId: existing.tenantId, userId: user.id, metadata: { fields: changed.join(',') } },
      meta,
    );
    return this.present(updated);
  }

  private tenantOf(user: AuthUser): string {
    if (!user.tenantId) throw new NotFoundException('Not found');
    return user.tenantId;
  }

  private async find(id: string, user: AuthUser) {
    const patient = await this.prisma.patient.findFirst({ where: { id, tenantId: this.tenantOf(user), deletedAt: null } });
    if (!patient) throw new NotFoundException('Patient not found');
    return patient;
  }

  private assertPlausibleDob(dob: string) {
    const d = new Date(`${dob}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || iso(d) !== dob) throw new BadRequestException('dateOfBirth is not a valid calendar date');
    if (d > this.clock.now()) throw new BadRequestException('dateOfBirth cannot be in the future');
    if (d.getUTCFullYear() < 1900) throw new BadRequestException('dateOfBirth is implausibly old');
  }

  private present(p: { dateOfBirth: Date } & Record<string, unknown>) {
    const { fullNameNormalized: _n, deletedAt: _d, ...rest } = p as Record<string, unknown>;
    return { ...rest, dateOfBirth: iso(p.dateOfBirth) };
  }
}
