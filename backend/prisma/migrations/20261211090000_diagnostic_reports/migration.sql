-- Step 4: multi-parameter results, report text, order category and encrypted attachments. Additive only.

-- CreateEnum
CREATE TYPE "DiagnosticCategory" AS ENUM ('LABORATORY', 'IMAGING', 'OTHER');

-- CreateEnum
CREATE TYPE "AttachmentKind" AS ENUM ('REPORT', 'IMAGE', 'DOCUMENT');

-- AlterTable
ALTER TABLE "LabOrder" ADD COLUMN     "category" "DiagnosticCategory" NOT NULL DEFAULT 'LABORATORY';

-- AlterTable
ALTER TABLE "LabResult" ADD COLUMN     "conclusion" TEXT;

-- CreateTable
CREATE TABLE "LabResultComponent" (
    "id" UUID NOT NULL,
    "labResultId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT,
    "value" TEXT NOT NULL,
    "unit" TEXT,
    "referenceRange" TEXT,
    "flag" TEXT,

    CONSTRAINT "LabResultComponent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Attachment" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "encounterId" UUID,
    "labOrderId" UUID,
    "kind" "AttachmentKind" NOT NULL,
    "title" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "uploadedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removedAt" TIMESTAMP(3),
    "removedById" UUID,
    "removedReason" TEXT,

    CONSTRAINT "Attachment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LabResultComponent_labResultId_idx" ON "LabResultComponent"("labResultId");

-- CreateIndex
CREATE UNIQUE INDEX "Attachment_storageKey_key" ON "Attachment"("storageKey");

-- CreateIndex
CREATE INDEX "Attachment_labOrderId_idx" ON "Attachment"("labOrderId");

-- CreateIndex
CREATE INDEX "Attachment_encounterId_idx" ON "Attachment"("encounterId");

-- CreateIndex
CREATE INDEX "Attachment_tenantId_patientId_createdAt_idx" ON "Attachment"("tenantId", "patientId", "createdAt");

-- AddForeignKey
ALTER TABLE "LabResultComponent" ADD CONSTRAINT "LabResultComponent_labResultId_fkey" FOREIGN KEY ("labResultId") REFERENCES "LabResult"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_encounterId_fkey" FOREIGN KEY ("encounterId") REFERENCES "Encounter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_labOrderId_fkey" FOREIGN KEY ("labOrderId") REFERENCES "LabOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- An attachment belongs to exactly one of: a lab order, an encounter.
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_one_owner" CHECK (("labOrderId" IS NULL) <> ("encounterId" IS NULL));
