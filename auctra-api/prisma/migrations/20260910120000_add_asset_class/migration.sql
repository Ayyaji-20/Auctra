-- CreateEnum
CREATE TYPE "asset_class" AS ENUM ('PROPERTY', 'VEHICLE', 'MACHINERY');

-- AlterTable
ALTER TABLE "ingestion_candidates"
ADD COLUMN "asset_class" "asset_class" NOT NULL DEFAULT 'PROPERTY';

-- AlterTable
ALTER TABLE "properties"
ADD COLUMN "asset_class" "asset_class" NOT NULL DEFAULT 'PROPERTY';

-- CreateIndex
CREATE INDEX "ingestion_candidates_asset_class_idx" ON "ingestion_candidates"("asset_class");

-- CreateIndex
CREATE INDEX "properties_asset_class_idx" ON "properties"("asset_class");
