-- AlterTable
ALTER TABLE "auctions" ADD COLUMN     "indicative_market_value" DECIMAL(18,2);

-- AlterTable
ALTER TABLE "properties" ADD COLUMN     "ownership_of_property" VARCHAR(500),
ADD COLUMN     "price_per_sq_feet" DECIMAL(18,2);

-- RenameIndex
ALTER INDEX "ingestion_candidates_review_case_id_identity_hash_content_hash_" RENAME TO "ingestion_candidates_review_case_id_identity_hash_content_h_idx";
