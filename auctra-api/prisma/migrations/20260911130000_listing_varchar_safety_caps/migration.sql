-- Widen remaining listing columns to the Prisma safety caps.
-- Ingest maxLength must match these widths; it rejects, it does not trim.
ALTER TABLE "properties" ALTER COLUMN "nearest_landmark" SET DATA TYPE VARCHAR(200);
ALTER TABLE "auctions" ALTER COLUMN "bank_name" SET DATA TYPE VARCHAR(200);
ALTER TABLE "auctions" ALTER COLUMN "bank_branch" SET DATA TYPE VARCHAR(200);
ALTER TABLE "auctions" ALTER COLUMN "bank_address" SET DATA TYPE VARCHAR(500);
