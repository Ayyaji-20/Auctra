-- CreateEnum
CREATE TYPE "candidate_status" AS ENUM ('RECEIVED', 'VALID', 'INVALID', 'PENDING_REVIEW', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "ingestion_batches" (
    "id" UUID NOT NULL,
    "crawl_run_id" UUID NOT NULL,
    "batch_id" VARCHAR(120) NOT NULL,
    "sequence" INTEGER NOT NULL,
    "contract_version" VARCHAR(20) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "record_count" INTEGER NOT NULL,
    "valid_count" INTEGER NOT NULL,
    "invalid_count" INTEGER NOT NULL,
    "response_body" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ingestion_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingestion_candidates" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "record_key" VARCHAR(160) NOT NULL,
    "source_record_id" VARCHAR(255),
    "source_url" TEXT NOT NULL,
    "observed_at" TIMESTAMPTZ(3) NOT NULL,
    "status" "candidate_status" NOT NULL DEFAULT 'RECEIVED',
    "raw_data" JSONB,
    "normalized_data" JSONB NOT NULL,
    "corrected_data" JSONB,
    "identity_hash" CHAR(64),
    "content_hash" CHAR(64),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ingestion_candidates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "candidate_validation_errors" (
    "id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "field_path" VARCHAR(255) NOT NULL,
    "code" VARCHAR(100) NOT NULL,
    "message" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "candidate_validation_errors_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_batches_crawl_run_id_batch_id_key" ON "ingestion_batches"("crawl_run_id", "batch_id");

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_batches_crawl_run_id_sequence_key" ON "ingestion_batches"("crawl_run_id", "sequence");

-- CreateIndex
CREATE INDEX "ingestion_batches_crawl_run_id_created_at_idx" ON "ingestion_batches"("crawl_run_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "ingestion_candidates_batch_id_record_key_key" ON "ingestion_candidates"("batch_id", "record_key");

-- CreateIndex
CREATE INDEX "ingestion_candidates_status_created_at_idx" ON "ingestion_candidates"("status", "created_at");

-- CreateIndex
CREATE INDEX "ingestion_candidates_source_record_id_idx" ON "ingestion_candidates"("source_record_id");

-- CreateIndex
CREATE INDEX "ingestion_candidates_batch_id_idx" ON "ingestion_candidates"("batch_id");

-- CreateIndex
CREATE INDEX "candidate_validation_errors_candidate_id_idx" ON "candidate_validation_errors"("candidate_id");

-- AddForeignKey
ALTER TABLE "ingestion_batches" ADD CONSTRAINT "ingestion_batches_crawl_run_id_fkey" FOREIGN KEY ("crawl_run_id") REFERENCES "crawl_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_candidates" ADD CONSTRAINT "ingestion_candidates_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "ingestion_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_validation_errors" ADD CONSTRAINT "candidate_validation_errors_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "ingestion_candidates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Check constraints
ALTER TABLE "ingestion_batches" ADD CONSTRAINT "ingestion_batches_sequence_positive" CHECK ("sequence" > 0);
ALTER TABLE "ingestion_batches" ADD CONSTRAINT "ingestion_batches_record_count_non_negative" CHECK ("record_count" >= 0);
ALTER TABLE "ingestion_batches" ADD CONSTRAINT "ingestion_batches_valid_count_non_negative" CHECK ("valid_count" >= 0);
ALTER TABLE "ingestion_batches" ADD CONSTRAINT "ingestion_batches_invalid_count_non_negative" CHECK ("invalid_count" >= 0);
ALTER TABLE "ingestion_batches" ADD CONSTRAINT "ingestion_batches_counts_reconcile" CHECK ("valid_count" + "invalid_count" = "record_count");
