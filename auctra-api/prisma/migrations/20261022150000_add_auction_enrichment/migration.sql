ALTER TABLE "properties" ADD COLUMN "is_loan_available" BOOLEAN;
ALTER TABLE "auctions"
  ADD COLUMN "general_officer_name" VARCHAR(500),
  ADD COLUMN "general_officer_designation" VARCHAR(500),
  ADD COLUMN "increment_price" DECIMAL(18,2) CHECK (increment_price >= 0),
  ADD COLUMN "increment_price_during_extension" DECIMAL(18,2) CHECK (increment_price_during_extension >= 0),
  ADD COLUMN "extension_trigger_window_minutes" INTEGER CHECK (extension_trigger_window_minutes >= 0),
  ADD COLUMN "extension_duration_minutes" INTEGER CHECK (extension_duration_minutes >= 0);
ALTER TABLE "property_documents" ADD COLUMN "source_references" JSONB;
