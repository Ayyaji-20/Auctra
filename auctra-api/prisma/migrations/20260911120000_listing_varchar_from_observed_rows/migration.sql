-- Round VARCHAR caps from observed untruncated rows (tiny sample, not max+10).
-- Persisted state_code can still be truncated (UTTAR PRAD); ingest JSON is Uttar Pradesh.
ALTER TABLE "properties" ALTER COLUMN "locality" SET DATA TYPE VARCHAR(120);
ALTER TABLE "properties" ALTER COLUMN "city" SET DATA TYPE VARCHAR(120);
ALTER TABLE "properties" ALTER COLUMN "district" SET DATA TYPE VARCHAR(120);
ALTER TABLE "properties" ALTER COLUMN "state_code" SET DATA TYPE VARCHAR(120);
ALTER TABLE "properties" ALTER COLUMN "possession_status" SET DATA TYPE VARCHAR(120);
ALTER TABLE "properties" ALTER COLUMN "sub_type" SET DATA TYPE VARCHAR(120);
ALTER TABLE "properties" ALTER COLUMN "ownership_type" SET DATA TYPE VARCHAR(120);
ALTER TABLE "properties" ALTER COLUMN "title_deed_type" SET DATA TYPE VARCHAR(120);
ALTER TABLE "properties" ALTER COLUMN "nearest_landmark" SET DATA TYPE VARCHAR(120);
ALTER TABLE "properties" ALTER COLUMN "facing" SET DATA TYPE VARCHAR(40);
ALTER TABLE "properties" ALTER COLUMN "furnishing" SET DATA TYPE VARCHAR(80);
ALTER TABLE "properties" ALTER COLUMN "floor" SET DATA TYPE VARCHAR(20);
ALTER TABLE "properties" ALTER COLUMN "total_floors" SET DATA TYPE VARCHAR(20);
ALTER TABLE "properties" ALTER COLUMN "project_name" SET DATA TYPE VARCHAR(200);
ALTER TABLE "properties" ALTER COLUMN "developer_name" SET DATA TYPE VARCHAR(200);
ALTER TABLE "properties" ALTER COLUMN "age_of_construction" SET DATA TYPE VARCHAR(40);
ALTER TABLE "properties" ALTER COLUMN "water_availability" SET DATA TYPE VARCHAR(80);
ALTER TABLE "properties" ALTER COLUMN "electricity_status" SET DATA TYPE VARCHAR(80);
ALTER TABLE "properties" ALTER COLUMN "highlights" SET DATA TYPE VARCHAR(2000);
ALTER TABLE "auctions" ALTER COLUMN "bank_name" SET DATA TYPE VARCHAR(80);
ALTER TABLE "auctions" ALTER COLUMN "bank_branch" SET DATA TYPE VARCHAR(80);
ALTER TABLE "auctions" ALTER COLUMN "bank_address" SET DATA TYPE VARCHAR(80);
ALTER TABLE "auctions" ALTER COLUMN "legal_action" SET DATA TYPE VARCHAR(120);
