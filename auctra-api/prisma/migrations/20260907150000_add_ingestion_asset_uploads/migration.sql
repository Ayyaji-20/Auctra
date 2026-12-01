-- CreateEnum
CREATE TYPE "ingestion_asset_kind" AS ENUM ('DOCUMENT', 'PHOTO', 'SOURCE_SNAPSHOT');

-- CreateEnum
CREATE TYPE "ingestion_asset_upload_status" AS ENUM ('PENDING', 'COMPLETED');

-- CreateTable
CREATE TABLE "ingestion_asset_uploads" (
    "id" UUID NOT NULL,
    "crawl_run_id" UUID NOT NULL,
    "scraper_id" UUID NOT NULL,
    "record_key" VARCHAR(160) NOT NULL,
    "asset_kind" "ingestion_asset_kind" NOT NULL,
    "storage_bucket" VARCHAR(120) NOT NULL,
    "storage_key" VARCHAR(500) NOT NULL,
    "checksum_sha256" CHAR(64) NOT NULL,
    "byte_size" BIGINT NOT NULL,
    "mime_type" VARCHAR(120) NOT NULL,
    "original_filename" VARCHAR(500) NOT NULL,
    "source_url" TEXT,
    "status" "ingestion_asset_upload_status" NOT NULL DEFAULT 'PENDING',
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "completed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ingestion_asset_uploads_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ingestion_asset_uploads_crawl_run_id_record_key_idx" ON "ingestion_asset_uploads"("crawl_run_id", "record_key");

-- CreateIndex
CREATE INDEX "ingestion_asset_uploads_scraper_id_status_idx" ON "ingestion_asset_uploads"("scraper_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_asset_uploads_storage_bucket_storage_key_key" ON "ingestion_asset_uploads"("storage_bucket", "storage_key");

-- AddForeignKey
ALTER TABLE "ingestion_asset_uploads" ADD CONSTRAINT "ingestion_asset_uploads_crawl_run_id_fkey" FOREIGN KEY ("crawl_run_id") REFERENCES "crawl_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_asset_uploads" ADD CONSTRAINT "ingestion_asset_uploads_scraper_id_fkey" FOREIGN KEY ("scraper_id") REFERENCES "scrapers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
