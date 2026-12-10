-- Step 11: count transfer attempts. Additive only.

-- AlterTable
ALTER TABLE "DataTransfer" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0;
