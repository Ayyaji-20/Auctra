CREATE TYPE "property_area_unit" AS ENUM (
  'SQ_FT',
  'SQ_M',
  'ACRE',
  'HECTARE'
);

ALTER TABLE "properties"
ADD COLUMN "area_value" DECIMAL(18, 2),
ADD COLUMN "area_unit" "property_area_unit",
ADD COLUMN "possession_status" VARCHAR(120);

ALTER TABLE "source_listings"
ADD COLUMN "source_property_id" VARCHAR(255);

ALTER TABLE "auctions"
ADD COLUMN "emd_deadline_at" TIMESTAMPTZ(3),
ADD COLUMN "inspection_at" TIMESTAMPTZ(3);

ALTER TABLE "property_documents"
ADD COLUMN "public_id" UUID;

UPDATE "property_documents"
SET "public_id" = gen_random_uuid()
WHERE "public_id" IS NULL;

ALTER TABLE "property_documents"
ALTER COLUMN "public_id" SET NOT NULL;

CREATE UNIQUE INDEX "property_documents_public_id_key"
ON "property_documents"("public_id");
