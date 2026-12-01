-- Create sequence for properties.reference_number
CREATE SEQUENCE IF NOT EXISTS properties_reference_number_seq
  START WITH 1
  INCREMENT BY 1
  NO MINVALUE
  NO MAXVALUE
  CACHE 1;

-- Add reference_number column to properties
ALTER TABLE "properties"
  ADD COLUMN IF NOT EXISTS "reference_number" BIGINT DEFAULT nextval('properties_reference_number_seq');

-- Backfill any nulls
UPDATE "properties"
SET "reference_number" = nextval('properties_reference_number_seq')
WHERE "reference_number" IS NULL;

-- Enforce NOT NULL and UNIQUE on properties.reference_number
ALTER TABLE "properties"
  ALTER COLUMN "reference_number" SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'properties_reference_number_key'
  ) THEN
    ALTER TABLE "properties" ADD CONSTRAINT "properties_reference_number_key" UNIQUE ("reference_number");
  END IF;
END $$;

ALTER SEQUENCE properties_reference_number_seq
  OWNED BY "properties"."reference_number";

-- Create sequence for auctions.reference_number
CREATE SEQUENCE IF NOT EXISTS auctions_reference_number_seq
  START WITH 1
  INCREMENT BY 1
  NO MINVALUE
  NO MAXVALUE
  CACHE 1;

-- Add reference_number column to auctions
ALTER TABLE "auctions"
  ADD COLUMN IF NOT EXISTS "reference_number" BIGINT DEFAULT nextval('auctions_reference_number_seq');

-- Backfill any nulls
UPDATE "auctions"
SET "reference_number" = nextval('auctions_reference_number_seq')
WHERE "reference_number" IS NULL;

-- Enforce NOT NULL and UNIQUE on auctions.reference_number
ALTER TABLE "auctions"
  ALTER COLUMN "reference_number" SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'auctions_reference_number_key'
  ) THEN
    ALTER TABLE "auctions" ADD CONSTRAINT "auctions_reference_number_key" UNIQUE ("reference_number");
  END IF;
END $$;

ALTER SEQUENCE auctions_reference_number_seq
  OWNED BY "auctions"."reference_number";
