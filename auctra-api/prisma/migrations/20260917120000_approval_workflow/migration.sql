-- Rewrite candidate_status: DRAFT / PENDING_APPROVAL / DUPLICATE replace PENDING_REVIEW.

ALTER TABLE "ingestion_candidates"
ALTER COLUMN "status" DROP DEFAULT;

ALTER TYPE "candidate_status"
    RENAME TO "candidate_status_old";

CREATE TYPE "candidate_status" AS ENUM (
    'VALID',
    'INVALID',
    'DRAFT',
    'PENDING_APPROVAL',
    'APPROVED',
    'REJECTED',
    'DUPLICATE'
);

ALTER TABLE "ingestion_candidates"
ALTER COLUMN "status" TYPE "candidate_status"
USING (
  CASE
    WHEN "status"::text = 'PENDING_REVIEW' AND "queue_disposition" = 'HIDDEN_DUPLICATE'
      THEN 'DUPLICATE'::"candidate_status"
    WHEN "status"::text = 'PENDING_REVIEW'
      THEN 'DRAFT'::"candidate_status"
    ELSE "status"::text::"candidate_status"
  END
);

ALTER TABLE "ingestion_candidates"
ALTER COLUMN "status" SET DEFAULT 'VALID';

DROP TYPE "candidate_status_old";

-- Review case submission tracking.

ALTER TABLE "review_cases"
ADD COLUMN "approval_cycle" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "review_cases"
ADD COLUMN "submitted_for_approval_at" TIMESTAMPTZ(3);

-- Approval recipe and per-case steps.

CREATE TYPE "approval_step_status" AS ENUM (
    'BLOCKED',
    'PENDING',
    'APPROVED',
    'REJECTED',
    'CANCELLED'
);

CREATE TABLE "approval_workflows" (
    "id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "approval_workflows_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "approval_workflow_steps" (
    "id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "level" INTEGER NOT NULL,
    "group_id" UUID NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "approval_workflow_steps_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "review_case_approval_steps" (
    "id" UUID NOT NULL,
    "review_case_id" UUID NOT NULL,
    "cycle" INTEGER NOT NULL,
    "level" INTEGER NOT NULL,
    "group_id" UUID NOT NULL,
    "status" "approval_step_status" NOT NULL,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "reason_code" VARCHAR(80),
    "reason_note" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "review_case_approval_steps_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "approval_workflow_steps_workflow_id_level_group_id_key"
ON "approval_workflow_steps"("workflow_id", "level", "group_id");

CREATE INDEX "approval_workflow_steps_level_idx"
ON "approval_workflow_steps"("level");

CREATE UNIQUE INDEX "review_case_approval_steps_review_case_id_cycle_group_id_key"
ON "review_case_approval_steps"("review_case_id", "cycle", "group_id");

CREATE INDEX "review_case_approval_steps_group_id_status_idx"
ON "review_case_approval_steps"("group_id", "status");

CREATE INDEX "review_case_approval_steps_review_case_id_cycle_idx"
ON "review_case_approval_steps"("review_case_id", "cycle");

ALTER TABLE "approval_workflow_steps"
ADD CONSTRAINT "approval_workflow_steps_workflow_id_fkey"
FOREIGN KEY ("workflow_id") REFERENCES "approval_workflows"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "approval_workflow_steps"
ADD CONSTRAINT "approval_workflow_steps_group_id_fkey"
FOREIGN KEY ("group_id") REFERENCES "user_groups"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "review_case_approval_steps"
ADD CONSTRAINT "review_case_approval_steps_review_case_id_fkey"
FOREIGN KEY ("review_case_id") REFERENCES "review_cases"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "review_case_approval_steps"
ADD CONSTRAINT "review_case_approval_steps_group_id_fkey"
FOREIGN KEY ("group_id") REFERENCES "user_groups"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "review_case_approval_steps"
ADD CONSTRAINT "review_case_approval_steps_decided_by_fkey"
FOREIGN KEY ("decided_by") REFERENCES "users"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
