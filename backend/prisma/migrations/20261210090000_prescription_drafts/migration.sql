-- Step 3: draft, route, timing, advice and versioned revisions. Additive only.

-- AlterEnum
ALTER TYPE "PrescriptionStatus" ADD VALUE 'DRAFT' BEFORE 'ACTIVE';

-- CreateEnum
CREATE TYPE "MedicationRoute" AS ENUM ('ORAL', 'SUBLINGUAL', 'TOPICAL', 'INHALATION', 'NASAL', 'OPHTHALMIC', 'OTIC', 'RECTAL', 'VAGINAL', 'TRANSDERMAL', 'INTRAVENOUS', 'INTRAMUSCULAR', 'SUBCUTANEOUS', 'OTHER');

-- CreateEnum
CREATE TYPE "DoseTiming" AS ENUM ('BEFORE_FOOD', 'AFTER_FOOD', 'WITH_FOOD', 'EMPTY_STOMACH', 'BEDTIME', 'AS_NEEDED');

-- AlterTable
ALTER TABLE "Prescription" ADD COLUMN     "advice" TEXT,
ADD COLUMN     "amendmentReason" TEXT,
ADD COLUMN     "issuedAt" TIMESTAMP(3),
ADD COLUMN     "supersededAt" TIMESTAMP(3),
ADD COLUMN     "supersedesId" UUID,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- Every existing prescription was issued when it was written.
UPDATE "Prescription" SET "issuedAt" = "createdAt";

-- AlterTable
ALTER TABLE "PrescriptionItem" ADD COLUMN     "position" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "route" "MedicationRoute",
ADD COLUMN     "timing" "DoseTiming";

-- CreateIndex
CREATE UNIQUE INDEX "Prescription_supersedesId_key" ON "Prescription"("supersedesId");

-- AddForeignKey
ALTER TABLE "Prescription" ADD CONSTRAINT "Prescription_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "Prescription"("id") ON DELETE SET NULL ON UPDATE CASCADE;
