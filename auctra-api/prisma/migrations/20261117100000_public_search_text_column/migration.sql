-- Store each property's search words instead of indexing an expression. Counting matches for
-- common words then reads the stored value rather than rebuilding it per row (measured 133 ms -> 23 ms).
-- A plain column filled by a trigger, not a GENERATED column, because Prisma cannot manage generated columns.

ALTER TABLE "properties" ADD COLUMN "search_text" TSVECTOR;

CREATE FUNCTION properties_set_search_text() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.search_text := to_tsvector(
    'simple'::regconfig,
    COALESCE(NEW.title, '') || ' ' || COALESCE(NEW.address_line, '') || ' ' || COALESCE(NEW.locality, '') || ' ' || COALESCE(NEW.city, '')
  );
  RETURN NEW;
END
$$;

CREATE TRIGGER "properties_search_text"
BEFORE INSERT OR UPDATE OF "title", "address_line", "locality", "city" ON "properties"
FOR EACH ROW EXECUTE FUNCTION properties_set_search_text();

UPDATE "properties"
SET "search_text" = to_tsvector(
  'simple'::regconfig,
  COALESCE("title", '') || ' ' || COALESCE("address_line", '') || ' ' || COALESCE("locality", '') || ' ' || COALESCE("city", '')
);

DROP INDEX "properties_search_text_gin_idx";
CREATE INDEX "properties_search_text_gin_idx" ON "properties" USING GIN ("search_text");
