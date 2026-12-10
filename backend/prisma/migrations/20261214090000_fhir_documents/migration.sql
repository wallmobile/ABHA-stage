-- Step 7: generated FHIR documents (encrypted), versioned per source record. Additive only.

-- CreateEnum
CREATE TYPE "FhirSourceType" AS ENUM ('ENCOUNTER', 'PRESCRIPTION', 'LAB_ORDER', 'DISCHARGE_SUMMARY');

-- CreateEnum
CREATE TYPE "FhirCheckStatus" AS ENUM ('PASSED', 'FAILED');

-- CreateEnum
CREATE TYPE "FhirValidationStatus" AS ENUM ('NOT_RUN', 'PASSED', 'FAILED');

-- CreateTable
CREATE TABLE "FhirDocument" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "sourceType" "FhirSourceType" NOT NULL,
    "sourceId" UUID NOT NULL,
    "profile" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "bundleId" UUID NOT NULL,
    "contentEnc" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "precheck" "FhirCheckStatus" NOT NULL,
    "precheckIssues" JSONB NOT NULL,
    "validation" "FhirValidationStatus" NOT NULL DEFAULT 'NOT_RUN',
    "validationIssues" JSONB,
    "validatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "supersededAt" TIMESTAMP(3),
    "withdrawnReason" TEXT,

    CONSTRAINT "FhirDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FhirDocument_bundleId_key" ON "FhirDocument"("bundleId");

-- CreateIndex
CREATE INDEX "FhirDocument_tenantId_patientId_createdAt_idx" ON "FhirDocument"("tenantId", "patientId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "FhirDocument_sourceType_sourceId_version_key" ON "FhirDocument"("sourceType", "sourceId", "version");

-- One current version per source record.
CREATE UNIQUE INDEX "FhirDocument_one_current" ON "FhirDocument"("sourceType", "sourceId") WHERE "supersededAt" IS NULL;
