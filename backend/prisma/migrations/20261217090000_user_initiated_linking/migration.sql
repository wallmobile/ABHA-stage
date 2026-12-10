-- Step 10: discovery and user-initiated linking. Additive only.

-- CreateEnum
CREATE TYPE "InboundKind" AS ENUM ('DISCOVER', 'LINK_INIT', 'LINK_CONFIRM');

-- CreateEnum
CREATE TYPE "InboundStatus" AS ENUM ('RECEIVED', 'ANSWERED', 'ANSWER_FAILED');

-- CreateEnum
CREATE TYPE "LinkSessionStatus" AS ENUM ('OTP_SENT', 'CONFIRMED', 'FAILED', 'EXPIRED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "HiecmOperation" ADD VALUE 'ON_DISCOVER';
ALTER TYPE "HiecmOperation" ADD VALUE 'ON_INIT';
ALTER TYPE "HiecmOperation" ADD VALUE 'ON_CONFIRM';

-- CreateTable
CREATE TABLE "InboundRequest" (
    "id" UUID NOT NULL,
    "requestId" TEXT NOT NULL,
    "kind" "InboundKind" NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "hipId" TEXT NOT NULL,
    "transactionId" TEXT,
    "payloadEnc" TEXT NOT NULL,
    "headerNames" TEXT[],
    "status" "InboundStatus" NOT NULL DEFAULT 'RECEIVED',
    "outcome" TEXT,
    "patientId" UUID,
    "careContextIds" UUID[],
    "answerError" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "answeredAt" TIMESTAMP(3),

    CONSTRAINT "InboundRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LinkSession" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "hipId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "transactionId" TEXT NOT NULL,
    "abhaAddress" TEXT NOT NULL,
    "careContextIds" UUID[],
    "linkRefNumber" TEXT NOT NULL,
    "otpHash" TEXT NOT NULL,
    "otpExpiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "status" "LinkSessionStatus" NOT NULL DEFAULT 'OTP_SENT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" TIMESTAMP(3),

    CONSTRAINT "LinkSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InboundRequest_requestId_key" ON "InboundRequest"("requestId");

-- CreateIndex
CREATE INDEX "InboundRequest_tenantId_facilityId_receivedAt_idx" ON "InboundRequest"("tenantId", "facilityId", "receivedAt");

-- CreateIndex
CREATE INDEX "InboundRequest_transactionId_idx" ON "InboundRequest"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "LinkSession_linkRefNumber_key" ON "LinkSession"("linkRefNumber");

-- CreateIndex
CREATE INDEX "LinkSession_patientId_status_idx" ON "LinkSession"("patientId", "status");
