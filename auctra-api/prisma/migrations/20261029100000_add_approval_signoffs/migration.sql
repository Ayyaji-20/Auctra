-- CreateEnum
CREATE TYPE "approval_signoff_kind" AS ENUM ('APPROVED', 'CARRIED_FORWARD');

-- CreateEnum
CREATE TYPE "review_subject_kind" AS ENUM ('PROPERTY', 'AUCTION');

-- CreateTable
CREATE TABLE "approval_signoffs" (
    "id" UUID NOT NULL,
    "review_case_id" UUID NOT NULL,
    "step_id" UUID NOT NULL,
    "cycle" INTEGER NOT NULL,
    "step_version" INTEGER NOT NULL,
    "kind" "approval_signoff_kind" NOT NULL,
    "approves_property" BOOLEAN NOT NULL,
    "approves_auction" BOOLEAN NOT NULL,
    "property_subject_id" UUID NOT NULL,
    "property_revision" INTEGER NOT NULL,
    "property_content_hash" CHAR(64) NOT NULL,
    "auction_subject_id" UUID NOT NULL,
    "auction_revision" INTEGER NOT NULL,
    "auction_content_hash" CHAR(64) NOT NULL,
    "actor_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_signoffs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retained_approvals" (
    "id" UUID NOT NULL,
    "review_case_id" UUID NOT NULL,
    "cycle" INTEGER NOT NULL,
    "subject_kind" "review_subject_kind" NOT NULL,
    "subject_id" UUID NOT NULL,
    "subject_revision" INTEGER NOT NULL,
    "content_hash" CHAR(64) NOT NULL,
    "source_review_case_id" UUID NOT NULL,
    "source_cycle" INTEGER NOT NULL,
    "source_subject_id" UUID NOT NULL,
    "source_subject_revision" INTEGER NOT NULL,
    "reviewers" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "retained_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "approval_signoffs_review_case_id_cycle_idx" ON "approval_signoffs"("review_case_id", "cycle");

-- CreateIndex
CREATE UNIQUE INDEX "approval_signoffs_step_id_cycle_step_version_key" ON "approval_signoffs"("step_id", "cycle", "step_version");

-- CreateIndex
CREATE UNIQUE INDEX "retained_approvals_review_case_id_cycle_subject_kind_key" ON "retained_approvals"("review_case_id", "cycle", "subject_kind");

-- AddForeignKey
ALTER TABLE "approval_signoffs" ADD CONSTRAINT "approval_signoffs_review_case_id_fkey" FOREIGN KEY ("review_case_id") REFERENCES "review_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_signoffs" ADD CONSTRAINT "approval_signoffs_step_id_fkey" FOREIGN KEY ("step_id") REFERENCES "review_case_approval_steps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retained_approvals" ADD CONSTRAINT "retained_approvals_review_case_id_fkey" FOREIGN KEY ("review_case_id") REFERENCES "review_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

