-- CreateEnum
CREATE TYPE "ingestion_asset_source_origin" AS ENUM ('SCRAPED', 'ADMIN');

-- AlterTable
ALTER TABLE "ingestion_asset_uploads"
ADD COLUMN "source_origin" "ingestion_asset_source_origin" NOT NULL DEFAULT 'SCRAPED',
ADD COLUMN "uploaded_by_user_id" UUID;
