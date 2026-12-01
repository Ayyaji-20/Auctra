-- CreateEnum
CREATE TYPE "review_case_type" AS ENUM ('CREATE', 'UPDATE', 'REACTIVATION', 'CROSS_SOURCE_ENRICHMENT');

-- CreateEnum
CREATE TYPE "review_case_status" AS ENUM ('OPEN', 'APPROVED', 'REJECTED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "candidate_queue_disposition" AS ENUM ('QUEUE', 'HIDDEN_DUPLICATE', 'RESOLVED');

-- CreateEnum
CREATE TYPE "catalogue_action_intent" AS ENUM ('CREATE', 'UPDATE', 'NO_CHANGE');

-- CreateTable
CREATE TABLE "review_cases" (
    "id" UUID NOT NULL,
    "review_subject_key" VARCHAR(128) NOT NULL,
    "case_type" "review_case_type" NOT NULL,
    "status" "review_case_status" NOT NULL DEFAULT 'OPEN',
    "catalogue_action_intent" "catalogue_action_intent" NOT NULL,
    "canonical_property_id" UUID,
    "draft_data" JSONB,
    "field_selections" JSONB,
    "version" INTEGER NOT NULL DEFAULT 1,
    "opened_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "review_cases_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "ingestion_candidates" ADD COLUMN "review_case_id" UUID,
ADD COLUMN "queue_disposition" "candidate_queue_disposition" NOT NULL DEFAULT 'QUEUE';

-- CreateIndex
CREATE INDEX "ingestion_candidates_review_case_id_idx" ON "ingestion_candidates"("review_case_id");

CREATE INDEX "review_cases_status_opened_at_idx" ON "review_cases"("status", "opened_at" DESC);

CREATE INDEX "review_cases_canonical_property_id_idx" ON "review_cases"("canonical_property_id");

CREATE INDEX "review_cases_review_subject_key_idx" ON "review_cases"("review_subject_key");

CREATE UNIQUE INDEX "review_cases_open_subject_key_idx" ON "review_cases"("review_subject_key") WHERE "status" = 'OPEN';

-- AddForeignKey
ALTER TABLE "ingestion_candidates" ADD CONSTRAINT "ingestion_candidates_review_case_id_fkey" FOREIGN KEY ("review_case_id") REFERENCES "review_cases"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "review_cases" ADD CONSTRAINT "review_cases_canonical_property_id_fkey" FOREIGN KEY ("canonical_property_id") REFERENCES "properties"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Conservative backfill: one open case per subject key, then link all matching candidates.
WITH "candidates_to_backfill" AS (
  SELECT
    c."id",
    c."linked_property_id",
    c."observation_resolution",
    c."observed_at",
    CASE
      WHEN c."linked_property_id" IS NOT NULL THEN 'property:' || c."linked_property_id"::text
      WHEN c."source_record_id" IS NOT NULL THEN 'source:' || cr."source_id"::text || ':sr:' || c."source_record_id"
      ELSE 'candidate:' || c."id"::text
    END AS "review_subject_key"
  FROM "ingestion_candidates" c
  JOIN "ingestion_batches" b ON b."id" = c."batch_id"
  JOIN "crawl_runs" cr ON cr."id" = b."crawl_run_id"
  WHERE c."status" IN ('PENDING_REVIEW', 'INVALID')
    AND c."review_case_id" IS NULL
),
"one_case_per_subject" AS (
  SELECT DISTINCT ON ("review_subject_key")
    "id",
    "linked_property_id",
    "observation_resolution",
    "observed_at",
    "review_subject_key"
  FROM "candidates_to_backfill"
  ORDER BY "review_subject_key", "observed_at" DESC, "id" ASC
)
INSERT INTO "review_cases" (
  "id",
  "review_subject_key",
  "case_type",
  "status",
  "catalogue_action_intent",
  "canonical_property_id",
  "version",
  "opened_at",
  "created_at",
  "updated_at"
)
SELECT
  gen_random_uuid(),
  s."review_subject_key",
  CASE
    WHEN s."observation_resolution" = 'REACTIVATED' THEN 'REACTIVATION'::"review_case_type"
    WHEN s."observation_resolution" IN ('NEW_UNLINKED', 'NEW_BOOTSTRAPPED') THEN 'CREATE'::"review_case_type"
    ELSE 'UPDATE'::"review_case_type"
  END,
  'OPEN'::"review_case_status",
  CASE
    WHEN s."observation_resolution" = 'EXISTING_UNCHANGED' THEN 'NO_CHANGE'::"catalogue_action_intent"
    WHEN s."observation_resolution" IN ('NEW_UNLINKED', 'NEW_BOOTSTRAPPED') THEN 'CREATE'::"catalogue_action_intent"
    ELSE 'UPDATE'::"catalogue_action_intent"
  END,
  s."linked_property_id",
  1,
  s."observed_at",
  NOW(),
  NOW()
FROM "one_case_per_subject" s
WHERE NOT EXISTS (
  SELECT 1
  FROM "review_cases" rc
  WHERE rc."status" = 'OPEN'
    AND rc."review_subject_key" = s."review_subject_key"
);

UPDATE "ingestion_candidates" c
SET "review_case_id" = rc."id"
FROM "ingestion_batches" b
JOIN "crawl_runs" cr ON cr."id" = b."crawl_run_id"
JOIN "review_cases" rc ON rc."status" = 'OPEN'
WHERE c."batch_id" = b."id"
  AND c."status" IN ('PENDING_REVIEW', 'INVALID')
  AND c."review_case_id" IS NULL
  AND rc."review_subject_key" = CASE
    WHEN c."linked_property_id" IS NOT NULL THEN 'property:' || c."linked_property_id"::text
    WHEN c."source_record_id" IS NOT NULL THEN 'source:' || cr."source_id"::text || ':sr:' || c."source_record_id"
    ELSE 'candidate:' || c."id"::text
  END;
