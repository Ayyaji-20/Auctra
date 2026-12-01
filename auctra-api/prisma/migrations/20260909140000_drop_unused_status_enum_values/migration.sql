-- Candidate rows are written VALID or INVALID at batch accept; RECEIVED was never used.
UPDATE "ingestion_candidates"
SET "status" = 'VALID'
WHERE "status" = 'RECEIVED';

ALTER TABLE "ingestion_candidates"
ALTER COLUMN "status" DROP DEFAULT;

ALTER TYPE "candidate_status"
    RENAME TO "candidate_status_old";

CREATE TYPE "candidate_status" AS ENUM (
    'VALID',
    'INVALID',
    'PENDING_REVIEW',
    'APPROVED',
    'REJECTED'
);

ALTER TABLE "ingestion_candidates"
ALTER COLUMN "status" TYPE "candidate_status"
USING ("status"::text::"candidate_status");

ALTER TABLE "ingestion_candidates"
ALTER COLUMN "status" SET DEFAULT 'VALID';

DROP TYPE "candidate_status_old";

-- Idempotency FAILED was never written; replay safety is IN_PROGRESS -> COMPLETED.
ALTER TABLE "idempotency_records"
ALTER COLUMN "state" DROP DEFAULT;

ALTER TYPE "idempotency_state"
    RENAME TO "idempotency_state_old";

CREATE TYPE "idempotency_state" AS ENUM ('IN_PROGRESS', 'COMPLETED');

ALTER TABLE "idempotency_records"
ALTER COLUMN "state" TYPE "idempotency_state"
USING ("state"::text::"idempotency_state");

ALTER TABLE "idempotency_records"
ALTER COLUMN "state" SET DEFAULT 'IN_PROGRESS';

DROP TYPE "idempotency_state_old";
