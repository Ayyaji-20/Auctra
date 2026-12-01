-- CreateEnum
CREATE TYPE "search_index_entity_type" AS ENUM ('REVIEW_CASE');

-- CreateEnum
CREATE TYPE "search_index_operation" AS ENUM ('INDEX', 'DELETE');

-- CreateEnum
CREATE TYPE "search_index_outbox_status" AS ENUM ('PENDING', 'PROCESSING', 'PROCESSED');

-- AlterTable
ALTER TABLE "review_cases" ADD COLUMN "search_version" BIGINT NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "search_index_outbox" (
    "id" UUID NOT NULL,
    "entity_type" "search_index_entity_type" NOT NULL,
    "operation" "search_index_operation" NOT NULL,
    "entity_id" UUID NOT NULL,
    "entity_version" BIGINT NOT NULL,
    "status" "search_index_outbox_status" NOT NULL DEFAULT 'PENDING',
    "claim_token" UUID,
    "locked_until" TIMESTAMPTZ(3),
    "available_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "processed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "search_index_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "search_index_outbox_status_available_at_created_at_id_idx" ON "search_index_outbox"("status", "available_at", "created_at", "id");

-- CreateIndex
CREATE INDEX "search_index_outbox_status_locked_until_created_at_id_idx" ON "search_index_outbox"("status", "locked_until", "created_at", "id");

-- CreateIndex
CREATE INDEX "search_index_outbox_status_processed_at_idx" ON "search_index_outbox"("status", "processed_at");

-- CreateIndex
CREATE INDEX "search_index_outbox_entity_type_created_at_entity_id_idx" ON "search_index_outbox"("entity_type", "created_at", "entity_id");
