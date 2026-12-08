-- AlterTable
ALTER TABLE "AbhaSession" ADD COLUMN     "mobileEnc" TEXT,
ADD COLUMN     "mobileOtpSentAt" TIMESTAMP(3),
ADD COLUMN     "mobileRequired" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "mobileResends" INTEGER NOT NULL DEFAULT 0;

