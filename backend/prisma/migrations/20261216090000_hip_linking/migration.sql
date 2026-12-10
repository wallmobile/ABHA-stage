-- Step 9: HIP-initiated linking, link tokens and SMS notification. Additive only.

-- CreateEnum
CREATE TYPE "HiecmOperation" AS ENUM ('LINK_TOKEN', 'LINK_CARE_CONTEXT', 'CONTEXT_NOTIFY', 'SMS_NOTIFY');

-- CreateEnum
CREATE TYPE "HiecmRequestStatus" AS ENUM ('ACCEPTED', 'REFUSED', 'ANSWERED', 'FAILED', 'NO_ANSWER');

-- CreateEnum
CREATE TYPE "LinkTokenStatus" AS ENUM ('REQUESTED', 'ACTIVE', 'FAILED', 'REVOKED');

-- AlterTable
ALTER TABLE "CareContext" ADD COLUMN     "smsNotifiedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "HiecmRequest" (
    "id" UUID NOT NULL,
    "requestId" TEXT NOT NULL,
    "operation" "HiecmOperation" NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "hipId" TEXT NOT NULL,
    "patientId" UUID,
    "careContextIds" UUID[],
    "linkTokenId" UUID,
    "status" "HiecmRequestStatus" NOT NULL,
    "httpStatus" INTEGER,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL,
    "answeredAt" TIMESTAMP(3),

    CONSTRAINT "HiecmRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LinkToken" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "hipId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "abhaAddress" TEXT NOT NULL,
    "status" "LinkTokenStatus" NOT NULL,
    "tokenEnc" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "issuedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "errorCode" TEXT,
    "errorMessage" TEXT,

    CONSTRAINT "LinkToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HiecmRequest_requestId_key" ON "HiecmRequest"("requestId");

-- CreateIndex
CREATE INDEX "HiecmRequest_tenantId_patientId_sentAt_idx" ON "HiecmRequest"("tenantId", "patientId", "sentAt");

-- CreateIndex
CREATE INDEX "HiecmRequest_status_sentAt_idx" ON "HiecmRequest"("status", "sentAt");

-- CreateIndex
CREATE INDEX "LinkToken_patientId_hipId_status_idx" ON "LinkToken"("patientId", "hipId", "status");

-- At most one usable or pending link token per patient, HIP and ABHA address.
CREATE UNIQUE INDEX "LinkToken_one_open" ON "LinkToken"("patientId", "hipId", "abhaAddress") WHERE "status" IN ('REQUESTED', 'ACTIVE');
