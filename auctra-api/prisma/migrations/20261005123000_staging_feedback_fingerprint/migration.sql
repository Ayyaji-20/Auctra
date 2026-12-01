-- Fail closed when portal identity is already duplicated. Do not pick a winner.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "source_listings"
    WHERE "source_record_id" IS NOT NULL
    GROUP BY "source_id", "source_record_id"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'duplicate source_listings (source_id, source_record_id); resolve them before migrating';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "source_listings"
    WHERE "fallback_identity_hash" IS NOT NULL
    GROUP BY "source_id", "fallback_identity_hash"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'duplicate source_listings (source_id, fallback_identity_hash); resolve them before migrating';
  END IF;
END $$;

DROP INDEX IF EXISTS "source_listings_source_id_fallback_identity_hash_key";

CREATE UNIQUE INDEX "source_listings_source_id_fallback_identity_hash_key"
ON "source_listings"("source_id", "fallback_identity_hash")
WHERE "fallback_identity_hash" IS NOT NULL;

ALTER TABLE "properties"
ADD COLUMN "property_fingerprint" CHAR(64);

CREATE INDEX "properties_property_fingerprint_idx"
ON "properties"("property_fingerprint");

ALTER TABLE "review_cases"
ADD COLUMN "property_fingerprint" CHAR(64),
ADD COLUMN "recrawl_reset" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "review_cases_property_fingerprint_idx"
ON "review_cases"("property_fingerprint");
