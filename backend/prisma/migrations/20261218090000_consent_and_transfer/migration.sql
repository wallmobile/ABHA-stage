-- Step 11: consent artefacts and encrypted data transfer. Additive only.

-- CreateEnum
CREATE TYPE "ConsentStatus" AS ENUM ('GRANTED', 'REVOKED', 'EXPIRED', 'DENIED');

-- CreateEnum
CREATE TYPE "ConsentSignature" AS ENUM ('UNVERIFIED');

-- CreateEnum
CREATE TYPE "TransferStatus" AS ENUM ('ACKNOWLEDGED', 'TRANSFERRED', 'FAILED', 'REFUSED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "HiecmOperation" ADD VALUE 'ON_CONSENT_NOTIFY';
ALTER TYPE "HiecmOperation" ADD VALUE 'ON_HI_REQUEST';
ALTER TYPE "HiecmOperation" ADD VALUE 'HI_NOTIFY';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "InboundKind" ADD VALUE 'CONSENT_NOTIFY';
ALTER TYPE "InboundKind" ADD VALUE 'HI_REQUEST';

-- CreateTable
CREATE TABLE "Consent" (
    "id" UUID NOT NULL,
    "artefactId" TEXT NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "hipId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "status" "ConsentStatus" NOT NULL,
    "signature" "ConsentSignature" NOT NULL DEFAULT 'UNVERIFIED',
    "detailEnc" TEXT NOT NULL,
    "signatureEnc" TEXT,
    "hiuId" TEXT NOT NULL,
    "hiuName" TEXT NOT NULL,
    "purposeCode" TEXT NOT NULL,
    "purposeText" TEXT NOT NULL,
    "hiTypes" TEXT[],
    "accessMode" TEXT NOT NULL,
    "rangeFrom" TIMESTAMP(3) NOT NULL,
    "rangeTo" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "careContextRefs" TEXT[],
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "statusChangedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Consent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DataTransfer" (
    "id" UUID NOT NULL,
    "consentId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "hipId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "transactionId" TEXT NOT NULL,
    "status" "TransferStatus" NOT NULL,
    "rangeFrom" TIMESTAMP(3) NOT NULL,
    "rangeTo" TIMESTAMP(3) NOT NULL,
    "dataPushHost" TEXT NOT NULL,
    "careContextRefs" TEXT[],
    "sent" JSONB NOT NULL,
    "pageCount" INTEGER NOT NULL DEFAULT 0,
    "pagesSent" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "DataTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Consent_artefactId_key" ON "Consent"("artefactId");

-- CreateIndex
CREATE INDEX "Consent_tenantId_patientId_receivedAt_idx" ON "Consent"("tenantId", "patientId", "receivedAt");

-- CreateIndex
CREATE INDEX "DataTransfer_consentId_idx" ON "DataTransfer"("consentId");

-- CreateIndex
CREATE UNIQUE INDEX "DataTransfer_hipId_transactionId_key" ON "DataTransfer"("hipId", "transactionId");

-- AddForeignKey
ALTER TABLE "DataTransfer" ADD CONSTRAINT "DataTransfer_consentId_fkey" FOREIGN KEY ("consentId") REFERENCES "Consent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
