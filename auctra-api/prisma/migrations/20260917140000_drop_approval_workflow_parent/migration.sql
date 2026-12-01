-- DropForeignKey
ALTER TABLE "approval_workflow_steps" DROP CONSTRAINT "approval_workflow_steps_workflow_id_fkey";

-- DropIndex
DROP INDEX "approval_workflow_steps_workflow_id_level_group_id_key";

-- AlterTable
ALTER TABLE "approval_workflow_steps" DROP COLUMN "workflow_id";

-- CreateIndex
CREATE UNIQUE INDEX "approval_workflow_steps_group_id_key" ON "approval_workflow_steps"("group_id");

-- DropTable
DROP TABLE "approval_workflows";
