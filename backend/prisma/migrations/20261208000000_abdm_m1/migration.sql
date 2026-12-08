-- CreateEnum
CREATE TYPE "AbhaSessionPurpose" AS ENUM ('ENROL', 'VERIFY');

-- CreateEnum
CREATE TYPE "AbhaSessionStatus" AS ENUM ('PENDING', 'VERIFIED', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "AbhaLinkStatus" AS ENUM ('VERIFIED', 'SELF_SHARED');

-- CreateEnum
CREATE TYPE "ShareStatus" AS ENUM ('REGISTERED', 'NEEDS_REVIEW');

-- CreateEnum
CREATE TYPE "ShareAckStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "CallbackStatus" AS ENUM ('RECEIVED', 'PROCESSING', 'PROCESSED', 'FAILED');

-- DropForeignKey
ALTER TABLE "Patient" DROP CONSTRAINT "Patient_createdById_fkey";

-- AlterTable
ALTER TABLE "Patient" ADD COLUMN     "dobEstimated" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "createdById" DROP NOT NULL;

-- CreateTable
CREATE TABLE "PatientAbha" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "abhaNumberEnc" TEXT,
    "abhaNumberHash" TEXT,
    "status" "AbhaLinkStatus" NOT NULL,
    "environment" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "kycVerified" BOOLEAN,
    "verifiedAt" TIMESTAMP(3),
    "sessionId" UUID,
    "linkedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientAbha_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatientAbhaAddress" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "addressEnc" TEXT NOT NULL,
    "addressHash" TEXT NOT NULL,
    "preferred" BOOLEAN NOT NULL DEFAULT true,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "environment" TEXT NOT NULL,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unlinkedAt" TIMESTAMP(3),

    CONSTRAINT "PatientAbhaAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AbhaSession" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "createdById" UUID NOT NULL,
    "purpose" "AbhaSessionPurpose" NOT NULL,
    "method" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "status" "AbhaSessionStatus" NOT NULL DEFAULT 'PENDING',
    "txnId" TEXT,
    "otpSentAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "resendCount" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT,
    "failureCode" TEXT,
    "isNew" BOOLEAN,
    "identifierEnc" TEXT,
    "profileEnc" TEXT,
    "userTokenEnc" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "consent" JSONB,
    "mobileTxnId" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "patientId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AbhaSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AbdmFacility" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "hipId" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "configuredBy" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AbdmFacility_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AbdmCounter" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AbdmCounter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScanShareRequest" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "counterCode" TEXT NOT NULL,
    "status" "ShareStatus" NOT NULL,
    "profileEnc" TEXT NOT NULL,
    "addressHash" TEXT NOT NULL,
    "patientId" UUID,
    "newPatient" BOOLEAN NOT NULL DEFAULT false,
    "tokenNumber" INTEGER NOT NULL,
    "tokenDate" DATE NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "ackStatus" "ShareAckStatus" NOT NULL DEFAULT 'PENDING',
    "ackError" TEXT,
    "lastRequestId" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "history" JSONB NOT NULL,
    "reviewedById" UUID,
    "reviewedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScanShareRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AbdmCallback" (
    "id" UUID NOT NULL,
    "requestId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "status" "CallbackStatus" NOT NULL DEFAULT 'RECEIVED',
    "payloadEnc" TEXT,
    "error" TEXT,
    "shareRequestId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AbdmCallback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AbdmLog" (
    "id" UUID NOT NULL,
    "direction" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "correlationId" TEXT,
    "tenantId" UUID,
    "facilityId" UUID,
    "httpStatus" INTEGER,
    "errorCode" TEXT,
    "durationMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AbdmLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PatientAbha_patientId_key" ON "PatientAbha"("patientId");

-- CreateIndex
CREATE UNIQUE INDEX "PatientAbha_tenantId_abhaNumberHash_key" ON "PatientAbha"("tenantId", "abhaNumberHash");

-- CreateIndex
CREATE INDEX "PatientAbhaAddress_tenantId_patientId_idx" ON "PatientAbhaAddress"("tenantId", "patientId");

-- CreateIndex
CREATE INDEX "PatientAbhaAddress_tenantId_addressHash_idx" ON "PatientAbhaAddress"("tenantId", "addressHash");

-- CreateIndex
CREATE INDEX "AbhaSession_tenantId_createdById_createdAt_idx" ON "AbhaSession"("tenantId", "createdById", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AbdmFacility_facilityId_key" ON "AbdmFacility"("facilityId");

-- CreateIndex
CREATE UNIQUE INDEX "AbdmFacility_hipId_key" ON "AbdmFacility"("hipId");

-- CreateIndex
CREATE UNIQUE INDEX "AbdmCounter_facilityId_code_key" ON "AbdmCounter"("facilityId", "code");

-- CreateIndex
CREATE INDEX "ScanShareRequest_tenantId_facilityId_createdAt_idx" ON "ScanShareRequest"("tenantId", "facilityId", "createdAt");

-- CreateIndex
CREATE INDEX "ScanShareRequest_facilityId_counterCode_addressHash_idx" ON "ScanShareRequest"("facilityId", "counterCode", "addressHash");

-- CreateIndex
CREATE UNIQUE INDEX "ScanShareRequest_facilityId_counterCode_tokenDate_tokenNumb_key" ON "ScanShareRequest"("facilityId", "counterCode", "tokenDate", "tokenNumber");

-- CreateIndex
CREATE UNIQUE INDEX "AbdmCallback_requestId_key" ON "AbdmCallback"("requestId");

-- CreateIndex
CREATE INDEX "AbdmCallback_status_createdAt_idx" ON "AbdmCallback"("status", "createdAt");

-- CreateIndex
CREATE INDEX "AbdmLog_tenantId_createdAt_idx" ON "AbdmLog"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "AbdmLog_createdAt_idx" ON "AbdmLog"("createdAt");

-- AddForeignKey
ALTER TABLE "Patient" ADD CONSTRAINT "Patient_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- An ABHA address can be actively linked to only one patient within a hospital.
CREATE UNIQUE INDEX "PatientAbhaAddress_active_key" ON "PatientAbhaAddress" ("tenantId", "addressHash") WHERE "unlinkedAt" IS NULL;

-- Grant the M1 permissions on existing databases (the seed script mirrors the same matrix from code).
INSERT INTO "Permission" ("id", "key")
SELECT gen_random_uuid(), k FROM (VALUES
  ('abha:read'), ('abha:manage'), ('scanshare:manage'), ('abdm:counter:manage'), ('abdm:facility:link')
) AS v(k)
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id" FROM (VALUES
  ('RECEPTIONIST', 'abha:read'), ('RECEPTIONIST', 'abha:manage'), ('RECEPTIONIST', 'scanshare:manage'),
  ('DOCTOR', 'abha:read'), ('NURSE', 'abha:read'),
  ('HOSPITAL_ADMIN', 'abha:read'), ('HOSPITAL_ADMIN', 'abdm:counter:manage'),
  ('SUPER_ADMIN', 'abdm:facility:link')
) AS v(role, perm)
JOIN "Role" r ON r."name" = v.role AND r."tenantId" IS NULL
JOIN "Permission" p ON p."key" = v.perm
ON CONFLICT DO NOTHING;
