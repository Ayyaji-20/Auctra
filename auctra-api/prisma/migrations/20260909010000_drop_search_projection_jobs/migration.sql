ALTER TABLE "search_projection_jobs" DROP CONSTRAINT IF EXISTS "search_projection_jobs_publication_id_fkey";

DROP TABLE IF EXISTS "search_projection_jobs";

DROP TYPE IF EXISTS "projection_status";
DROP TYPE IF EXISTS "projection_operation";
