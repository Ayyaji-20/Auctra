-- Stale evaluation scope joins and ops source-listing inbox queries.
CREATE INDEX "source_listings_property_id_idx" ON "source_listings"("property_id");

CREATE INDEX "source_listings_status_updated_at_idx" ON "source_listings"("status", "updated_at" DESC);

CREATE INDEX "source_listings_status_stale_since_run_id_idx" ON "source_listings"("status", "stale_since_run_id");

CREATE INDEX "auctions_source_listing_id_idx" ON "auctions"("source_listing_id");

CREATE INDEX "auctions_bank_name_idx" ON "auctions"("bank_name");
