-- AlterTable
ALTER TABLE "approval_workflow_steps" RENAME TO "approver_groups";

-- RenameIndex
ALTER INDEX "approval_workflow_steps_pkey" RENAME TO "approver_groups_pkey";

-- RenameIndex
ALTER INDEX "approval_workflow_steps_group_id_key" RENAME TO "approver_groups_group_id_key";

-- RenameIndex
ALTER INDEX "approval_workflow_steps_level_idx" RENAME TO "approver_groups_level_idx";

-- RenameForeignKey
ALTER TABLE "approver_groups" RENAME CONSTRAINT "approval_workflow_steps_group_id_fkey" TO "approver_groups_group_id_fkey";

-- Rename leftover review_case:approve catalog rows.
UPDATE "permissions"
SET
  "code" = 'candidate:approve',
  "updated_at" = CURRENT_TIMESTAMP
WHERE "code" = 'review_case:approve';
