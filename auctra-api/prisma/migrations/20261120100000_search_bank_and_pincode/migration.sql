-- Search by bank and pincode: copy the current auction's bank onto the property and add
-- bank and postal_code to the stored search words.

ALTER TABLE "properties" ADD COLUMN "current_bank_name" VARCHAR(500);

CREATE OR REPLACE FUNCTION refresh_property_current_auction(target UUID) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  next_id UUID;
  next_starts_at TIMESTAMPTZ(3);
  next_reserve_price DECIMAL(18,2);
  next_bank_name VARCHAR(500);
BEGIN
  SELECT a.id, a.auction_starts_at, a.reserve_price, a.bank_name
  INTO next_id, next_starts_at, next_reserve_price, next_bank_name
  FROM auctions a
  WHERE a.property_id = target AND a.status IN ('SCHEDULED', 'OPEN', 'CLOSED')
  ORDER BY a.auction_starts_at DESC NULLS LAST, a.id
  LIMIT 1;

  UPDATE properties
  SET current_auction_id = next_id,
      current_auction_starts_at = next_starts_at,
      current_reserve_price = next_reserve_price,
      current_bank_name = next_bank_name
  WHERE id = target
    AND (current_auction_id IS DISTINCT FROM next_id
      OR current_auction_starts_at IS DISTINCT FROM next_starts_at
      OR current_reserve_price IS DISTINCT FROM next_reserve_price
      OR current_bank_name IS DISTINCT FROM next_bank_name);
END
$$;

DROP TRIGGER "auctions_current_auction_update" ON "auctions";
CREATE TRIGGER "auctions_current_auction_update"
AFTER UPDATE ON "auctions"
FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status
   OR OLD.auction_starts_at IS DISTINCT FROM NEW.auction_starts_at
   OR OLD.reserve_price IS DISTINCT FROM NEW.reserve_price
   OR OLD.bank_name IS DISTINCT FROM NEW.bank_name
   OR OLD.property_id IS DISTINCT FROM NEW.property_id)
EXECUTE FUNCTION auctions_refresh_current_auction();

CREATE OR REPLACE FUNCTION properties_set_search_text() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.search_text := to_tsvector(
    'simple'::regconfig,
    COALESCE(NEW.title, '') || ' ' || COALESCE(NEW.address_line, '') || ' ' || COALESCE(NEW.locality, '') || ' ' || COALESCE(NEW.city, '')
      || ' ' || COALESCE(NEW.postal_code, '') || ' ' || COALESCE(NEW.current_bank_name, '')
  );
  RETURN NEW;
END
$$;

DROP TRIGGER "properties_search_text" ON "properties";
CREATE TRIGGER "properties_search_text"
BEFORE INSERT OR UPDATE OF "title", "address_line", "locality", "city", "postal_code", "current_bank_name" ON "properties"
FOR EACH ROW EXECUTE FUNCTION properties_set_search_text();

-- Backfill: setting current_bank_name fires the search trigger for those rows; the second
-- update refreshes search words for rows without a bank.
UPDATE "properties" p
SET "current_bank_name" = a.bank_name
FROM "auctions" a
WHERE a.id = p.current_auction_id
  AND p.current_bank_name IS DISTINCT FROM a.bank_name;

UPDATE "properties"
SET "search_text" = to_tsvector(
  'simple'::regconfig,
  COALESCE("title", '') || ' ' || COALESCE("address_line", '') || ' ' || COALESCE("locality", '') || ' ' || COALESCE("city", '')
    || ' ' || COALESCE("postal_code", '') || ' ' || COALESCE("current_bank_name", '')
);
