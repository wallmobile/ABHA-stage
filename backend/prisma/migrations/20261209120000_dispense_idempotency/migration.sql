-- AlterTable
ALTER TABLE "DispensingRecord" ADD COLUMN     "idempotencyKey" TEXT,
ADD COLUMN     "requestHash" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "DispensingRecord_tenantId_idempotencyKey_key" ON "DispensingRecord"("tenantId", "idempotencyKey");

