-- Step 6: basic inpatient episode (admission) and versioned discharge summary. Additive only.

-- CreateEnum
CREATE TYPE "AdmissionStatus" AS ENUM ('ADMITTED', 'DISCHARGED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DischargeSummaryStatus" AS ENUM ('DRAFT', 'FINAL');

-- CreateEnum
CREATE TYPE "DischargeDisposition" AS ENUM ('ROUTINE', 'REFERRED', 'AGAINST_MEDICAL_ADVICE', 'DECEASED');

-- CreateEnum
CREATE TYPE "DischargeCondition" AS ENUM ('RECOVERED', 'IMPROVED', 'UNCHANGED', 'DETERIORATED');

-- CreateTable
CREATE TABLE "Admission" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "facilityId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "attendingDoctorId" UUID NOT NULL,
    "departmentId" UUID,
    "admittedById" UUID NOT NULL,
    "admittedAt" TIMESTAMP(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "ward" TEXT,
    "bed" TEXT,
    "status" "AdmissionStatus" NOT NULL DEFAULT 'ADMITTED',
    "dischargedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Admission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DischargeSummary" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "admissionId" UUID NOT NULL,
    "status" "DischargeSummaryStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "presentingComplaints" TEXT,
    "finalDiagnosis" TEXT,
    "hospitalCourse" TEXT,
    "procedures" TEXT,
    "investigations" TEXT,
    "conditionAtDischarge" "DischargeCondition",
    "disposition" "DischargeDisposition",
    "medications" JSONB,
    "advice" TEXT,
    "followUpDate" DATE,
    "followUpInstructions" TEXT,
    "authorId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finalizedAt" TIMESTAMP(3),
    "supersedesId" UUID,
    "supersededAt" TIMESTAMP(3),
    "amendmentReason" TEXT,

    CONSTRAINT "DischargeSummary_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Admission_tenantId_facilityId_status_idx" ON "Admission"("tenantId", "facilityId", "status");

-- CreateIndex
CREATE INDEX "Admission_tenantId_patientId_admittedAt_idx" ON "Admission"("tenantId", "patientId", "admittedAt");

-- CreateIndex
CREATE UNIQUE INDEX "DischargeSummary_supersedesId_key" ON "DischargeSummary"("supersedesId");

-- CreateIndex
CREATE INDEX "DischargeSummary_admissionId_createdAt_idx" ON "DischargeSummary"("admissionId", "createdAt");

-- AddForeignKey
ALTER TABLE "Admission" ADD CONSTRAINT "Admission_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Admission" ADD CONSTRAINT "Admission_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DischargeSummary" ADD CONSTRAINT "DischargeSummary_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "Admission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DischargeSummary" ADD CONSTRAINT "DischargeSummary_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "DischargeSummary"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- At most one current admission per patient, and one draft summary per admission.
CREATE UNIQUE INDEX "Admission_one_active_per_patient" ON "Admission"("patientId") WHERE "status" = 'ADMITTED';
CREATE UNIQUE INDEX "DischargeSummary_one_draft" ON "DischargeSummary"("admissionId") WHERE "status" = 'DRAFT';
