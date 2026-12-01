-- Fold publication visibility into properties.status (DRAFT / ACTIVE / ARCHIVED).
ALTER TABLE "properties"
ADD COLUMN "published_at" TIMESTAMPTZ(3),
ADD COLUMN "published_by" UUID,
ADD COLUMN "unpublished_at" TIMESTAMPTZ(3),
ADD COLUMN "unpublished_by" UUID,
ADD COLUMN "unpublish_reason" TEXT,
ADD COLUMN "public_snapshot_version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "status_next" TEXT;

ALTER TABLE "properties"
ADD CONSTRAINT "properties_published_by_fkey"
FOREIGN KEY ("published_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "properties"
ADD CONSTRAINT "properties_unpublished_by_fkey"
FOREIGN KEY ("unpublished_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

UPDATE "properties" AS p
SET
  "published_at" = pub."published_at",
  "published_by" = pub."published_by",
  "unpublished_at" = pub."unpublished_at",
  "unpublished_by" = pub."unpublished_by",
  "unpublish_reason" = pub."reason",
  "public_snapshot_version" = pub."public_snapshot_version",
  "status_next" = CASE
    WHEN p."status"::text = 'ARCHIVED' THEN 'ARCHIVED'
    WHEN pub."status"::text = 'PUBLISHED' THEN 'ACTIVE'
    ELSE 'DRAFT'
  END
FROM "publications" AS pub
WHERE pub."property_id" = p."id";

UPDATE "properties"
SET "status_next" = CASE
  WHEN "status"::text = 'ARCHIVED' THEN 'ARCHIVED'
  ELSE 'DRAFT'
END
WHERE "status_next" IS NULL;

ALTER TABLE "properties"
ALTER COLUMN "status" DROP DEFAULT;

ALTER TYPE "property_status" RENAME TO "property_status_old";

CREATE TYPE "property_status" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');

ALTER TABLE "properties"
ALTER COLUMN "status" TYPE "property_status"
USING ("status_next"::"property_status");

ALTER TABLE "properties"
ALTER COLUMN "status" SET DEFAULT 'DRAFT'::"property_status";

ALTER TABLE "properties"
DROP COLUMN "status_next";

DROP TYPE "property_status_old";

ALTER TABLE "publications" DROP CONSTRAINT "publications_unpublished_by_fkey";
ALTER TABLE "publications" DROP CONSTRAINT "publications_published_by_fkey";
ALTER TABLE "publications" DROP CONSTRAINT "publications_property_id_fkey";

DROP TABLE "publications";
DROP TYPE "publication_status";
