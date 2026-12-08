import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from './config/env';
import { CLOCK, systemClock } from './common/clock';
import { PrismaModule } from './prisma/prisma.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { HealthController } from './health/health.controller';
import { TenantsController } from './tenants/tenants.controller';
import { TenantsService } from './tenants/tenants.service';
import { FacilitiesController } from './facilities/facilities.controller';
import { UsersController } from './users/users.controller';
import { PatientsController } from './patients/patients.controller';
import { DoctorsController } from './doctors/doctors.controller';
import { AppointmentsController } from './appointments/appointments.controller';
import { ClinicalController } from './clinical/clinical.controller';
import { LabController } from './lab/lab.controller';
import { PharmacyController } from './pharmacy/pharmacy.controller';
import { BillingController } from './billing/billing.controller';
import { AbdmModule } from './abdm/abdm.module';
import { JobsModule } from './jobs/jobs.module';
import { AuditController } from './audit/audit.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { ReportsController } from './reports/reports.controller';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }), PrismaModule, AuditModule, AuthModule, JobsModule, AbdmModule],
  controllers: [
    HealthController, TenantsController, FacilitiesController, UsersController,
    PatientsController, DoctorsController, AppointmentsController, ClinicalController,
    LabController, PharmacyController, BillingController, AuditController, DashboardController, ReportsController,
  ],
  providers: [TenantsService, { provide: CLOCK, useValue: systemClock }],
})
export class AppModule {}
