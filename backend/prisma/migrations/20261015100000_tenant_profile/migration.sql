-- CreateEnum
CREATE TYPE "HospitalType" AS ENUM ('CLINIC', 'HOSPITAL', 'NURSING_HOME', 'DIAGNOSTIC');

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN     "address" TEXT,
ADD COLUMN     "city" TEXT,
ADD COLUMN     "email" TEXT,
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "pincode" TEXT,
ADD COLUMN     "registrationNumber" TEXT,
ADD COLUMN     "state" TEXT,
ADD COLUMN     "type" "HospitalType";

-- CreateIndex
CREATE UNIQUE INDEX "Tenant_registrationNumber_key" ON "Tenant"("registrationNumber");

