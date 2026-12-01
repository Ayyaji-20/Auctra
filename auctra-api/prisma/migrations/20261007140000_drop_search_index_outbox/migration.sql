-- DropTable
DROP TABLE IF EXISTS "search_index_outbox";

-- DropEnum
DROP TYPE IF EXISTS "search_index_outbox_status";

-- DropEnum
DROP TYPE IF EXISTS "search_index_operation";

-- DropEnum
DROP TYPE IF EXISTS "search_index_entity_type";

-- AlterTable
ALTER TABLE "review_cases" DROP COLUMN IF EXISTS "search_version";
