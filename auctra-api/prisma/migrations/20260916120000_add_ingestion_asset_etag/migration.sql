-- Nullable CDN ETag for skip-download reuse. SHA256 remains the content fingerprint.
ALTER TABLE "ingestion_asset_uploads"
ADD COLUMN "etag" VARCHAR(128);
