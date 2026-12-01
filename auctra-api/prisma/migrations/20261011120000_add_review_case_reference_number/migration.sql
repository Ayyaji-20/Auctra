-- Step 1: Create the sequence that will back the reference_number column.
-- Using a separate named sequence (not BIGSERIAL shorthand) so we can transfer
-- ownership after the backfill without recreating it.
CREATE SEQUENCE IF NOT EXISTS review_cases_reference_number_seq
  START WITH 1
  INCREMENT BY 1
  NO MINVALUE
  NO MAXVALUE
  CACHE 1;

-- Step 2: Add the column as nullable first so the statement succeeds on tables
-- that already contain rows. The DEFAULT fires for all future INSERTs immediately.
ALTER TABLE "review_cases"
  ADD COLUMN "reference_number" BIGINT DEFAULT nextval('review_cases_reference_number_seq');

-- Step 3: Backfill any existing rows that still have NULL.
-- Under a live deployment the DEFAULT on step 2 handles concurrent inserts;
-- this UPDATE catches rows that were already present before the migration ran.
UPDATE "review_cases"
SET "reference_number" = nextval('review_cases_reference_number_seq')
WHERE "reference_number" IS NULL;

-- Step 4: Now that every row has a value, enforce NOT NULL and add the unique constraint.
ALTER TABLE "review_cases"
  ALTER COLUMN "reference_number" SET NOT NULL;

ALTER TABLE "review_cases"
  ADD CONSTRAINT "review_cases_reference_number_key" UNIQUE ("reference_number");

-- Step 5: Transfer sequence ownership to the column so that:
--   a) Prisma introspects it as @default(autoincrement())
--   b) Dropping the column also drops the sequence automatically
ALTER SEQUENCE review_cases_reference_number_seq
  OWNED BY "review_cases"."reference_number";
