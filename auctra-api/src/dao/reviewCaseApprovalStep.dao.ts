import type { ApprovalStepStatus, Prisma } from '@prisma/client'
import type { DbClient } from '../infra/db'

export const reviewCaseApprovalStepInclude = {
  group: { select: { id: true, code: true, name: true } }
} as const

export async function createReviewCaseApprovalSteps(
  db: DbClient,
  data: Array<{
    reviewCaseId: string
    cycle: number
    level: number
    groupId: string
    status: ApprovalStepStatus
  }>
) {
  return db.reviewCaseApprovalStep.createMany({ data })
}

export async function findReviewCaseApprovalStepsForCycle(
  db: DbClient,
  reviewCaseId: string,
  cycle: number
) {
  return db.reviewCaseApprovalStep.findMany({
    where: { reviewCaseId, cycle },
    include: reviewCaseApprovalStepInclude,
    orderBy: [{ level: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }]
  })
}

export async function updateReviewCaseApprovalStepByIdAndStatus(
  db: DbClient,
  id: string,
  fromStatus: ApprovalStepStatus,
  data: Prisma.XOR<
    Prisma.ReviewCaseApprovalStepUpdateManyMutationInput,
    Prisma.ReviewCaseApprovalStepUncheckedUpdateManyInput
  >
) {
  return db.reviewCaseApprovalStep.updateMany({
    where: { id, status: fromStatus },
    data
  })
}

export async function updateReviewCaseApprovalSteps(
  db: DbClient,
  where: Prisma.ReviewCaseApprovalStepWhereInput,
  data: Prisma.XOR<
    Prisma.ReviewCaseApprovalStepUpdateManyMutationInput,
    Prisma.ReviewCaseApprovalStepUncheckedUpdateManyInput
  >
) {
  return db.reviewCaseApprovalStep.updateMany({ where, data })
}

export type ReviewCaseApprovalStepRecord =
  Prisma.ReviewCaseApprovalStepGetPayload<{
    include: typeof reviewCaseApprovalStepInclude
  }>
