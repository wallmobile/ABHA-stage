-- CreateEnum
CREATE TYPE "HiuRequestStatus" AS ENUM ('SENT', 'REQUESTED', 'GRANTED', 'DENIED', 'EXPIRED', 'REVOKED', 'FAILED');

-- CreateEnum
CREATE TYPE "HiuArtefactStatus" AS ENUM ('NOTIFIED', 'GRANTED', 'REVOKED', 'EXPIRED', 'DENIED');

-- CreateEnum
CREATE TYPE "HiuTransferStatus" AS ENUM ('SENT', 'ACKNOWLEDGED', 'RECEIVING', 'RECEIVED', 'FAILED');

-- CreateTable
CREATE TABLE "HiuConsentRequest" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "hiuId" TEXT NOT NULL,
    "patientId" UUID NOT NULL,
    "abhaAddressEnc" TEXT NOT NULL,
    "initRequestId" TEXT NOT NULL,
    "consentRequestId" TEXT,
    "status" "HiuRequestStatus" NOT NULL DEFAULT 'SENT',
    "purposeCode" TEXT NOT NULL,
    "purposeText" TEXT NOT NULL,
    "hiTypes" TEXT[],
    "accessMode" TEXT NOT NULL,
    "rangeFrom" TIMESTAMP(3) NOT NULL,
    "rangeTo" TIMESTAMP(3) NOT NULL,
    "dataEraseAt" TIMESTAMP(3) NOT NULL,
    "hipId" TEXT,
    "requesterName" TEXT NOT NULL,
    "error" TEXT,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HiuConsentRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HiuConsentArtefact" (
    "id" UUID NOT NULL,
    "requestRowId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "artefactId" TEXT NOT NULL,
    "status" "HiuArtefactStatus" NOT NULL DEFAULT 'NOTIFIED',
    "detailEnc" TEXT,
    "signatureEnc" TEXT,
    "hipId" TEXT,
    "hipName" TEXT,
    "hiTypes" TEXT[],
    "rangeFrom" TIMESTAMP(3),
    "rangeTo" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "fetchRequestId" TEXT,
    "fetchedAt" TIMESTAMP(3),
    "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HiuConsentArtefact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HiuDataRequest" (
    "id" UUID NOT NULL,
    "artefactRowId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "hiuId" TEXT NOT NULL,
    "requestedById" UUID NOT NULL,
    "requestId" TEXT NOT NULL,
    "transactionId" TEXT,
    "pushToken" TEXT NOT NULL,
    "status" "HiuTransferStatus" NOT NULL DEFAULT 'SENT',
    "rangeFrom" TIMESTAMP(3) NOT NULL,
    "rangeTo" TIMESTAMP(3) NOT NULL,
    "privateKeyEnc" TEXT,
    "nonce" TEXT NOT NULL,
    "pageCount" INTEGER,
    "pagesReceived" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "HiuDataRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HiuRecord" (
    "id" UUID NOT NULL,
    "dataRequestId" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "careContextReference" TEXT NOT NULL,
    "pageNumber" INTEGER NOT NULL,
    "hiType" TEXT,
    "media" TEXT NOT NULL,
    "contentEnc" TEXT NOT NULL,
    "checksumOk" BOOLEAN NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HiuRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HiuConsentRequest_initRequestId_key" ON "HiuConsentRequest"("initRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "HiuConsentRequest_consentRequestId_key" ON "HiuConsentRequest"("consentRequestId");

-- CreateIndex
CREATE INDEX "HiuConsentRequest_tenantId_facilityId_createdAt_idx" ON "HiuConsentRequest"("tenantId", "facilityId", "createdAt");

-- CreateIndex
CREATE INDEX "HiuConsentRequest_patientId_idx" ON "HiuConsentRequest"("patientId");

-- CreateIndex
CREATE UNIQUE INDEX "HiuConsentArtefact_artefactId_key" ON "HiuConsentArtefact"("artefactId");

-- CreateIndex
CREATE INDEX "HiuConsentArtefact_requestRowId_idx" ON "HiuConsentArtefact"("requestRowId");

-- CreateIndex
CREATE UNIQUE INDEX "HiuDataRequest_requestId_key" ON "HiuDataRequest"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "HiuDataRequest_transactionId_key" ON "HiuDataRequest"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "HiuDataRequest_pushToken_key" ON "HiuDataRequest"("pushToken");

-- CreateIndex
CREATE INDEX "HiuDataRequest_artefactRowId_idx" ON "HiuDataRequest"("artefactRowId");

-- CreateIndex
CREATE INDEX "HiuRecord_tenantId_patientId_idx" ON "HiuRecord"("tenantId", "patientId");

-- CreateIndex
CREATE UNIQUE INDEX "HiuRecord_dataRequestId_pageNumber_careContextReference_key" ON "HiuRecord"("dataRequestId", "pageNumber", "careContextReference");

-- AddForeignKey
ALTER TABLE "HiuConsentArtefact" ADD CONSTRAINT "HiuConsentArtefact_requestRowId_fkey" FOREIGN KEY ("requestRowId") REFERENCES "HiuConsentRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HiuDataRequest" ADD CONSTRAINT "HiuDataRequest_artefactRowId_fkey" FOREIGN KEY ("artefactRowId") REFERENCES "HiuConsentArtefact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HiuRecord" ADD CONSTRAINT "HiuRecord_dataRequestId_fkey" FOREIGN KEY ("dataRequestId") REFERENCES "HiuDataRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
