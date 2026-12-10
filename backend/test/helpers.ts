import { INestApplication } from '@nestjs/common';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { CLOCK } from '../src/common/clock';
import { configureApp } from '../src/app.setup';
import { hashPassword } from '../src/auth/password';
import { RESET_TOKEN_DELIVERY } from '../src/auth/auth.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { seedRolesAndPermissions } from '../src/seed/seed-core';

export const STRONG_PW = 'Str0ng-Passw0rd!';
export const SUPER = { email: 'root@platform.test', password: 'Sup3r-Admin-Passw0rd!' };

export interface TestCtx {
  app: INestApplication;
  prisma: PrismaService;
  http: () => ReturnType<typeof request>;
  resetTokens: Map<string, string>;
  /** Tests can move time: ctx.clock.current = new Date(...) */
  /** `tickMs` > 0 makes every read move the clock on, so events in one flow get distinct, ordered times. */
  clock: { current: Date; tickMs: number };
}

export async function bootstrap(customize: (b: TestingModuleBuilder) => TestingModuleBuilder = (b) => b): Promise<TestCtx> {
  const resetTokens = new Map<string, string>();
  // Wed 2030-05-15 07:30 IST: far enough ahead that every fixture date stays in the "future".
  const clock = { current: new Date('2030-05-15T02:00:00.000Z'), tickMs: 0 };
  const mod = await customize(Test.createTestingModule({ imports: [AppModule] }))
    .overrideProvider(CLOCK)
    .useValue({
      now: () => {
        const t = clock.current;
        if (clock.tickMs) clock.current = new Date(t.getTime() + clock.tickMs);
        return t;
      },
    })
    .overrideProvider(RESET_TOKEN_DELIVERY)
    .useValue({ async send(t: { email: string }, token: string) { resetTokens.set(t.email, token); } })
    .compile();
  const app = mod.createNestApplication();
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  const prisma = app.get(PrismaService);

  await prisma.$executeRawUnsafe(
    'TRUNCATE "DataTransfer","Consent","InboundRequest","LinkSession","HiecmRequest","LinkToken","FhirDocument","CareContext","DischargeSummary","Admission","Department","Attachment","LabResultComponent","PractitionerProfile","MedicalHistoryEntry","Allergy","ConsultationRecord","Job","PatientAbha","PatientAbhaAddress","AbhaSession","AbdmFacility","AbdmCounter","ScanShareRequest","AbdmCallback","AbdmLog","Refund","Payment","InvoiceItem","Invoice","TenantSequence","DispensingItem","DispensingRecord","StockMovement","StockBatch","InventoryItem","LabResult","LabOrder","PrescriptionItem","Prescription","Diagnosis","ClinicalNote","Vital","Encounter","AppointmentHistory","Appointment","DoctorSchedule","Patient","UhidSequence","AuditLog","RefreshTokenSession","PasswordResetToken","UserRole","RolePermission","UserFacilityAssignment","User","Facility","Role","Permission","Tenant" CASCADE',
  );
  await seedRolesAndPermissions(prisma);
  const superRole = await prisma.role.findFirstOrThrow({ where: { tenantId: null, name: 'SUPER_ADMIN' } });
  await prisma.user.create({
    data: {
      email: SUPER.email,
      fullName: 'Root',
      passwordHash: await hashPassword(SUPER.password),
      roles: { create: { roleId: superRole.id } },
    },
  });
  return { app, prisma, http: () => request(app.getHttpServer()), resetTokens, clock };
}

export async function login(ctx: TestCtx, email: string, password: string, tenantCode?: string) {
  const res = await ctx.http().post('/api/v1/auth/login').send({ email, password, tenantCode });
  return res;
}

export async function tokensFor(ctx: TestCtx, email: string, password: string, tenantCode?: string) {
  const res = await login(ctx, email, password, tenantCode);
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { accessToken: string; refreshToken: string };
}

export const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
