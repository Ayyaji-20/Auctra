CREATE TYPE "review_case_subject_kind" AS ENUM ('PROPERTY', 'AUCTION');
CREATE TYPE "review_case_subject_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CHANGES_REQUESTED');

CREATE TABLE "review_case_subjects" (
    "id" UUID NOT NULL,
    "review_case_id" UUID NOT NULL,
    "cycle" INTEGER NOT NULL,
    "kind" "review_case_subject_kind" NOT NULL,
    "subject_key" VARCHAR(255) NOT NULL,
    "status" "review_case_subject_status" NOT NULL DEFAULT 'PENDING',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "snapshot_data" JSONB NOT NULL,
    "content_hash" CHAR(64) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "review_case_subjects_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "review_case_subjects_cycle_positive" CHECK ("cycle" > 0),
    CONSTRAINT "review_case_subjects_revision_positive" CHECK ("revision" > 0),
    CONSTRAINT "review_case_subjects_key_nonempty" CHECK (
        "subject_key" ~ '[^[:space:]]' AND "subject_key" = btrim("subject_key")
    ),
    CONSTRAINT "review_case_subjects_snapshot_object" CHECK (jsonb_typeof("snapshot_data") = 'object'),
    CONSTRAINT "review_case_subjects_hash_sha256" CHECK ("content_hash" ~ '^[0-9a-f]{64}$')
);

CREATE UNIQUE INDEX "review_case_subjects_review_case_id_cycle_kind_key"
ON "review_case_subjects"("review_case_id", "cycle", "kind");

ALTER TABLE "review_case_subjects" ADD CONSTRAINT "review_case_subjects_review_case_id_fkey"
FOREIGN KEY ("review_case_id") REFERENCES "review_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Legacy combined decisions stay intact; no separate subject decisions are inferred.
