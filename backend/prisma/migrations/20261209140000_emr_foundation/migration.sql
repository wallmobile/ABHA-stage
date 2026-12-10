-- CreateEnum
CREATE TYPE "HistoryKind" AS ENUM ('CONDITION', 'SURGERY', 'FAMILY', 'MEDICATION');

-- CreateEnum
CREATE TYPE "EmrStatus" AS ENUM ('ACTIVE', 'RESOLVED', 'ENTERED_IN_ERROR');

-- CreateEnum
CREATE TYPE "AllergyCategory" AS ENUM ('FOOD', 'MEDICATION', 'ENVIRONMENT', 'BIOLOGIC');

-- CreateEnum
CREATE TYPE "AllergySeverity" AS ENUM ('MILD', 'MODERATE', 'SEVERE');

-- CreateEnum
CREATE TYPE "AllergyCriticality" AS ENUM ('LOW', 'HIGH', 'UNABLE_TO_ASSESS');

-- CreateTable
CREATE TABLE "PractitionerProfile" (
    "userId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "qualification" TEXT NOT NULL,
    "registrationNumber" TEXT NOT NULL,
    "registrationCouncil" TEXT NOT NULL,
    "specialty" TEXT,
    "hprId" TEXT,
    "updatedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PractitionerProfile_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "MedicalHistoryEntry" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "kind" "HistoryKind" NOT NULL,
    "description" TEXT NOT NULL,
    "code" TEXT,
    "onset" TEXT,
    "relationship" TEXT,
    "status" "EmrStatus" NOT NULL DEFAULT 'ACTIVE',
    "note" TEXT,
    "encounterId" UUID,
    "recordedById" UUID NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "supersedesId" UUID,
    "supersededAt" TIMESTAMP(3),
    "amendmentReason" TEXT,

    CONSTRAINT "MedicalHistoryEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Allergy" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "substance" TEXT NOT NULL,
    "code" TEXT,
    "category" "AllergyCategory" NOT NULL,
    "reaction" TEXT,
    "severity" "AllergySeverity",
    "criticality" "AllergyCriticality" NOT NULL DEFAULT 'UNABLE_TO_ASSESS',
    "status" "EmrStatus" NOT NULL DEFAULT 'ACTIVE',
    "note" TEXT,
    "encounterId" UUID,
    "recordedById" UUID NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "supersedesId" UUID,
    "supersededAt" TIMESTAMP(3),
    "amendmentReason" TEXT,

    CONSTRAINT "Allergy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConsultationRecord" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "encounterId" UUID NOT NULL,
    "chiefComplaints" JSONB NOT NULL,
    "symptoms" TEXT,
    "examination" TEXT,
    "observations" TEXT,
    "treatmentPlan" TEXT,
    "authorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "supersedesId" UUID,
    "supersededAt" TIMESTAMP(3),
    "amendmentReason" TEXT,

    CONSTRAINT "ConsultationRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PractitionerProfile_tenantId_registrationCouncil_registrati_key" ON "PractitionerProfile"("tenantId", "registrationCouncil", "registrationNumber");

-- CreateIndex
CREATE UNIQUE INDEX "MedicalHistoryEntry_supersedesId_key" ON "MedicalHistoryEntry"("supersedesId");

-- CreateIndex
CREATE INDEX "MedicalHistoryEntry_tenantId_patientId_kind_idx" ON "MedicalHistoryEntry"("tenantId", "patientId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "Allergy_supersedesId_key" ON "Allergy"("supersedesId");

-- CreateIndex
CREATE INDEX "Allergy_tenantId_patientId_idx" ON "Allergy"("tenantId", "patientId");

-- CreateIndex
CREATE UNIQUE INDEX "ConsultationRecord_supersedesId_key" ON "ConsultationRecord"("supersedesId");

-- CreateIndex
CREATE INDEX "ConsultationRecord_encounterId_createdAt_idx" ON "ConsultationRecord"("encounterId", "createdAt");

-- AddForeignKey
ALTER TABLE "ConsultationRecord" ADD CONSTRAINT "ConsultationRecord_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "Encounter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One live consultation findings record per encounter.
CREATE UNIQUE INDEX "ConsultationRecord_one_live_per_encounter_key" ON "ConsultationRecord" ("encounterId") WHERE "supersededAt" IS NULL;

-- Grant the EMR history permission on existing databases (the seed mirrors the matrix from code).
INSERT INTO "Permission" ("id", "key") VALUES (gen_random_uuid(), 'emr:history:record') ON CONFLICT ("key") DO NOTHING;
INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM "Role" r JOIN "Permission" p ON p."key" = 'emr:history:record'
WHERE r."tenantId" IS NULL AND r."name" IN ('DOCTOR', 'NURSE')
ON CONFLICT DO NOTHING;
