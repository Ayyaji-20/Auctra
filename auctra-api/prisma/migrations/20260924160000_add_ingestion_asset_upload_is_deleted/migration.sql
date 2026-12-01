-- Soft-hide scraped documents without deleting S3 objects.
ALTER TABLE "ingestion_asset_uploads"
ADD COLUMN "is_deleted" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "ingestion_asset_uploads_checksum_sha256_is_deleted_idx"
ON "ingestion_asset_uploads"("checksum_sha256", "is_deleted");
