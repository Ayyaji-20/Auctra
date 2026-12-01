-- A withdrawn property returns to the vetted, not-live DRAFT state.
UPDATE "publications"
SET "status" = 'DRAFT'
WHERE "status" = 'UNPUBLISHED';

ALTER TABLE "publications"
ALTER COLUMN "status" DROP DEFAULT;

ALTER TYPE "publication_status"
RENAME TO "publication_status_old";

CREATE TYPE "publication_status" AS ENUM ('DRAFT', 'PUBLISHED');

ALTER TABLE "publications"
ALTER COLUMN "status" TYPE "publication_status"
USING ("status"::text::"publication_status");

ALTER TABLE "publications"
ALTER COLUMN "status" SET DEFAULT 'DRAFT';

DROP TYPE "publication_status_old";
