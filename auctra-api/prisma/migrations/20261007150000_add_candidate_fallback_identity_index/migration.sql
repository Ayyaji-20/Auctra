-- Add the column
ALTER TABLE "ingestion_candidates" ADD COLUMN "fallback_identity_hash" CHAR(64);

-- Add index for fallback Identity Hash
CREATE INDEX "ingestion_candidates_fallback_identity_hash_idx" ON "ingestion_candidates"("fallback_identity_hash");

-- Add index for Duplicate Detection
CREATE INDEX "ingestion_candidates_review_case_id_identity_hash_content_hash_idx" ON "ingestion_candidates"("review_case_id", "identity_hash", "content_hash");
