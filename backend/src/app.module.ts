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
import { DepartmentsController } from './facilities/departments.controller';
import { FacilitiesController } from './facilities/facilities.controller';
import { UsersController } from './users/users.controller';
import { PatientsController } from './patients/patients.controller';
import { DoctorsController } from './doctors/doctors.controller';
import { AppointmentsController } from './appointments/appointments.controller';
import { ClinicalController } from './clinical/clinical.controller';
import { AdmissionsController } from './emr/admissions.controller';
import { FhirController } from './fhir/fhir.controller';
import { CareContextsController } from './abdm/hip/care-contexts.controller';
import { CareContextsService } from './abdm/hip/care-contexts.service';
import { HiecmCallbackController } from './abdm/hip/hiecm-callback.controller';
import { HiuCallbackController, HiuDataPushController } from './abdm/hiu/hiu-callback.controller';
import { HiuController } from './abdm/hiu/hiu.controller';
import { HiuService } from './abdm/hiu/hiu.service';
import { DataFlowService } from './abdm/hip/data-flow.service';
import { HipLinkingService } from './abdm/hip/linking.service';
import { MonitoringController } from './abdm/monitoring.controller';
import { MonitoringService } from './abdm/monitoring.service';
import { OTP_SENDER, SimulatedOtpSender, UnconfiguredOtpSender } from './abdm/hip/otp-sender';
import { UserLinkingService } from './abdm/hip/user-linking.service';
import { AbdmSettings } from './abdm/settings';
import { FhirDocumentsService } from './fhir/fhir-documents.service';
import { PrescriptionsController } from './emr/prescriptions.controller';
import { LabController } from './lab/lab.controller';
import { PharmacyController } from './pharmacy/pharmacy.controller';
import { BillingController } from './billing/billing.controller';
import { AbdmModule } from './abdm/abdm.module';
import { JobsModule } from './jobs/jobs.module';
import { AuditController } from './audit/audit.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { ReportsController } from './reports/reports.controller';
import { EmrController } from './emr/emr.controller';
import { AttachmentsController } from './files/attachments.controller';
import { FILE_STORE, LocalEncryptedFileStore } from './files/file-store';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }), PrismaModule, AuditModule, AuthModule, JobsModule, AbdmModule],
  controllers: [
    HealthController, TenantsController, FacilitiesController, UsersController,
    PatientsController, DoctorsController, AppointmentsController, ClinicalController,
    PrescriptionsController,
    LabController, PharmacyController, BillingController, AuditController, DashboardController, ReportsController, EmrController,
    AttachmentsController, DepartmentsController, AdmissionsController, FhirController, CareContextsController, HiecmCallbackController, HiuController, HiuCallbackController, HiuDataPushController, MonitoringController,
  ],
  providers: [TenantsService, FhirDocumentsService, CareContextsService, HipLinkingService, UserLinkingService, DataFlowService, HiuService, MonitoringService,
    // The linking OTP: simulated in mock mode; no SMS provider is integrated yet, so elsewhere it is not configured.
    { provide: OTP_SENDER, inject: [AbdmSettings], useFactory: (s: AbdmSettings) => (s.mode === 'mock' ? new SimulatedOtpSender() : new UnconfiguredOtpSender()) }, { provide: CLOCK, useValue: systemClock }, { provide: FILE_STORE, useClass: LocalEncryptedFileStore }],
})
export class AppModule {}
