-- Step 8: care contexts (one per outpatient visit, one per admission). Additive, with a backfill of existing visits.

-- CreateEnum
CREATE TYPE "HiType" AS ENUM ('OPConsultation', 'Prescription', 'DiagnosticReport', 'DischargeSummary', 'ImmunizationRecord', 'HealthDocumentRecord', 'WellnessRecord', 'Invoice');

-- CreateEnum
CREATE TYPE "CareContextKind" AS ENUM ('OPD', 'IPD');

-- CreateEnum
CREATE TYPE "CareContextLinkStatus" AS ENUM ('NOT_LINKED', 'INITIATED', 'PENDING_VERIFICATION', 'LINKED', 'FAILED', 'EXPIRED');

-- AlterTable
ALTER TABLE "FhirDocument" ADD COLUMN     "careContextId" UUID,
ADD COLUMN     "hiType" "HiType";

-- CreateTable
CREATE TABLE "CareContext" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "kind" "CareContextKind" NOT NULL,
    "sourceId" UUID NOT NULL,
    "referenceNumber" TEXT NOT NULL,
    "display" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "linkStatus" "CareContextLinkStatus" NOT NULL DEFAULT 'NOT_LINKED',
    "linkStatusAt" TIMESTAMP(3),
    "linkError" TEXT,
    "linkedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CareContext_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CareContext_referenceNumber_key" ON "CareContext"("referenceNumber");

-- CreateIndex
CREATE INDEX "CareContext_tenantId_patientId_idx" ON "CareContext"("tenantId", "patientId");

-- CreateIndex
CREATE INDEX "CareContext_tenantId_facilityId_linkStatus_idx" ON "CareContext"("tenantId", "facilityId", "linkStatus");

-- CreateIndex
CREATE UNIQUE INDEX "CareContext_kind_sourceId_key" ON "CareContext"("kind", "sourceId");

-- AddForeignKey
ALTER TABLE "FhirDocument" ADD CONSTRAINT "FhirDocument_careContextId_fkey" FOREIGN KEY ("careContextId") REFERENCES "CareContext"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill: one care context per existing encounter and admission. The display matches
-- careContextDisplay() in src/abdm/hip/care-contexts.ts: day in the facility's time zone, English month abbreviations.
INSERT INTO "CareContext" ("id", "tenantId", "facilityId", "patientId", "kind", "sourceId", "referenceNumber", "display", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), e."tenantId", e."facilityId", e."patientId", 'OPD', e."id", gen_random_uuid()::text,
       'OPD visit on ' || to_char((e."startedAt" AT TIME ZONE 'UTC') AT TIME ZONE f."timezone", 'DD Mon YYYY') || ', ' || f."name",
       true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Encounter" e JOIN "Facility" f ON f."id" = e."facilityId";

INSERT INTO "CareContext" ("id", "tenantId", "facilityId", "patientId", "kind", "sourceId", "referenceNumber", "display", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid(), a."tenantId", a."facilityId", a."patientId", 'IPD', a."id", gen_random_uuid()::text,
       'Admission on ' || to_char((a."admittedAt" AT TIME ZONE 'UTC') AT TIME ZONE f."timezone", 'DD Mon YYYY') || ', ' || f."name",
       a."status" <> 'CANCELLED', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Admission" a JOIN "Facility" f ON f."id" = a."facilityId";

-- Backfill: documents from step 7 get their HI type and care context.
UPDATE "FhirDocument" d SET "hiType" = (CASE d."profile"
    WHEN 'OPConsultRecord' THEN 'OPConsultation' WHEN 'PrescriptionRecord' THEN 'Prescription'
    WHEN 'DiagnosticReportRecord' THEN 'DiagnosticReport' WHEN 'DischargeSummaryRecord' THEN 'DischargeSummary' END)::"HiType";
UPDATE "FhirDocument" d SET "careContextId" = c."id" FROM "CareContext" c
WHERE c."kind" = 'OPD' AND d."sourceType" = 'ENCOUNTER' AND c."sourceId" = d."sourceId";
UPDATE "FhirDocument" d SET "careContextId" = c."id" FROM "Prescription" p JOIN "CareContext" c ON c."kind" = 'OPD' AND c."sourceId" = p."encounterId"
WHERE d."sourceType" = 'PRESCRIPTION' AND d."sourceId" = p."id";
UPDATE "FhirDocument" d SET "careContextId" = c."id" FROM "LabOrder" o JOIN "CareContext" c ON c."kind" = 'OPD' AND c."sourceId" = o."encounterId"
WHERE d."sourceType" = 'LAB_ORDER' AND d."sourceId" = o."id";
UPDATE "FhirDocument" d SET "careContextId" = c."id" FROM "CareContext" c
WHERE c."kind" = 'IPD' AND d."sourceType" = 'DISCHARGE_SUMMARY' AND c."sourceId" = d."sourceId";
