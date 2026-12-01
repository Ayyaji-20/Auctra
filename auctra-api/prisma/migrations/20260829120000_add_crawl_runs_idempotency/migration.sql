-- CreateEnum
CREATE TYPE "principal_type" AS ENUM ('HUMAN', 'SCRAPER', 'PUBLIC');

-- CreateEnum
CREATE TYPE "idempotency_state" AS ENUM ('IN_PROGRESS', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "crawl_run_mode" AS ENUM ('INVENTORY', 'TARGETED', 'DEVELOPMENT');

-- CreateEnum
CREATE TYPE "crawl_run_status" AS ENUM ('STARTED', 'RECEIVING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "crawl_runs" (
    "id" UUID NOT NULL,
    "scraper_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "client_run_id" VARCHAR(120) NOT NULL,
    "contract_version" VARCHAR(20) NOT NULL,
    "run_mode" "crawl_run_mode" NOT NULL,
    "scope" JSONB NOT NULL,
    "status" "crawl_run_status" NOT NULL DEFAULT 'STARTED',
    "is_complete" BOOLEAN NOT NULL DEFAULT false,
    "last_sequence" INTEGER NOT NULL DEFAULT 0,
    "received_count" INTEGER NOT NULL DEFAULT 0,
    "valid_count" INTEGER NOT NULL DEFAULT 0,
    "invalid_count" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "last_batch_at" TIMESTAMPTZ(3),
    "failure_code" VARCHAR(100),
    "failure_summary" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "crawl_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_records" (
    "id" UUID NOT NULL,
    "principal_type" "principal_type" NOT NULL,
    "user_id" UUID,
    "scraper_id" UUID,
    "public_scope_hash" CHAR(64),
    "endpoint_key" VARCHAR(160) NOT NULL,
    "idempotency_key" VARCHAR(255) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "state" "idempotency_state" NOT NULL DEFAULT 'IN_PROGRESS',
    "response_status" INTEGER,
    "response_body" JSONB,
    "locked_until" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "idempotency_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "crawl_runs_scraper_id_client_run_id_key" ON "crawl_runs"("scraper_id", "client_run_id");

-- CreateIndex
CREATE INDEX "crawl_runs_scraper_id_started_at_idx" ON "crawl_runs"("scraper_id", "started_at" DESC);

-- CreateIndex
CREATE INDEX "crawl_runs_source_id_status_started_at_idx" ON "crawl_runs"("source_id", "status", "started_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_records_scraper_id_endpoint_key_idempotency_key_key" ON "idempotency_records"("scraper_id", "endpoint_key", "idempotency_key");

-- CreateIndex
CREATE INDEX "idempotency_records_expires_at_idx" ON "idempotency_records"("expires_at");

-- AddForeignKey
ALTER TABLE "crawl_runs" ADD CONSTRAINT "crawl_runs_scraper_id_fkey" FOREIGN KEY ("scraper_id") REFERENCES "scrapers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crawl_runs" ADD CONSTRAINT "crawl_runs_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_scraper_id_fkey" FOREIGN KEY ("scraper_id") REFERENCES "scrapers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Check constraints
ALTER TABLE "crawl_runs" ADD CONSTRAINT "crawl_runs_last_sequence_non_negative" CHECK ("last_sequence" >= 0);
ALTER TABLE "crawl_runs" ADD CONSTRAINT "crawl_runs_received_count_non_negative" CHECK ("received_count" >= 0);
ALTER TABLE "crawl_runs" ADD CONSTRAINT "crawl_runs_valid_count_non_negative" CHECK ("valid_count" >= 0);
ALTER TABLE "crawl_runs" ADD CONSTRAINT "crawl_runs_invalid_count_non_negative" CHECK ("invalid_count" >= 0);

ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_principal_scope_check" CHECK (
    ("principal_type" = 'HUMAN' AND "user_id" IS NOT NULL AND "scraper_id" IS NULL AND "public_scope_hash" IS NULL)
    OR ("principal_type" = 'SCRAPER' AND "scraper_id" IS NOT NULL AND "user_id" IS NULL AND "public_scope_hash" IS NULL)
    OR ("principal_type" = 'PUBLIC' AND "public_scope_hash" IS NOT NULL AND "user_id" IS NULL AND "scraper_id" IS NULL)
);
