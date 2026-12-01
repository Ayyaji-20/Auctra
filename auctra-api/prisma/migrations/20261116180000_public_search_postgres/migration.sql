-- a) Extension
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- b) Three columns on properties
ALTER TABLE "properties"
  ADD COLUMN "current_auction_id" UUID,
  ADD COLUMN "current_auction_starts_at" TIMESTAMPTZ(3),
  ADD COLUMN "current_reserve_price" DECIMAL(18,2);

-- c) Index to find a property's current auction fast
CREATE INDEX "auctions_property_current_idx" ON "auctions" ("property_id", "auction_starts_at" DESC NULLS LAST, "id")
  WHERE "status" IN ('SCHEDULED', 'OPEN', 'CLOSED');

-- d) The function that recalculates one property
CREATE FUNCTION refresh_property_current_auction(target UUID) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  next_id UUID;
  next_starts_at TIMESTAMPTZ(3);
  next_reserve_price DECIMAL(18,2);
BEGIN
  SELECT a.id, a.auction_starts_at, a.reserve_price
  INTO next_id, next_starts_at, next_reserve_price
  FROM auctions a
  WHERE a.property_id = target AND a.status IN ('SCHEDULED', 'OPEN', 'CLOSED')
  ORDER BY a.auction_starts_at DESC NULLS LAST, a.id
  LIMIT 1;

  UPDATE properties
  SET current_auction_id = next_id,
      current_auction_starts_at = next_starts_at,
      current_reserve_price = next_reserve_price
  WHERE id = target
    AND (current_auction_id IS DISTINCT FROM next_id
      OR current_auction_starts_at IS DISTINCT FROM next_starts_at
      OR current_reserve_price IS DISTINCT FROM next_reserve_price);
END
$$;

-- e) The trigger function
CREATE FUNCTION auctions_refresh_current_auction() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM refresh_property_current_auction(OLD.property_id);
  END IF;
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.property_id IS DISTINCT FROM OLD.property_id) THEN
    PERFORM refresh_property_current_auction(NEW.property_id);
  END IF;
  RETURN NULL;
END
$$;

-- f) The triggers
CREATE TRIGGER "auctions_current_auction_insert_delete"
AFTER INSERT OR DELETE ON "auctions"
FOR EACH ROW EXECUTE FUNCTION auctions_refresh_current_auction();

CREATE TRIGGER "auctions_current_auction_update"
AFTER UPDATE ON "auctions"
FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status
   OR OLD.auction_starts_at IS DISTINCT FROM NEW.auction_starts_at
   OR OLD.reserve_price IS DISTINCT FROM NEW.reserve_price
   OR OLD.property_id IS DISTINCT FROM NEW.property_id)
EXECUTE FUNCTION auctions_refresh_current_auction();

-- g) Backfill existing rows
UPDATE "properties" p
SET "current_auction_id" = c.id,
    "current_auction_starts_at" = c.auction_starts_at,
    "current_reserve_price" = c.reserve_price
FROM (
  SELECT DISTINCT ON (a.property_id) a.property_id, a.id, a.auction_starts_at, a.reserve_price
  FROM "auctions" a
  WHERE a.status IN ('SCHEDULED', 'OPEN', 'CLOSED')
  ORDER BY a.property_id, a.auction_starts_at DESC NULLS LAST, a.id
) c
WHERE c.property_id = p.id;

-- h) Sort indexes
CREATE INDEX "properties_public_starts_asc_idx" ON "properties" ((COALESCE("current_auction_starts_at", 'infinity'::timestamptz)), "public_id")
  WHERE "status" = 'ACTIVE' AND "current_auction_id" IS NOT NULL;
CREATE INDEX "properties_public_starts_desc_idx" ON "properties" ((COALESCE("current_auction_starts_at", '-infinity'::timestamptz)), "public_id")
  WHERE "status" = 'ACTIVE' AND "current_auction_id" IS NOT NULL;
CREATE INDEX "properties_public_price_idx" ON "properties" ("current_reserve_price", "public_id")
  WHERE "status" = 'ACTIVE' AND "current_auction_id" IS NOT NULL;

-- i) Geo, text, trigram and amenities indexes
CREATE INDEX "properties_public_geo_idx" ON "properties" ("latitude", "longitude")
  WHERE "status" = 'ACTIVE' AND "current_auction_id" IS NOT NULL AND "latitude" IS NOT NULL AND "longitude" IS NOT NULL;

CREATE INDEX "properties_search_text_gin_idx" ON "properties" USING GIN (
  to_tsvector('simple'::regconfig, COALESCE("title", '') || ' ' || COALESCE("address_line", '') || ' ' || COALESCE("locality", '') || ' ' || COALESCE("city", ''))
);

CREATE INDEX "properties_title_trgm_gin_idx" ON "properties" USING GIN ("title" gin_trgm_ops);
CREATE INDEX "properties_city_trgm_gin_idx" ON "properties" USING GIN ("city" gin_trgm_ops);
CREATE INDEX "properties_locality_trgm_gin_idx" ON "properties" USING GIN ("locality" gin_trgm_ops);
CREATE INDEX "properties_amenities_gin_idx" ON "properties" USING GIN ("amenities");

