-- CreateEnum
CREATE TYPE "projection_status" AS ENUM ('PENDING', 'PROCESSING', 'SYNCED', 'FAILED');

-- CreateEnum
CREATE TYPE "projection_operation" AS ENUM ('UPSERT', 'DELETE', 'REBUILD');

-- CreateTable
CREATE TABLE "search_projection_jobs" (
    "id" UUID NOT NULL,
    "publication_id" UUID NOT NULL,
    "entity_version" INTEGER NOT NULL,
    "operation" "projection_operation" NOT NULL,
    "status" "projection_status" NOT NULL DEFAULT 'PENDING',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error_code" VARCHAR(80),
    "last_error_summary" VARCHAR(500),
    "claimed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "search_projection_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "search_projection_jobs_pub_ver_op_key" ON "search_projection_jobs"("publication_id", "entity_version", "operation");

-- CreateIndex
CREATE INDEX "search_projection_jobs_status_next_attempt_at_idx" ON "search_projection_jobs"("status", "next_attempt_at");

-- AddForeignKey
ALTER TABLE "search_projection_jobs" ADD CONSTRAINT "search_projection_jobs_publication_id_fkey" FOREIGN KEY ("publication_id") REFERENCES "publications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
